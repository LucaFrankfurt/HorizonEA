import { nameOfHost } from "./hosts";
import type { ItemView } from "./store";
import { namesOf } from "./suggest";
import type { ItemDecision } from "./sync";
import { collectionOf, type ItemKind } from "./types";

/** What somebody has chosen for an item but not saved yet. What was typed stays while the choice changes. */
export interface Draft {
  choice: "link" | "create" | "ignore";
  /** Name of the record to link to. */
  record: string;
  /** Name of the record to create. */
  name: string;
  businessDomain: string;
  /** What the item showed when the draft was begun. Without it, what the item shows now counts. */
  previous?: ItemDecision["previous"];
}
export type Drafts = Record<string, Draft>;
/** Messages by field, "_" for the whole item. */
export type DraftIssues = Record<string, string>;
export interface Named {
  id: string;
  name: string;
}
export type Records = Record<ReturnType<typeof collectionOf>, Named[]>;

/** What an item can be linked to. An address may also belong to an IT asset; where an application has the same name, the asset says what it is. */
export function linkable(kind: ItemKind, records: Records): Named[] {
  if (kind !== "host") return records[collectionOf(kind)];
  const taken = new Set(records.application.map((application) => application.name.toLowerCase()));
  return [...records.application, ...records.asset.map((asset) => (taken.has(asset.name.toLowerCase()) ? { ...asset, name: `${asset.name} (IT asset)` } : asset))];
}

/** Only those of the given items: what was kept from an earlier visit may be about items that are gone. */
export const draftsOf = (items: ItemView[], drafts: Drafts): Drafts => {
  const ids = new Set(items.map((item) => item.id));
  return Object.fromEntries(Object.entries(drafts).filter(([id]) => ids.has(id)));
};

/** A copy without one of the items. */
export const without = <T>(byItem: Record<string, T>, id: string): Record<string, T> => Object.fromEntries(Object.entries(byItem).filter(([key]) => key !== id));

/** For drafts whose items have changed and whose author knows it: they are based on what the page shows next. */
export const rebased = (drafts: Drafts, ids: string[]): Drafts =>
  Object.fromEntries(Object.entries(drafts).map(([id, draft]) => [id, ids.includes(id) ? { ...draft, previous: undefined } : draft]));

const shown = (item: ItemView) => ({ decision: item.decision, recordId: item.record?.id });

export const newDraft = (item: ItemView, choice: Draft["choice"], businessDomain = ""): Draft => ({
  choice,
  record: item.record?.name ?? item.suggestion?.name ?? "",
  name: item.kind === "repository" ? item.name : item.kind === "host" ? nameOfHost(item.name) : namesOf(item).at(-1)!,
  businessDomain,
  previous: shown(item),
});

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Names differ in case only by accident, unless both exist. */
const byName = (records: Named[], name: string) => records.find((record) => record.name === name.trim()) ?? records.find((record) => same(record.name, name));

/** False while a decision is only being looked at. */
export function isChange(item: ItemView, draft: Draft | undefined): draft is Draft {
  if (!draft) return false;
  if (draft.choice === "ignore") return item.decision !== "ignored";
  return draft.choice === "create" || !item.record || !same(item.record.name, draft.record);
}

const FIELDS: Record<string, string> = { recordId: "record", "create.name": "name", "create.businessDomain": "businessDomain" };

/** Turns the drafts into the body of PUT …/items, or says what is missing. `issuesOf` brings the answer of the server back to the items. */
export function toDecisions(items: ItemView[], drafts: Drafts, records: Records) {
  const changed = items.filter((item) => isChange(item, drafts[item.id])).map((item) => ({ item, draft: drafts[item.id], collection: collectionOf(item.kind) as keyof Records }));
  const issues: Record<string, DraftIssues> = {};
  const decisions = changed.map(({ item, draft, collection }): ItemDecision => {
    const previous = draft.previous ?? shown(item);
    if (draft.choice === "ignore") return { itemId: item.id, decision: "ignored", previous };
    const linked = { itemId: item.id, decision: "linked" as const, previous };
    const create = ({ name, businessDomain }: Draft) => ({ name: name.trim(), ...(collection === "application" && { businessDomain: businessDomain.trim() }) });
    if (draft.choice === "create") {
      const missing = Object.entries(create(draft)).filter(([, value]) => !value);
      if (missing.length) issues[item.id] = Object.fromEntries(missing.map(([field]) => [field, "Required"]));
      return { ...linked, create: create(draft) };
    }
    const wanted = draft.record.trim();
    // A suggestion is meant as it is, also when something else has the same name.
    const known = item.suggestion?.name === wanted ? item.suggestion : byName(linkable(item.kind, records), wanted);
    if (known) return { ...linked, recordId: known.id };
    // Several items often make up one new application, so the others may name it before it exists.
    const planned = wanted && changed.find((other) => other.draft.choice === "create" && other.collection === collection && same(other.draft.name, wanted));
    if (planned) return { ...linked, create: create(planned.draft) };
    issues[item.id] = { record: wanted ? `There is no "${wanted}". Choose one from the list, or create it` : "Choose one from the list" };
    return linked;
  });
  /** `answer` has keys such as "3.create.name". */
  const issuesOf = (answer: Record<string, string>) => {
    const found: Record<string, DraftIssues> = {};
    for (const [key, message] of Object.entries(answer)) {
      const [, index, field] = /^(\d+)\.(.+)$/.exec(key) ?? [];
      const id = decisions[Number(index)]?.itemId;
      if (id) found[id] = { ...found[id], [FIELDS[field] ?? "_"]: message };
    }
    return found;
  };
  return { decisions, issues, issuesOf };
}
