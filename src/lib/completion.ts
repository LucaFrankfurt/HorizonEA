import { ApiError } from "./api/errors";
import { deleteIn, updateIn } from "./api/records";
import type { ResourceKey } from "./api/resources";
import type { Principal } from "./auth/principal";
import { withChanges } from "./changes";
import { loadModelFrom, type LoadedModel } from "./data/portfolio";
import type { Database } from "./db/client";
import { isOperational, techLabel } from "./risk";

/**
 * What a finished initiative means for the landscape: the old application is
 * retired, the new one is current, technology links and platforms point to the
 * new version. The result is a list of proposals; a person decides which apply.
 */
export interface CompletionStep {
  /** Identifies the step between preview and confirmation. */
  id: string;
  group: "Applications" | "Technologies" | "Platforms" | "Interfaces" | "Run costs" | "Phases";
  text: string;
  /** Why the step is not ticked by default. */
  caution?: string;
  key: ResourceKey;
  recordId: string;
  /** Fields to set; null deletes the record. */
  set: Record<string, unknown> | null;
}

export function planCompletion(model: LoadedModel, initiativeId: string): CompletionStep[] {
  const items = model.initiativeItems.filter((item) => item.initiativeId === initiativeId);
  const applications = new Map(model.applications.map((a) => [a.id, a]));
  const technologies = new Map(model.technologies.map((t) => [t.id, t]));
  const openElsewhere = new Map(model.initiatives.filter((i) => i.id !== initiativeId && i.status !== "Completed").map((i) => [i.id, i.name]));
  const steps: CompletionStep[] = [];

  // ---- applications ----
  const appItems = items.filter((item) => item.kind === "Application");
  const kept = new Set(appItems.flatMap((item) => item.targetApplicationId ?? []));
  const retired = new Set(appItems.flatMap((item) => (item.sourceApplicationId && !kept.has(item.sourceApplicationId) ? [item.sourceApplicationId] : [])));
  for (const id of retired) {
    const app = applications.get(id)!;
    if (app.lifecycleStatus === "Retired") continue;
    const others = [...new Set(model.initiativeItems.filter((item) => item.sourceApplicationId === id).flatMap((item) => openElsewhere.get(item.initiativeId) ?? []))];
    steps.push({
      id: `retire:${id}`,
      group: "Applications",
      text: `${app.name} is retired`,
      caution: others.length ? `Also being changed by ${others.join(", ")}` : undefined,
      key: "application",
      recordId: id,
      set: { lifecycleStatus: "Retired" },
    });
  }
  for (const id of kept) {
    const app = applications.get(id)!;
    const set = {
      ...(app.lifecycleStatus === "Planned" ? { lifecycleStatus: "Active" } : {}),
      ...(app.architectureState === "To-Be" ? { architectureState: "Both" } : {}),
      ...(app.lifecycleStatus === "Planned" && !app.goLiveDate ? { goLiveDate: model.today } : {}),
    };
    if (Object.keys(set).length) steps.push({ id: `activate:${id}`, group: "Applications", text: `${app.name} is active and part of the current landscape`, key: "application", recordId: id, set });
  }

  // ---- technologies and platforms ----
  // An initiative that names applications changes the stack of those; one that names none changes everyone's.
  const mapped = new Set([...kept].filter((id) => !retired.has(id)));
  const inScope = (applicationId: string) => (appItems.length ? mapped.has(applicationId) : applications.get(applicationId)?.lifecycleStatus !== "Retired");
  for (const { sourceTechnologyId: from, targetTechnologyId: to } of items) {
    if (!from || from === to) continue;
    const source = techLabel(technologies.get(from)!);
    const target = to ? techLabel(technologies.get(to)!) : null;
    for (const link of model.applicationTechnologies.filter((l) => l.technologyId === from && inScope(l.applicationId))) {
      const name = applications.get(link.applicationId)!.name;
      const linked = to !== null && model.applicationTechnologies.some((l) => l.applicationId === link.applicationId && l.technologyId === to);
      steps.push({
        id: `link:${link.id}`,
        group: "Technologies",
        text: !target ? `${name} no longer uses ${source}` : linked ? `${name} no longer uses ${source}; ${target} is already recorded` : `${name} uses ${target} instead of ${source}`,
        key: "applicationTechnology",
        recordId: link.id,
        set: !to || linked ? null : { technologyId: to },
      });
    }
    for (const asset of model.assets.filter((a) => a.operatingSystemId === from)) {
      const hosted = model.applicationAssets.filter((l) => l.assetId === asset.id && applications.get(l.applicationId)?.lifecycleStatus !== "Retired").map((l) => l.applicationId);
      if (appItems.length && !hosted.some(inScope)) continue;
      const others = hosted.filter((id) => !inScope(id)).map((id) => applications.get(id)!.name);
      steps.push({
        id: `platform:${asset.id}`,
        group: "Platforms",
        text: target ? `${asset.name} runs ${target} instead of ${source}` : `${asset.name} no longer runs ${source}`,
        caution: others.length ? `Also hosts ${others.join(", ")}` : undefined,
        key: "asset",
        recordId: asset.id,
        set: { operatingSystemId: to },
      });
    }
  }

  // ---- interfaces ----
  const isCurrent = (id: string) => {
    const app = applications.get(id)!;
    return !retired.has(id) && (kept.has(id) || (isOperational(app) && app.architectureState !== "To-Be"));
  };
  for (const iface of model.interfaces) {
    const ends = [iface.sourceApplicationId, iface.targetApplicationId];
    const between = `${applications.get(ends[0])!.name} → ${applications.get(ends[1])!.name}`;
    if (ends.some((id) => retired.has(id))) {
      steps.push({ id: `drop:${iface.id}`, group: "Interfaces", text: `"${iface.name}" (${between}) is removed`, key: "interface", recordId: iface.id, set: null });
    } else if (iface.architectureState === "To-Be" && ends.some((id) => kept.has(id)) && ends.every(isCurrent)) {
      steps.push({ id: `current:${iface.id}`, group: "Interfaces", text: `"${iface.name}" (${between}) is in use`, key: "interface", recordId: iface.id, set: { architectureState: "Both" } });
    }
  }

  // ---- run costs ----
  for (const cost of model.applicationCosts) {
    if (!retired.has(cost.applicationId) || (cost.validTo && cost.validTo <= model.today) || (cost.validFrom && cost.validFrom > model.today)) continue;
    steps.push({ id: `cost:${cost.id}`, group: "Run costs", text: `${cost.category} costs of ${applications.get(cost.applicationId)!.name} end today`, key: "applicationCost", recordId: cost.id, set: { validTo: model.today } });
  }

  // ---- phases ----
  for (const phase of model.initiativePhases.filter((p) => p.initiativeId === initiativeId && p.status !== "Completed")) {
    steps.push({ id: `phase:${phase.id}`, group: "Phases", text: `"${phase.name}" is completed`, key: "initiativePhase", recordId: phase.id, set: { status: "Completed" } });
  }
  return steps;
}

/**
 * Completes the initiative and applies the accepted steps, all or nothing. The
 * plan is worked out again inside the transaction: when a step no longer fits,
 * because somebody changed the landscape, nothing happens and the caller has to
 * look again.
 */
export async function completeInitiative(db: Database, initiativeId: string, accept: string[], by: Principal, revisions?: number[]) {
  return withChanges(db, by, async (tx, changes) => {
    const initiative = await updateIn(tx, changes, "initiative", initiativeId, { status: "Completed" }, { revisions });
    const steps = new Map(planCompletion(await loadModelFrom(tx), initiativeId).map((step) => [step.id, step]));
    const unknown = accept.filter((id) => !steps.has(id));
    if (unknown.length) throw new ApiError(409, "The landscape has changed since the preview. Please review the changes again");
    for (const id of new Set(accept)) {
      const { key, recordId, set } = steps.get(id)!;
      if (set) await updateIn(tx, changes, key, recordId, set);
      else await deleteIn(tx, changes, key, recordId);
    }
    return { initiative, applied: accept.length };
  });
}
