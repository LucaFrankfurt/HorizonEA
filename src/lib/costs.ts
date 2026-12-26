import { addDays, formatDate } from "./dates";
import type { Application, ApplicationCost, Initiative, InitiativeItem } from "./db/schema";
import { COST_CATEGORIES, type CostCategory } from "./domain";
import { isOperational } from "./risk";
import { formatCurrency } from "./utils";

/**
 * Run costs: what applications cost per year on a given day, and what an
 * initiative changes about it. A cost nobody recorded is `null` and never 0, so
 * nothing looks cheaper than it is; a cost line of 0 says "costs nothing".
 */
export type CostLine = Pick<ApplicationCost, "applicationId" | "category" | "annualAmount" | "validFrom" | "validTo">;

export interface CostModel {
  applications: Application[];
  applicationCosts: CostLine[];
  initiativeItems: InitiativeItem[];
  today: string;
}

// ---------------------------------------------------------------------------
// Cost lines of one application
// ---------------------------------------------------------------------------
export type CostStatus = "current" | "future" | "ended";

/** Both days of the validity period count. */
export function costStatus(line: Pick<CostLine, "validFrom" | "validTo">, date: string): CostStatus {
  if (line.validTo && line.validTo < date) return "ended";
  return line.validFrom && line.validFrom > date ? "future" : "current";
}

/** Cost per year on the given day; null when no line is valid then. */
export function annualCost(lines: CostLine[], date: string): number | null {
  const valid = lines.filter((line) => costStatus(line, date) === "current");
  return valid.length ? valid.reduce((sum, line) => sum + line.annualAmount, 0) : null;
}

export function costsByApplication<T extends CostLine>(costs: T[]): Map<string, T[]> {
  const result = new Map<string, T[]>();
  for (const line of costs) {
    if (!result.has(line.applicationId)) result.set(line.applicationId, []);
    result.get(line.applicationId)!.push(line);
  }
  return result;
}

/** Often entered as "no end"; there is no day after it that could be written as a date. */
const LAST_DAY = "9999-12-31";
const dayAfter = (date: string) => (date < LAST_DAY ? addDays(date, 1) : date);

/** The next day on which the yearly cost differs from the one on `date`. */
export function nextCostChange(lines: CostLine[], date: string): { date: string; amount: number | null } | null {
  const now = annualCost(lines, date);
  const days = lines.flatMap((line) => [line.validFrom, line.validTo && dayAfter(line.validTo)]).filter((day): day is string => !!day && day > date);
  for (const day of days.sort()) {
    const amount = annualCost(lines, day);
    if (amount !== now) return { date: day, amount };
  }
  return null;
}

// ---------------------------------------------------------------------------
// The whole portfolio
// ---------------------------------------------------------------------------
/** What the landscape costs per year today. Every valid line counts, also those of planned or retired applications. */
export function costOverview({ applications, applicationCosts, today }: Pick<CostModel, "applications" | "applicationCosts" | "today">) {
  const lines = costsByApplication(applicationCosts);
  const domains = new Map<string, number>();
  let annualTotal = 0;
  let operationalApplications = 0;
  let applicationsWithoutCosts = 0;
  for (const app of applications) {
    const amount = annualCost(lines.get(app.id) ?? [], today);
    if (isOperational(app)) {
      operationalApplications++;
      if (amount === null) applicationsWithoutCosts++;
    }
    if (amount === null) continue;
    annualTotal += amount;
    domains.set(app.businessDomain, (domains.get(app.businessDomain) ?? 0) + amount);
  }
  const byCategory = Object.fromEntries(COST_CATEGORIES.map((category) => [category, 0])) as Record<CostCategory, number>;
  for (const line of applicationCosts) if (costStatus(line, today) === "current") byCategory[line.category] += line.annualAmount;
  return {
    annualTotal,
    /** Most expensive domain first; domains without any cost are left out. */
    byDomain: Object.fromEntries([...domains].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))),
    byCategory,
    operationalApplications,
    /** Operational applications no valid cost line exists for: the total is too low by what they cost. */
    applicationsWithoutCosts,
  };
}

export type CostOverview = ReturnType<typeof costOverview>;

// ---------------------------------------------------------------------------
// Before and after an initiative
// ---------------------------------------------------------------------------
export interface AffectedApplication {
  id: string;
  name: string;
  /** introduced = costs only afterwards, removed = costs only before, kept = costs on both sides. */
  change: "introduced" | "removed" | "kept";
  /** Null when no cost is recorded for that day, 0 on the side where the application does not exist. */
  before: number | null;
  after: number | null;
}

export interface CostSide {
  /** The day the cost lines have to be valid on. */
  date: string;
  /** Sum of what is recorded; null when nothing is. */
  amount: number | null;
  /** Applications without a recorded cost: `amount` is too low by what they cost. */
  missing: string[];
}

export interface InitiativeCosts {
  before: CostSide;
  after: CostSide;
  applications: AffectedApplication[];
  /** Negative when run costs rise; null while a cost is missing. */
  annualSavings: number | null;
  payback: {
    status: "pays back" | "costs missing" | "costs rise" | "costs unchanged" | "budget missing";
    /** Budget divided by the yearly savings; only set for "pays back". */
    years: number | null;
    explanation: string;
  };
  /** Which days are compared, and what the figures leave out. */
  notes: string[];
}

const CHANGE_ORDER = ["removed", "kept", "introduced"];

const names = (list: string[]) => (list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list[0]);

/**
 * Compares the source with the target applications of an initiative; null when
 * it maps no application.
 *
 * "Before" is the day the initiative started, or today when it has not: from then
 * on, costs of the new applications are part of what it changes. "After" is the
 * day after the target completion: that is when old cost lines have ended and
 * those of a To-Be application, which may start in the future, are valid. Once
 * the initiative is completed or its target date has passed, "after" is today.
 */
export function initiativeCosts(model: CostModel, initiative: Initiative): InitiativeCosts | null {
  const { today } = model;
  const items = model.initiativeItems.filter((item) => item.initiativeId === initiative.id);
  const sources = new Set(items.map((item) => item.sourceApplicationId));
  const targets = new Set(items.map((item) => item.targetApplicationId));
  const affected = model.applications.filter((app) => sources.has(app.id) || targets.has(app.id));
  if (!affected.length) return null;

  const { startDate, targetDate } = initiative;
  const beforeDate = startDate && startDate < today ? startDate : today;
  const afterDate = targetDate && targetDate >= today ? dayAfter(targetDate) : today;

  const lines = costsByApplication(model.applicationCosts);
  const guessed: string[] = [];
  const undated: string[] = [];
  const applications = affected.map((app): AffectedApplication => {
    // A target that was running all along, e.g. a portal taking over a second one, costs money on both sides.
    // Without a go-live date the cost lines tell: one that is valid before the initiative was not caused by it.
    const running = isOperational(app) && app.architectureState !== "To-Be" && (app.goLiveDate ? app.goLiveDate < beforeDate : annualCost(lines.get(app.id) ?? [], beforeDate) !== null);
    // "Retain" keeps what it lists, also without a target.
    const change = initiative.strategy === "Retain" ? "kept" : !targets.has(app.id) ? "removed" : sources.has(app.id) || running ? "kept" : "introduced";
    const cost = (date: string) => annualCost(lines.get(app.id) ?? [], date);
    // Costs are often recorded only after an initiative has started. The first known ones are the best guess then.
    const firstKnown = () => {
      const starts = (lines.get(app.id) ?? []).flatMap((line) => (line.validFrom && line.validFrom > beforeDate && line.validFrom <= today ? [line.validFrom] : [])).sort();
      return starts.length ? cost(starts[0]) : null;
    };
    const before = change === "introduced" ? 0 : (cost(beforeDate) ?? firstKnown());
    if (change !== "introduced" && before !== null && cost(beforeDate) === null) guessed.push(app.name);
    if (change === "kept" && !sources.has(app.id) && !app.goLiveDate) undated.push(app.name);
    return { id: app.id, name: app.name, change, before, after: change === "removed" ? 0 : cost(afterDate) };
  });
  applications.sort((a, b) => CHANGE_ORDER.indexOf(a.change) - CHANGE_ORDER.indexOf(b.change));

  const side = (key: "before" | "after", date: string): CostSide => {
    const relevant = applications.filter((app) => app.change !== (key === "before" ? "introduced" : "removed"));
    const recorded = relevant.filter((app) => app[key] !== null);
    return {
      date,
      amount: relevant.length && !recorded.length ? null : recorded.reduce((sum, app) => sum + app[key]!, 0),
      missing: relevant.filter((app) => app[key] === null).map((app) => app.name),
    };
  };
  const before = side("before", beforeDate);
  const after = side("after", afterDate);
  const complete = !before.missing.length && !after.missing.length;
  const annualSavings = complete ? before.amount! - after.amount! : null;

  const day = (date: string) => (date === today ? "today" : `on ${formatDate(date)}`);
  const notes = [
    `Before counts the cost lines valid ${day(beforeDate)}${beforeDate === today ? "" : ", when the initiative started"}. ` +
      `After counts those valid ${day(afterDate)}${afterDate === today ? "" : ", the day after the target completion"}.`,
  ];
  if (guessed.length) notes.push(`For ${names(guessed)}, before uses the first costs recorded after that day.`);
  if (undated.length) notes.push(`${names(undated)} ${undated.length === 1 ? "has" : "have"} no go-live date but ${undated.length === 1 ? "costs" : "cost"} money since before the initiative, so ${undated.length === 1 ? "it counts" : "they count"} on both sides. Enter the date if ${undated.length === 1 ? "it is" : "they are"} new.`);
  const changing = applications.filter((app) => app.change !== "removed");
  const later = changing.filter((app) => lines.get(app.id)?.some((line) => costStatus(line, afterDate) === "future"));
  if (later.length) notes.push(`Not included are costs of ${names(later.map((app) => app.name))} that start later.`);
  const unchanged = applications.filter((app) => app.change === "kept" && app.before !== null && app.before === app.after);
  if (unchanged.length) {
    notes.push(
      `The same costs are recorded before and after for ${names(unchanged.map((app) => app.name))}. ` +
        "If the initiative changes them, end the current cost line and add one for the time after it.",
    );
  }
  const staying = affected.filter((app) => initiative.strategy !== "Retain" && !targets.has(app.id) && app.architectureState === "Both" && app.lifecycleStatus !== "Retired");
  if (staying.length) {
    notes.push(`After assumes that ${names(staying.map((app) => app.name))} no longer costs anything, although it is part of the target landscape (architecture state Both).`);
  }

  return { before, after, applications, annualSavings, payback: payback(initiative.budget, annualSavings, [before, after], day), notes };
}

function payback(budget: number | null, savings: number | null, sides: CostSide[], day: (date: string) => string): InitiativeCosts["payback"] {
  if (savings === null) {
    const missing = sides.filter((side) => side.missing.length).map((side) => `${names(side.missing)} ${day(side.date)}`);
    return { status: "costs missing", years: null, explanation: `Cannot be calculated: no run costs are recorded for ${[...new Set(missing)].join(", nor for ")}.` };
  }
  if (savings < 0) return { status: "costs rise", years: null, explanation: `The budget does not pay back: run costs rise by ${formatCurrency(-savings)} per year.` };
  if (savings === 0) return { status: "costs unchanged", years: null, explanation: "The budget does not pay back: run costs stay the same." };
  const saved = `run costs fall by ${formatCurrency(savings)} per year`;
  if (budget === null) return { status: "budget missing", years: null, explanation: `Cannot be calculated without a budget; ${saved}.` };
  const years = budget / savings;
  return { status: "pays back", years, explanation: `Budget divided by savings: ${saved}. Running old and new side by side during the migration is not included.` };
}

export function formatPayback(years: number): string {
  if (years === 0) return "Immediately";
  if (years > 100) return "More than 100 years";
  // Rounded up: 11.4 months are not paid back after 11.
  const months = Math.ceil(years * 12);
  if (months < 12) return months === 1 ? "1 month" : `${months} months`;
  const text = years.toFixed(1).replace(/\.0$/, "");
  return text === "1" ? "1 year" : `${text} years`;
}
