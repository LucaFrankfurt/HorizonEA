import { createHash } from "node:crypto";
import { ApiError } from "./api/errors";
import { createIn, deleteIn, lockRecord, updateIn } from "./api/records";
import type { ResourceKey } from "./api/resources";
import type { Principal } from "./auth/principal";
import { withChanges } from "./changes";
import { loadModelIn, type LoadedModel } from "./data/portfolio";
import { formatDate } from "./dates";
import type { Database } from "./db/client";
import { isOperational, techLabel } from "./risk";

/** One record to create (`recordId` null), change, or delete (`set` null). */
interface StepChange {
  key: ResourceKey;
  recordId: string | null;
  set: Record<string, unknown> | null;
}

/**
 * What a finished initiative means for the landscape: the old application is
 * retired, the new one is current, technology links and platforms point to the
 * new version. The result is a list of proposals; a person decides which apply.
 */
export interface CompletionStep {
  /** Names the step and, behind the last colon, what it does: a step that would do something else has another id. */
  id: string;
  group: "Applications" | "Technologies" | "Platforms" | "Interfaces" | "Run costs" | "Phases";
  text: string;
  /** Why the step is not ticked by default. */
  caution?: string;
  changes: StepChange[];
}

export function planCompletion(model: LoadedModel, initiativeId: string): CompletionStep[] {
  // "Retain" keeps the landscape as it is; what is mapped was only looked at.
  const initiative = model.initiatives.find((i) => i.id === initiativeId);
  const items = initiative?.strategy === "Retain" ? [] : model.initiativeItems.filter((item) => item.initiativeId === initiativeId);
  const applications = new Map(model.applications.map((a) => [a.id, a]));
  const technologies = new Map(model.technologies.map((t) => [t.id, t]));
  const openElsewhere = new Map(model.initiatives.filter((i) => i.id !== initiativeId && i.status !== "Completed").map((i) => [i.id, i.name]));
  const label = (id: string) => techLabel(technologies.get(id)!);
  const steps: CompletionStep[] = [];
  const propose = (name: string, group: CompletionStep["group"], text: string, changes: StepChange | StepChange[], cautions: string[] = []) => {
    const list = [changes].flat();
    const content = createHash("sha256").update(JSON.stringify([text, list])).digest("hex").slice(0, 12);
    steps.push({ id: `${name}:${content}`, group, text, caution: cautions.join(". ") || undefined, changes: list });
  };

  // ---- applications ----
  const appItems = items.filter((item) => item.kind === "Application");
  const kept = new Set(appItems.flatMap((item) => item.targetApplicationId ?? []));
  const retired = new Set(appItems.flatMap((item) => (item.sourceApplicationId && !kept.has(item.sourceApplicationId) ? [item.sourceApplicationId] : [])));
  /** Said of everything that only makes sense when the application really goes. */
  const doubts = (id: string) => {
    if (!retired.has(id) || applications.get(id)!.lifecycleStatus === "Retired") return [];
    const others = new Set(model.initiativeItems.filter((item) => item.sourceApplicationId === id).flatMap((item) => openElsewhere.get(item.initiativeId) ?? []));
    return others.size ? [`${applications.get(id)!.name} is also being changed by ${[...others].join(", ")}`] : [];
  };
  for (const id of retired) {
    const app = applications.get(id)!;
    if (app.lifecycleStatus !== "Retired") propose(`retire:${id}`, "Applications", `${app.name} is retired`, { key: "application", recordId: id, set: { lifecycleStatus: "Retired" } }, doubts(id));
  }
  for (const id of kept) {
    const app = applications.get(id)!;
    const set = {
      ...(app.lifecycleStatus === "Planned" ? { lifecycleStatus: "Active" } : {}),
      ...(app.architectureState === "To-Be" ? { architectureState: "Both" } : {}),
      ...((app.lifecycleStatus === "Planned" || app.architectureState === "To-Be") && !app.goLiveDate ? { goLiveDate: model.today } : {}),
    };
    if (Object.keys(set).length) propose(`activate:${id}`, "Applications", `${app.name} is active and part of the current landscape`, { key: "application", recordId: id, set });
  }

  // ---- technologies and platforms ----
  // An initiative that names applications changes the stack of those; one that names none changes everyone's.
  const inScope = (id: string) => (appItems.length ? kept.has(id) : applications.get(id)?.lifecycleStatus !== "Retired");
  /** Replaced technology → its successors. Several mappings may name the same one. */
  const successors = new Map<string, string[]>();
  for (const { sourceTechnologyId: from, targetTechnologyId: to } of items) {
    if (from && from !== to) successors.set(from, [...new Set([...(successors.get(from) ?? []), ...(to ? [to] : [])])]);
  }
  // 1 → 2 and 2 → 3: after the completion, what is on 2 has just got there and is not to be moved on.
  if (initiative?.status === "Completed") for (const to of [...successors.values()].flat()) successors.delete(to);

  for (const [id, app] of applications) {
    if (!inScope(id)) continue;
    const links = model.applicationTechnologies.filter((l) => l.applicationId === id);
    const open = new Set(links.filter((l) => successors.has(l.technologyId)));
    // What belongs together is one step: two technologies that get the same successor, or one that is a successor itself.
    for (const first of open) {
      const old = new Set([first]);
      const next = new Set(successors.get(first.technologyId));
      for (let size = 0; size !== old.size + next.size; ) {
        size = old.size + next.size;
        for (const link of open) {
          const targets = successors.get(link.technologyId)!;
          if (!old.has(link) && (next.has(link.technologyId) || targets.some((to) => next.has(to)) || [...old].some((l) => targets.includes(l.technologyId)))) old.add(link);
          if (old.has(link)) targets.forEach((to) => next.add(to));
        }
      }
      old.forEach((link) => open.delete(link));

      const added = [...next].filter((to) => !links.some((l) => l.technologyId === to));
      const gone = [...old].filter((l) => !next.has(l.technologyId));
      const changes = gone.map((link): StepChange => {
        const own = added.findIndex((to) => successors.get(link.technologyId)!.includes(to));
        const [to] = own < 0 ? [] : added.splice(own, 1);
        return { key: "applicationTechnology", recordId: link.id, set: to ? { technologyId: to } : null };
      });
      for (const to of added) changes.push({ key: "applicationTechnology", recordId: null, set: { applicationId: id, technologyId: to, usage: first.usage } });
      if (!changes.length) continue;
      const before = names([...old].map((l) => label(l.technologyId)));
      const after = names([...next].map(label));
      const recorded = changes.every((change) => change.set === null);
      const text = !next.size ? `${app.name} no longer uses ${before}` : recorded ? `${app.name} no longer uses ${names(gone.map((l) => label(l.technologyId)))}; ${after} is already recorded` : `${app.name} uses ${after} instead of ${before}`;
      propose(`link:${first.id}`, "Technologies", text, changes);
    }
  }

  for (const asset of model.assets) {
    const from = asset.operatingSystemId;
    if (!from || !successors.has(from)) continue;
    const hosted = [...new Set(model.applicationAssets.filter((l) => l.assetId === asset.id && applications.get(l.applicationId)?.lifecycleStatus !== "Retired").map((l) => l.applicationId))];
    if (appItems.length && !hosted.some(inScope)) continue;
    const [to, ...alternatives] = successors.get(from)!;
    const others = hosted.filter((id) => !inScope(id)).map((id) => applications.get(id)!.name);
    propose(
      `platform:${asset.id}`,
      "Platforms",
      to ? `${asset.name} runs ${label(to)} instead of ${label(from)}` : `${asset.name} no longer runs ${label(from)}`,
      { key: "asset", recordId: asset.id, set: { operatingSystemId: to ?? null } },
      [...(others.length ? [`Also hosts ${others.join(", ")}`] : []), ...(alternatives.length ? [`The initiative also names ${names(alternatives.map(label))}`] : [])],
    );
  }

  // ---- interfaces ----
  const isCurrent = (id: string) => {
    const app = applications.get(id)!;
    return !retired.has(id) && (kept.has(id) || (isOperational(app) && app.architectureState !== "To-Be"));
  };
  for (const iface of model.interfaces) {
    const ends = [iface.sourceApplicationId, iface.targetApplicationId];
    const name = `"${iface.name}" (${applications.get(ends[0])!.name} → ${applications.get(ends[1])!.name})`;
    if (ends.some((id) => retired.has(id))) {
      propose(`drop:${iface.id}`, "Interfaces", `${name} is removed`, { key: "interface", recordId: iface.id, set: null }, [...new Set(ends.flatMap(doubts))]);
    } else if (iface.architectureState === "To-Be" && ends.some((id) => kept.has(id)) && ends.every(isCurrent)) {
      propose(`current:${iface.id}`, "Interfaces", `${name} is in use`, { key: "interface", recordId: iface.id, set: { architectureState: "Both" } });
    }
  }

  // ---- run costs ----
  for (const cost of [...model.applicationCosts].sort((a, b) => (a.validFrom ?? "").localeCompare(b.validFrom ?? ""))) {
    if (!retired.has(cost.applicationId) || (cost.validTo && cost.validTo <= model.today)) continue;
    const costs = `${cost.category} costs of ${applications.get(cost.applicationId)!.name}`;
    const later = cost.validFrom && cost.validFrom > model.today;
    propose(
      `cost:${cost.id}`,
      "Run costs",
      later ? `${costs} planned from ${formatDate(cost.validFrom)} are removed` : `${costs} end today`,
      { key: "applicationCost", recordId: cost.id, set: later ? null : { validTo: model.today } },
      doubts(cost.applicationId),
    );
  }

  // ---- phases ----
  for (const phase of model.initiativePhases.filter((p) => p.initiativeId === initiativeId && p.status !== "Completed")) {
    propose(`phase:${phase.id}`, "Phases", `"${phase.name}" is completed`, { key: "initiativePhase", recordId: phase.id, set: { status: "Completed" } });
  }
  return steps;
}

const names = (list: string[]) => (list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : (list[0] ?? ""));

/**
 * Completes the initiative and applies the accepted steps, all or nothing. The
 * plan is worked out again inside the transaction, while nobody else can change
 * anything: when a step is no longer the one that was shown, nothing happens and
 * the caller has to look again.
 */
export async function completeInitiative(db: Database, initiativeId: string, accept: string[], by: Principal, revisions?: number[]) {
  return withChanges(
    db,
    by,
    async (tx, changes) => {
      const { id } = await lockRecord(tx, "initiative", initiativeId, revisions);
      // Before the status changes: a completed initiative has other steps.
      const steps = new Map(planCompletion(await loadModelIn(tx), String(id)).map((step) => [step.id, step]));
      const accepted = [...new Set(accept)];
      if (accepted.some((id) => !steps.has(id))) throw new ApiError(409, "The landscape has changed since the preview. Please review the changes again");
      const initiative = await updateIn(tx, changes, "initiative", String(id), { status: "Completed" });
      for (const { key, recordId, set } of accepted.flatMap((id) => steps.get(id)!.changes)) {
        if (!recordId) await createIn(tx, changes, key, set!);
        else if (set) await updateIn(tx, changes, key, recordId, set);
        else await deleteIn(tx, changes, key, recordId);
      }
      return { initiative, applied: accepted.length };
    },
    { exclusive: true },
  );
}
