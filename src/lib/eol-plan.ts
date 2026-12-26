import { daysBetween } from "./dates";
import type { Initiative, InitiativeItem } from "./db/schema";

/**
 * Compares the end of support with the roadmap: does an open initiative replace
 * the technology, or move the application, before support runs out?
 */
export type EolPlanStatus = "none" | "in-time" | "late" | "undated";

export interface EolPlan {
  status: EolPlanStatus;
  initiative?: { id: string; name: string; blocked: boolean; targetDate: string | null };
  /** Days from the end of support to the target date: positive = too late, negative = days to spare. */
  gapDays?: number;
}

type Roadmap = { initiatives: Initiative[]; initiativeItems: InitiativeItem[] };

/** Open initiatives per replaced technology and per moved application. "Retain" keeps things as they are, so it is no plan. */
export function planIndex({ initiatives, initiativeItems }: Roadmap) {
  const open = new Map(initiatives.filter((i) => i.status !== "Completed" && i.strategy !== "Retain").map((i) => [i.id, i]));
  const technologies = new Map<string, Initiative[]>();
  const applications = new Map<string, Initiative[]>();
  for (const item of initiativeItems) {
    const initiative = open.get(item.initiativeId);
    if (!initiative) continue;
    for (const [map, id] of [[technologies, item.sourceTechnologyId], [applications, item.sourceApplicationId]] as const) {
      if (id) map.set(id, [...(map.get(id) ?? []), initiative]);
    }
  }
  return {
    technology: (id: string, supportEnd: string) => bestPlan(technologies.get(id), supportEnd),
    application: (id: string, supportEnd: string) => bestPlan(applications.get(id), supportEnd),
  };
}

/** The initiative that finishes first counts. */
function bestPlan(initiatives: Initiative[] | undefined, supportEnd: string): EolPlan {
  if (!initiatives?.length) return { status: "none" };
  const [first] = [...initiatives].sort((a, b) => (a.targetDate ?? "9999").localeCompare(b.targetDate ?? "9999"));
  const initiative = { id: first.id, name: first.name, blocked: first.status === "Blocked", targetDate: first.targetDate };
  if (!first.targetDate) return { status: "undated", initiative };
  const gapDays = daysBetween(supportEnd, first.targetDate);
  return { status: gapDays > 0 ? "late" : "in-time", initiative, gapDays };
}

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** Short text, e.g. "planned late, 170 days after support ends". */
export function planText({ status, gapDays = 0, initiative }: EolPlan): string {
  const blocked = initiative?.blocked ? ", currently blocked" : "";
  switch (status) {
    case "none":
      return "no plan";
    case "undated":
      return `planned without a target date${blocked}`;
    case "late":
      return `planned late, ${days(gapDays)} after support ends${blocked}`;
    case "in-time":
      return `planned in time, ${gapDays ? `${days(-gapDays)} to spare` : "on the last day"}${blocked}`;
  }
}
