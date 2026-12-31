import { costOverview } from "../costs";
import { addMonths } from "../dates";
import { bestPlan, planIndex, planText, worstPlan, type EolPlan } from "../eol-plan";
import { eolStatus, highRiskDependencies, isOperational, isPlaceOfToday, techLabel, type RiskLevel } from "../risk";
import type { LoadedModel } from "./portfolio";

export interface EolEntry {
  kind: "technology" | "asset" | "application";
  id: string;
  name: string;
  date: string;
  status: ReturnType<typeof eolStatus>;
  impactedApplications: number;
}

export interface RadarEntry {
  id: string;
  name: string;
  businessDomain: string;
  criticality: string;
  lifecycleStatus: string;
  level: RiskLevel;
  score: number;
  findings: { severity: string; message: string }[];
}

/** Finds the operational applications that depend on an entry: directly, or for a technology also through their host. */
export function usersOf(model: LoadedModel) {
  const operational = new Map(model.applications.filter(isOperational).map((a) => [a.id, a]));
  const technologies = new Map<string, Set<string>>();
  const assets = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string, appId: string) => {
    if (!operational.has(appId)) return;
    if (!map.has(key)) map.set(key, new Set());
    map.get(key)!.add(appId);
  };
  const assetById = new Map(model.assets.map((a) => [a.id, a]));
  for (const l of model.applicationTechnologies) add(technologies, l.technologyId, l.applicationId);
  for (const l of model.applicationAssets) {
    const app = operational.get(l.applicationId);
    if (!app || !isPlaceOfToday(l, app)) continue;
    add(assets, l.assetId, l.applicationId);
    const os = assetById.get(l.assetId)?.operatingSystemId;
    if (os) add(technologies, os, l.applicationId);
  }
  return ({ kind, id }: Pick<EolEntry, "kind" | "id">): string[] =>
    kind === "application" ? [id] : [...((kind === "technology" ? technologies : assets).get(id) ?? [])];
}

/** Every dated end of life in the portfolio (technologies, assets, operational applications), earliest first. */
export function listEolEntries(model: LoadedModel): EolEntry[] {
  const { today } = model;
  const operationalApps = model.applications.filter(isOperational);
  const users = usersOf(model);

  const eolEntries: EolEntry[] = [];
  for (const t of model.technologies) {
    if (!t.eolDate) continue;
    eolEntries.push({
      kind: "technology",
      id: t.id,
      name: techLabel(t),
      date: t.eolDate,
      status: eolStatus(t.eolDate, today, t.extendedSupportEndDate),
      impactedApplications: users({ kind: "technology", id: t.id }).length,
    });
  }
  for (const a of model.assets) {
    if (!a.eolDate) continue;
    eolEntries.push({
      kind: "asset",
      id: a.id,
      name: a.name,
      date: a.eolDate,
      status: eolStatus(a.eolDate, today),
      impactedApplications: users({ kind: "asset", id: a.id }).length,
    });
  }
  for (const a of operationalApps) {
    if (!a.plannedEolDate) continue;
    eolEntries.push({
      kind: "application",
      id: a.id,
      name: a.name,
      date: a.plannedEolDate,
      status: eolStatus(a.plannedEolDate, today),
      impactedApplications: 1,
    });
  }
  eolEntries.sort((a, b) => a.date.localeCompare(b.date));
  return eolEntries;
}

/** Whether something operational is affected by the date. */
export const eolInUse = (e: EolEntry) => e.kind === "application" || e.impactedApplications > 0;

export interface EolGap extends EolEntry {
  /** When the last support runs out, including paid extended support. */
  supportEnd: string;
  /**
   * For a technology its replacement, for hardware the way its applications leave
   * it. Where applications are left uncovered, the worst plan among them.
   */
  plan: EolPlan;
  /** What `plan` is: the replacement of the technology, or the way the applications leave it. */
  planOf: "replacement" | "applications";
  /** Affected applications that no initiative helps in time, with the best plan there is for each. */
  uncovered: { id: string; name: string; plan: EolPlan }[];
}

/** Returns a function that compares an entry with the roadmap. */
export function eolGapFinder(model: LoadedModel) {
  const plans = planIndex(model, model.today);
  const users = usersOf(model);
  const technologies = new Map(model.technologies.map((t) => [t.id, t]));
  const names = new Map(model.applications.map((a) => [a.id, a.name]));
  return (entry: EolEntry): EolGap => {
    const isTechnology = entry.kind === "technology";
    const supportEnd = (isTechnology && technologies.get(entry.id)?.extendedSupportEndDate) || entry.date;
    const applications = users(entry).map((id) => {
      const replacement = isTechnology ? plans.technology(entry.id, supportEnd, id) : undefined;
      const own = plans.application(id, supportEnd);
      return { id, name: names.get(id)!, replacement, plan: replacement ? bestPlan([replacement, own]) : own };
    });
    const uncovered = applications.filter((a) => a.plan.status !== "in-time");
    // Covered in time without a replacement: all applications leave the technology.
    const byReplacement = isTechnology && (uncovered.length > 0 || applications.every((a) => a.replacement?.status === "in-time"));
    const plan = !byReplacement
      ? worstPlan((isTechnology ? applications.filter((a) => a.replacement?.status !== "in-time") : applications).map((a) => a.plan))
      : applications.length
        ? worstPlan((uncovered.length ? uncovered : applications).map((a) => a.replacement!))
        : plans.technology(entry.id, supportEnd);
    return { ...entry, supportEnd, plan, planOf: byReplacement ? "replacement" : "applications", uncovered: uncovered.map(({ id, name, plan }) => ({ id, name, plan })) };
  };
}

/** The plan in words. For a technology that is not replaced, what its applications do instead. */
export function gapText({ plan, planOf, uncovered, impactedApplications }: EolGap): string {
  const some = uncovered.length > 0 && uncovered.length < impactedApplications ? ` (${uncovered.length} of ${impactedApplications} applications)` : "";
  const instead = worstPlan(uncovered.map((a) => a.plan));
  if (planOf === "replacement" && plan.status === "none" && instead.status !== "none") return `no replacement, but the applications leave: ${planText(instead)}${some}`;
  return `${planText(plan)}${some}`;
}

/** What runs out of support within a year, or already has, without an initiative that solves it in time. */
export const listEolGaps = (model: LoadedModel): EolGap[] =>
  listEolEntries(model)
    .filter((e) => eolInUse(e) && e.date <= addMonths(model.today, 12))
    .map(eolGapFinder(model))
    .filter((gap) => gap.uncovered.length > 0);

export function buildDashboard(model: LoadedModel) {
  const { today } = model;
  const in6 = addMonths(today, 6);
  const in12 = addMonths(today, 12);
  const operationalApps = model.applications.filter(isOperational);

  const eolEntries = listEolEntries(model);
  const upcoming = eolEntries.filter((e) => e.date >= today && e.date <= in12);
  const pastEolInUse = eolEntries.filter((e) => e.date < today && eolInUse(e) && e.kind !== "application");

  const dependencies = highRiskDependencies(model, model.risks);
  const eolGaps = listEolGaps(model);

  const radar: RadarEntry[] = operationalApps
    .map((app) => {
      const risk = model.risks.get(app.id)!;
      return {
        id: app.id,
        name: app.name,
        businessDomain: app.businessDomain,
        criticality: app.criticality,
        lifecycleStatus: app.lifecycleStatus,
        level: risk.level,
        score: risk.score,
        findings: risk.findings.map((f) => ({ severity: f.severity, message: f.message })),
      };
    })
    .filter((r) => r.level !== "none")
    .sort((a, b) => b.score - a.score);

  const count = <T,>(items: T[], key: (item: T) => string) =>
    items.reduce<Record<string, number>>((acc, item) => {
      const k = key(item);
      acc[k] = (acc[k] ?? 0) + 1;
      return acc;
    }, {});

  const inFlight = model.initiatives.filter((i) => i.status === "In Progress" || i.status === "Blocked");

  return {
    today,
    kpis: {
      activeApplications: model.applications.filter((a) => a.lifecycleStatus === "Active").length,
      phaseOutApplications: model.applications.filter((a) => a.lifecycleStatus === "Phase-Out").length,
      plannedApplications: model.applications.filter((a) => a.lifecycleStatus === "Planned").length,
      totalApplications: model.applications.length,
      eolWithin6: upcoming.filter((e) => e.date <= in6 && eolInUse(e)).length,
      eolWithin12: upcoming.filter((e) => eolInUse(e)).length,
      pastEolInUse: pastEolInUse.length,
      eolWithoutPlan: eolGaps.length,
      activeInitiatives: model.initiatives.filter((i) => i.status === "In Progress").length,
      blockedInitiatives: model.initiatives.filter((i) => i.status === "Blocked").length,
      inFlightBudget: inFlight.reduce((sum, i) => sum + (i.budget ?? 0), 0),
      highRiskDependencies: dependencies.length,
      criticalDependencies: dependencies.filter((d) => d.severity === "critical").length,
      applicationsAtRisk: radar.filter((r) => r.level === "critical" || r.level === "high").length,
    },
    upcomingEol: upcoming.filter(eolInUse),
    pastEolInUse,
    eolGaps,
    radar,
    dependencies,
    runCosts: costOverview(model),
    distributions: {
      lifecycle: count(model.applications, (a) => a.lifecycleStatus),
      standardization: count(model.technologies, (t) => t.standardizationStatus),
      initiativeStatus: count(model.initiatives, (i) => i.status),
      riskLevels: count(operationalApps, (a) => model.risks.get(a.id)?.level ?? "none"),
    },
  };
}

export type DashboardData = ReturnType<typeof buildDashboard>;
