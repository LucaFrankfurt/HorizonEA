import type { LoadedItem } from "./store";
import { collectionOf } from "./types";

interface Named {
  id: string;
  name: string;
}

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Say where or as which copy an application runs, not which one it is. */
const ENVIRONMENT = new Set(["prod", "production", "live", "dev", "development", "staging", "stage", "test", "testing", "green", "blue", "main", "master"]);

/** Coolify's name for a copy of an application. Often a leftover or a trial, so it is not taken for the original. */
const isClone = (name: string) => /^clone[-_ ]of[-_ ]/i.test(name);

const exact = (name: string) => words(name).join("");
/** The name without environment words, or as it is when there is nothing else in it. */
const essence = (name: string) => words(name).filter((word) => !ENVIRONMENT.has(word)).join("") || exact(name);

/** Coolify calls things "owner/shop:main-<uuid>" or "umami-<uuid>" until somebody gives them a name. The last one is the shortest. */
export function namesOf({ name, externalId }: Pick<LoadedItem, "name" | "externalId">): string[] {
  const plain = name.replace(new RegExp(`[-_ ]?(${externalId.replace(/\W/g, "\\$&")}|(?=[a-z]*\\d)[a-z0-9]{24})$`), "") || name;
  const repository = /^[\w-]+\/([\w.-]+)(?::.*)?$/.exec(plain)?.[1];
  return repository ? [plain, repository] : [plain];
}

/** "owner/repo" of a repository, or of what is deployed from one. */
const repositoryOf = ({ kind, externalId, snapshot }: LoadedItem) =>
  /^[\w-]+\/[\w.-]+/.exec(kind === "repository" ? externalId : (snapshot.facts.Repository ?? ""))?.[0].toLowerCase();

/** Groups by key; things without one are left out. */
function index<T>(things: T[], keyOf: (thing: T) => string | undefined): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const thing of things) {
    const key = keyOf(thing);
    if (key) groups.set(key, [...(groups.get(key) ?? []), thing]);
  }
  return groups;
}

/** The only one, or none: a guess between several would be wrong too often. */
const only = (ids: string[]) => (new Set(ids).size === 1 ? ids[0] : undefined);

/**
 * Finds the existing record an undecided item probably stands for. Nothing
 * happens because of it: it is only what a person finds selected. `items` are
 * those of all connections: the same repository may be linked in another one.
 */
export function suggester(items: LoadedItem[], records: { application: Named[]; asset: Named[] }): (item: LoadedItem) => Named | null {
  const byName = { application: index(records.application, (r) => exact(r.name)), asset: index(records.asset, (r) => exact(r.name)) };
  const byEssence = index(records.application, (r) => essence(r.name));
  const linkedByRepository = index(items.filter((item) => item.decision === "linked"), repositoryOf);
  return (item) => {
    if (isClone(item.name)) return null;
    const collection = collectionOf(item.kind);
    const names = namesOf(item);
    const called = (named: Map<string, Named[]>, form: (name: string) => string) => only(names.flatMap((name) => named.get(form(name)) ?? []).map((record) => record.id));
    // "web-staging" is another server than "web-prod", but the same application.
    const id =
      called(byName[collection], exact) ??
      (collection === "application" ? (called(byEssence, essence) ?? only((linkedByRepository.get(repositoryOf(item) ?? "") ?? []).flatMap((other) => other.recordId ?? []))) : undefined);
    return records[collection].find((record) => record.id === id) ?? null;
  };
}
