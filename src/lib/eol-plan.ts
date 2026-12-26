import { daysBetween } from "./dates";
import type { Initiative, InitiativeItem } from "./db/schema";

/**
 * Compares the end of support with the roadmap: does an open initiative replace
 * the technology, or move the application, before support runs out?
 */
export type EolPlanStatus = "in-time" | "late" | "overdue" | "undated" | "none";

export interface EolPlan {
  status: EolPlanStatus;
  initiative?: { id: string; name: string; blocked: boolean; targetDate: string | null };
  /** Days from the end of support to the target date: positive = too late, negative = days to spare. */
  gapDays?: number;
  /** Days since the target date passed without the initiative being completed. */
  overdueDays?: number;
}

const NO_PLAN: EolPlan = { status: "none" };
const ORDER: EolPlanStatus[] = ["in-time", "late", "overdue", "undated", "none"];

/** Best plan first; among late ones, the one with the shorter delay. */
export const comparePlans = (a: EolPlan, b: EolPlan) =>
  ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || (a.gapDays ?? 0) - (b.gapDays ?? 0) || (a.initiative?.name ?? "").localeCompare(b.initiative?.name ?? "");

export const bestPlan = (plans: EolPlan[]): EolPlan => [...plans].sort(comparePlans)[0] ?? NO_PLAN;
export const worstPlan = (plans: EolPlan[]): EolPlan => [...plans].sort(comparePlans).at(-1) ?? NO_PLAN;

/**
 * Open initiatives that end the use of a technology or an application. "Retain"
 * keeps things as they are, so it is no plan.
 */
export function planIndex({ initiatives, initiativeItems }: { initiatives: Initiative[]; initiativeItems: InitiativeItem[] }, today: string) {
  const scopes = initiatives
    .filter((i) => i.status !== "Completed" && i.strategy !== "Retain")
    .map((initiative) => {
      const items = initiativeItems.filter((item) => item.initiativeId === initiative.id);
      const sources = new Set(items.flatMap((item) => item.sourceApplicationId ?? []));
      return {
        initiative,
        sources,
        applications: new Set([...sources, ...items.flatMap((item) => item.targetApplicationId ?? [])]),
        technologies: new Set(items.flatMap((item) => item.sourceTechnologyId ?? [])),
      };
    });
  const best = (matching: typeof scopes, supportEnd: string) => bestPlan(matching.map(({ initiative }) => planOf(initiative, supportEnd, today)));
  return {
    /**
     * Replacement of the technology, as far as it reaches this application: an
     * initiative that names applications replaces it for these only. Without an
     * application: any replacement.
     */
    technology: (id: string, supportEnd: string, applicationId?: string) =>
      best(
        scopes.filter((s) => s.technologies.has(id) && (applicationId === undefined || !s.applications.size || s.applications.has(applicationId))),
        supportEnd,
      ),
    /**
     * The application goes away or moves, and leaves what is below it. An
     * initiative that keeps the application counts as well: most of them move it
     * to another platform, and the data does not tell what stays.
     */
    application: (id: string, supportEnd: string) => best(scopes.filter((s) => s.sources.has(id)), supportEnd),
  };
}

function planOf({ id, name, status, targetDate }: Initiative, supportEnd: string, today: string): EolPlan {
  const initiative = { id, name, blocked: status === "Blocked", targetDate };
  if (!targetDate) return { status: "undated", initiative };
  const gapDays = daysBetween(supportEnd, targetDate);
  if (targetDate < today) return { status: "overdue", initiative, gapDays, overdueDays: daysBetween(targetDate, today) };
  return { status: gapDays > 0 ? "late" : "in-time", initiative, gapDays };
}

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** Short text, e.g. "planned late, 170 days after support ends". */
export function planText({ status, gapDays = 0, overdueDays = 0, initiative }: EolPlan): string {
  const blocked = initiative?.blocked ? ", currently blocked" : "";
  switch (status) {
    case "none":
      return "no plan";
    case "undated":
      return `planned without a target date${blocked}`;
    case "overdue":
      return `planned, but ${days(overdueDays)} overdue${blocked}`;
    case "late":
      return `planned late, ${days(gapDays)} after support ends${blocked}`;
    case "in-time":
      return `planned in time, ${gapDays ? `${days(-gapDays)} to spare` : "on the last day"}${blocked}`;
  }
}
