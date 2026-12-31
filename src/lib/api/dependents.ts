import type { Row } from "./records";
import { IMPORT_ORDER, REFERENCES, type Reference, type ResourceKey } from "./resources";

export interface Dependent {
  key: ResourceKey;
  row: Row;
}

export interface Dependents {
  /** Records that go as well, each after the ones it needs: in this order they can come back. */
  deleted: Dependent[];
  /** Records that stay, but lose their link in `fields`. */
  unlinked: (Dependent & { fields: string[] })[];
}

/** Finds the records of a collection that name one of the `ids` in the field of the reference. */
type Find = (key: ResourceKey, references: (Reference & { ids: Set<string> })[]) => Row[] | Promise<Row[]>;

/**
 * Everything the database deletes or unlinks when a record goes, over all levels
 * and every record once. The delete itself, its preview and the way back use this
 * same walk; they only look in different places.
 */
export async function findDependents(key: ResourceKey, id: string, find: Find): Promise<Dependents> {
  const gone = new Set([id]);
  const deleted: Dependent[] = [];
  const unlinked = new Map<string, Dependents["unlinked"][number]>();
  let level = new Map([[key, new Set([id])]]);
  while (level.size) {
    const next: typeof level = new Map();
    for (const [child, all] of Object.entries(REFERENCES) as [ResourceKey, Reference[]][]) {
      const references = all.flatMap((reference) => (level.has(reference.target) ? [{ ...reference, ids: level.get(reference.target)! }] : []));
      if (!references.length) continue;
      for (const row of await find(child, references)) {
        const rowId = String(row.id);
        if (gone.has(rowId)) continue;
        const affected = references.filter(({ field, ids }) => ids.has(String(row[field])));
        if (affected.some(({ onDelete }) => onDelete === "cascade")) {
          gone.add(rowId);
          deleted.push({ key: child, row });
          next.set(child, (next.get(child) ?? new Set()).add(rowId));
        } else {
          const before = unlinked.get(rowId)?.fields ?? [];
          unlinked.set(rowId, { key: child, row, fields: [...before, ...affected.map(({ field }) => field)] });
        }
      }
    }
    level = next;
  }
  return {
    deleted: deleted.sort((a, b) => IMPORT_ORDER.indexOf(a.key) - IMPORT_ORDER.indexOf(b.key)),
    // A record can lose a link first and turn out to be deleted on a deeper level.
    unlinked: [...unlinked.values()].filter(({ row }) => !gone.has(String(row.id))),
  };
}
