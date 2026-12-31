import { coolifyIdIn, domainsOf, registeredDomain } from "./hosts";
import type { ItemView, LoadedItem } from "./store";
import { collectionOf } from "./types";

interface Named {
  id: string;
  name: string;
}
type Target = NonNullable<ItemView["suggestion"]>;
type Collection = Target["collection"];

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Say where or as which copy an application runs, not which one it is. */
const ENVIRONMENT = new Set(["prod", "production", "live", "dev", "development", "staging", "stage", "test", "testing", "green", "blue", "main", "master"]);

/** Say which part of an application sends the traces. */
const PART = new Set(["web", "app", "api", "service", "server", "backend", "frontend", "worker"]);

/** Coolify's name for a copy of an application. Often a leftover or a trial, so it is not taken for the original. */
const isClone = (name: string) => /^clone[-_ ]of[-_ ]/i.test(name);

const exact = (name: string) => words(name).join("");
/** The name without environment words, or as it is when there is nothing else in it. */
const essence = (name: string) => words(name).filter((word) => !ENVIRONMENT.has(word)).join("") || exact(name);

/** The name without words for a part as well; nothing when there is no other word. */
const whole = (name: string) => words(name).filter((word) => !ENVIRONMENT.has(word) && !PART.has(word)).join("");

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
function index<T>(things: T[], keysOf: (thing: T) => string | undefined | string[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const thing of things) {
    for (const key of [keysOf(thing)].flat()) if (key) groups.set(key, [...(groups.get(key) ?? []), thing]);
  }
  return groups;
}

/** The only one, or none: a guess between several would be wrong too often. */
const only = (ids: string[]) => (new Set(ids).size === 1 ? ids[0] : undefined);

/** "https://shop.example.com/admin" or "db.internal:5432" → host. An IP address keeps the port, like the items: several things can answer there. */
const hostOf = (address: string) => address.toLowerCase().replace(/^[a-z0-9+.-]+:\/\//, "").replace(/[/?#].*$/, "").replace(/^(.*[a-z].*):\d+$/, "$1");

/**
 * Finds the existing record an undecided item probably stands for. Nothing
 * happens because of it: it is only what a person finds selected. `items` are
 * those of all connections: the same repository or address may be linked in
 * another one. `places` say where applications are reached.
 */
export function suggester(
  items: LoadedItem[],
  records: Record<Collection, Named[]>,
  places: { applicationId: string; address: string | null }[] = [],
): (item: LoadedItem) => Target | null {
  const byName = { application: index(records.application, (r) => exact(r.name)), asset: index(records.asset, (r) => exact(r.name)) };
  const byEssence = index(records.application, (r) => essence(r.name));
  const byWhole = index(records.application, (r) => whole(r.name));
  const linked = items.filter((item) => item.decision === "linked" && item.recordId);
  const linkedByRepository = index(linked, repositoryOf);
  const linkedByName = index(linked.filter(({ kind }) => kind !== "server" && kind !== "repository"), (item) => item.name.toLowerCase());
  /** Address → ids of what is known to answer there. Containers are called by the id of their Coolify resource. */
  const known = index(
    [
      // What is gone has given its domains away. Its id stays its own, and an address stays what somebody has said about it.
      ...linked.map((item) => ({ id: item.recordId!, hosts: item.kind === "host" ? [item.name] : item.kind === "server" ? [] : [item.externalId, ...(item.missingSince ? [] : domainsOf(item.snapshot))] })),
      ...places.flatMap(({ applicationId, address }) => (address ? [{ id: applicationId, hosts: [hostOf(address)] }] : [])),
    ],
    // Of two copies that take turns, "blue.shop.example.com" and "green.…", the one that answers has the address without the colour.
    ({ hosts }) => [...new Set(hosts.flatMap((host) => [host, host.replace(/^(blue|green)\.(?=.+\.)/, "")]))],
  );

  /** Below these, every address is something else that runs here. */
  const own = new Set([...items.flatMap((item) => domainsOf(item.snapshot)), ...places.map(({ address }) => hostOf(address ?? ""))].map(registeredDomain));

  const target = (id: string | undefined, collections: Collection[]): Target | null => {
    for (const collection of collections) {
      const record = records[collection].find((r) => r.id === id);
      if (record) return { collection, id: record.id, name: record.name };
    }
    return null;
  };
  const called = (names: string[], named: Map<string, Named[]>, form: (name: string) => string) => only(names.flatMap((name) => named.get(form(name)) ?? []).map((record) => record.id));

  /** Whoever is known under the address, or else something called like the company that owns it. */
  function atHost(host: string): Target | null {
    const sure = known.get(host) ?? known.get(coolifyIdIn(host) ?? "");
    if (sure) return target(only(sure.map(({ id }) => id)), ["application", "asset"]);
    const domain = registeredDomain(host);
    if (own.has(domain)) return null;
    const names = [...new Set([domain, domain.split(".")[0]])].map(exact);
    const ids = [
      ...(linkedByName.get(host) ?? []).map((item) => item.recordId!),
      ...names.flatMap((name) => [...(byName.application.get(name) ?? []), ...(byName.asset.get(name) ?? [])].map(({ id }) => id)),
    ];
    return target(only(ids), ["application", "asset"]);
  }

  return (item) => {
    if (isClone(item.name)) return null;
    if (item.kind === "host") return atHost(item.name);
    const collection = collectionOf(item.kind);
    const names = namesOf(item);
    // "web-staging" is another server than "web-prod", but the same application.
    const id =
      called(names, byName[collection], exact) ??
      (collection === "application" ? (called(names, byEssence, essence) ?? only((linkedByRepository.get(repositoryOf(item) ?? "") ?? []).flatMap((other) => other.recordId ?? []))) : undefined) ??
      (item.kind === "telemetry" ? (only((linkedByName.get(item.name.toLowerCase()) ?? []).map((other) => other.recordId!)) ?? called(names, byEssence, whole) ?? called(names, byWhole, whole)) : undefined);
    return target(id, [collection]);
  };
}
