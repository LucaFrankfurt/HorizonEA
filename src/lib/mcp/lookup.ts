import { ApiError, type Row } from "../api/records";
import { REFERENCES, RESOURCES, type Reference, type ResourceKey } from "../api/resources";
import type { LoadedModel } from "../data/portfolio";
import { techLabel } from "../risk";
import type { Technology } from "../db/schema";

/** Rows of a collection inside the loaded model. */
export function rowsOf(model: LoadedModel, key: ResourceKey): Row[] {
  const rows: Record<ResourceKey, unknown[]> = {
    application: model.applications,
    technology: model.technologies,
    asset: model.assets,
    interface: model.interfaces,
    applicationTechnology: model.applicationTechnologies,
    applicationAsset: model.applicationAssets,
    initiative: model.initiatives,
    initiativeItem: model.initiativeItems,
    initiativePhase: model.initiativePhases,
    capability: model.capabilities,
    applicationCapability: model.applicationCapabilities,
    applicationCost: model.applicationCosts,
  };
  return rows[key] as Row[];
}

/** Readable label; collections without a name of their own fall back to the id. */
export const labelOf = (key: ResourceKey, row: Row) =>
  key === "technology" ? techLabel(row as unknown as Technology) : String(row.name ?? row.id);

const fold = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
const singular: Record<ResourceKey, string> = {
  application: "application",
  technology: "technology",
  asset: "asset",
  interface: "interface",
  applicationTechnology: "application-technology link",
  applicationAsset: "application-asset link",
  initiative: "initiative",
  initiativeItem: "initiative item",
  initiativePhase: "initiative phase",
  capability: "business capability",
  applicationCapability: "application-capability link",
  applicationCost: "run cost line",
};
export const nounOf = (key: ResourceKey) => singular[key];
const NAMELESS: ResourceKey[] = ["applicationTechnology", "applicationAsset", "initiativeItem", "applicationCapability", "applicationCost"];

/**
 * Finds one record by id or by its exact, case-insensitive name. Technologies
 * match by "name version" first and by name alone when that is unambiguous.
 * Pass `forWrite` to skip that second step: once "Redis" is deleted, repeating
 * the call must not hit "Redis 7". Errors name close matches or the way to find
 * the record, so a model can correct itself in one step.
 */
export function findRecord(model: LoadedModel, key: ResourceKey, ref: string, options: { forWrite?: boolean } = {}): Row {
  const rows = rowsOf(model, key);
  const wanted = fold(ref);
  const byId = rows.find((row) => String(row.id).toLowerCase() === wanted);
  if (byId) return byId;

  // labelOf leaves out a version the name already contains, e.g. "Neo4j" 4; accept "Neo4j 4" as well.
  let matches = rows.filter((row) => fold(labelOf(key, row)) === wanted || (key === "technology" && fold(`${row.name} ${row.version}`) === wanted));
  if (!matches.length && key === "technology" && !options.forWrite) matches = rows.filter((row) => fold(String(row.name)) === wanted);
  if (matches.length === 1) return matches[0];

  if (matches.length > 1) {
    const candidates = matches.slice(0, 10).map((row) => `${labelOf(key, row)} (id ${row.id})`);
    throw new ApiError(422, `"${ref}" matches ${matches.length} ${RESOURCES[key].label.toLowerCase()}: ${candidates.join(", ")}. Use the id.`);
  }
  const close = rows.filter((row) => {
    if (!row.name) return false;
    const label = fold(labelOf(key, row));
    return label.includes(wanted) || wanted.includes(fold(String(row.name))) || wanted.split(" ").every((word) => label.includes(word));
  });
  const hint = close.length
    ? ` Did you mean: ${close.slice(0, 8).map((row) => labelOf(key, row)).join(", ")}?`
    : NAMELESS.includes(key)
      ? " These records have no name: use the id."
      : " Use the search tool to look it up.";
  throw new ApiError(404, `No ${nounOf(key)} found for "${ref}".${hint}`);
}

/** Replaces "name or id" fields (e.g. `sourceApplication`) with the id columns the validation schemas expect. */
export function resolveReferences(model: LoadedModel, key: ResourceKey, input: Row): Row {
  const out = { ...input };
  for (const { field, label, target } of REFERENCES[key] ?? []) {
    if (!(label in out)) continue;
    const ref = out[label];
    delete out[label];
    out[field] = ref === null ? null : findRecord(model, target, String(ref)).id;
  }
  return out;
}

/** Everything that disappears or loses its reference when the database cascades this delete. */
export function dependentsOf(model: LoadedModel, key: ResourceKey, id: string) {
  const deleted: Partial<Record<ResourceKey, Row[]>> = {};
  const unlinked: Partial<Record<ResourceKey, Row[]>> = {};
  for (const [child, references] of Object.entries(REFERENCES) as [ResourceKey, Reference[]][]) {
    for (const { field, target, onDelete } of references) {
      if (target !== key) continue;
      const group = onDelete === "cascade" ? deleted : unlinked;
      const rows = rowsOf(model, child).filter((row) => row[field] === id && !group[child]?.includes(row));
      if (rows.length) group[child] = [...(group[child] ?? []), ...rows];
    }
  }
  return { deleted, unlinked };
}
