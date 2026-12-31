import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Row } from "../api/records";
import type { ResourceKey } from "../api/resources";
import type { Database } from "../db/client";
import { applicationAssets, applications, applicationTechnologies, assets, auditLog, connectionLinks, technologies, type ConnectionLink, type Technology } from "../db/schema";
import { findRelease, guessProduct } from "../eol-lookup";
import { fieldLabel } from "../history-labels";
import { techLabel } from "../risk";
import { environmentOf, environmentOfLink, FOUND_ROLE, type PlaceEntry } from "../runtime";
import { crossRules } from "../validation";
import type { LoadedItem } from "./store";
import type { FoundTechnology } from "./types";

export interface PlannedChange {
  action: "create" | "link" | "unlink" | "update";
  /** For people, e.g. "Shop uses Node.js 22". */
  text: string;
  /** The item it follows from. */
  itemId: string;
}

export interface SyncPlan {
  changes: PlannedChange[];
  /** Where the source and the repository differ, but a person has to decide. */
  notes: { text: string; itemId: string }[];
}

/** One record to create (`recordId` null), change, or delete (`set` null). */
export interface SyncStep extends PlannedChange {
  key: ResourceKey;
  recordId: string | null;
  set: Row | null;
  /** Stands for the id of the new technology in the steps after this one. */
  plannedId?: string;
  /** The items a new link belongs to. */
  owners?: string[];
}

export interface PreparedSync {
  steps: SyncStep[];
  notes: SyncPlan["notes"];
  /** Changes of the bookkeeping for links that exist already. */
  claimed: ConnectionLink[];
  released: ConnectionLink[];
}

export const publicPlan = ({ steps, notes }: PreparedSync): SyncPlan => ({ changes: steps.map(({ action, text, itemId }) => ({ action, text, itemId })), notes });

/** What identifies a technology and says how long it is supported; one that is planned has all of it. */
type Entry = Pick<Technology, "id" | "name" | "version" | "vendor" | "eolProduct" | "eolCycle" | "releaseDate" | "eolDate" | "extendedSupportEndDate">;
type LinkCollection = ConnectionLink["collection"];
type Found = { found: FoundTechnology; item: LoadedItem };

const fold = (text: string | null | undefined) => (text ?? "").trim().toLowerCase();

/**
 * How well a technology fits what was found: 3 = it is linked to that release
 * cycle, 2 = the name and version say so, 1 = its version belongs to the cycle,
 * 0 = it is something else.
 */
function fit(tech: Entry, { product, name, cycle }: FoundTechnology): number {
  const linked = fold(tech.eolProduct) === product;
  if (linked && fold(tech.eolCycle) === fold(cycle)) return 3;
  if (fold(tech.name) === fold(name) && fold(tech.version) === fold(cycle)) return 2;
  if (!linked && (tech.eolProduct || !guessProduct(tech, [{ name: product, label: name, aliases: [] }]))) return 0;
  // "24.04 LTS" and "17.2" belong to the cycles "24.04" and "17".
  const version = (tech.eolCycle || tech.version).replace(/\s+lts\b.*$/i, "");
  if (!findRelease([{ name: cycle, label: cycle, releaseDate: null, isEol: false, eolFrom: null }], version)) return 0;
  return fold(version) === fold(cycle) ? 2 : 1;
}

/** What the technology does not say yet. Entered values stay, and a date that contradicts them is left out. */
function missingData(tech: Partial<Entry>, found: FoundTechnology): Row {
  if (tech.eolProduct && fold(tech.eolProduct) !== found.product) return {};
  const source: Partial<Entry> = { eolProduct: found.product, eolCycle: found.cycle, releaseDate: found.releaseDate, eolDate: found.eolDate, extendedSupportEndDate: found.extendedSupportEndDate };
  const data: Row = {};
  for (const [field, value] of Object.entries(source)) {
    const fits = !Object.keys(crossRules.technology({ ...tech, ...data, [field]: value })).length;
    if (value && !tech[field as keyof Entry] && fits) data[field] = value;
  }
  return data;
}

const pairKey = (collection: LinkCollection, applicationId: string, targetId: string) => `${collection} ${applicationId} ${targetId}`;
/** "Shop / production" → ["production"]. */
const environmentsOf = (item: LoadedItem) => item.snapshot.facts.Project?.split(" / ").slice(1).slice(-1) ?? [];
/** Short and without versions, so that it stays true. */
const usageOf = (sources: string[]) => `Found in ${[...new Set(sources)].slice(0, 3).join(", ")}`.slice(0, 200);
/** Says when only a database runs there, because nobody calls that from outside (see `keepsData`). */
const roleOf = (environments: string[], items: LoadedItem[]) => `${FOUND_ROLE}${items.every((item) => item.kind === "database") ? " as a database" : ""}${environments.length ? ` (${[...new Set(environments)].join(", ")})` : ""}`.slice(0, 200);

/**
 * Compares what a connection has found with the repository and says what has to
 * be done. Works on stored snapshots only and changes nothing. `items` are those
 * of all connections, because a link stays as long as one item justifies it.
 *
 * What people have entered always wins: records are never deleted, only links
 * the connection has added itself are removed again, and only empty fields are
 * filled in.
 */
export async function planSync(tx: Database, connectionId: string, items: LoadedItem[]): Promise<PreparedSync> {
  const isOwn = (item: LoadedItem | undefined) => item?.connectionId === connectionId;
  const active = items.filter((item) => item.decision === "linked" && !item.missingSince).sort((a, b) => Number(isOwn(b)) - Number(isOwn(a)));
  const applicationNames = new Map((await tx.select({ id: applications.id, name: applications.name }).from(applications)).map((a) => [a.id, a.name]));
  const assetById = new Map((await tx.select().from(assets)).map((a) => [a.id, a]));
  const catalog: Entry[] = await tx.select().from(technologies).orderBy(asc(technologies.name), asc(technologies.version), asc(technologies.id));
  // The link of a connection is about whatever was found there, so it counts for every environment.
  const environmentFor = (link: PlaceEntry) => environmentOfLink(link, assetById.get(link.assetId), () => null);
  const existing = [
    ...(await tx.select().from(applicationTechnologies)).map((link) => ({ id: link.id, collection: "applicationTechnology" as const, applicationId: link.applicationId, targetId: link.technologyId, planned: false, environment: null })),
    ...(await tx.select().from(applicationAssets)).map((link) => ({ id: link.id, collection: "applicationAsset" as const, applicationId: link.applicationId, targetId: link.assetId, planned: link.architectureState === "To-Be", environment: environmentFor(link) })),
  ];
  const linked = new Set(existing.map(({ collection, applicationId, targetId }) => pairKey(collection, applicationId, targetId)));

  const releaseKey = ({ product, cycle }: FoundTechnology) => `${product} ${cycle}`;
  const versionKey = ({ found, item }: Found, version: string) => `${item.recordId} ${releaseKey(found)} ${fold(version)}`;
  /** The exact versions each application runs, from all its items. */
  const versions = new Set(active.flatMap((item) => item.snapshot.technologies.flatMap((found) => (found.version ? versionKey({ found, item }, found.version) : []))));
  const seen = new Map<string, Entry[]>();
  /**
   * The entry that fits best. The catalog can have several for one release, e.g.
   * "17.2" and "17.4". The one the application is linked to comes first, so that
   * a further entry neither adds a link nor moves one. Next is the exact version,
   * of this item or else of another one of the application: an item that knows
   * only the release must not add a second entry for it. An entry of a narrower
   * release, e.g. the LTS "2.516" of Jenkins for "2", is only better than none.
   */
  const find = ({ found, item }: Found): Entry | undefined => {
    const key = releaseKey(found);
    // Many items use the same releases, so the catalog is searched once for each.
    if (!seen.has(key)) seen.set(key, catalog.filter((tech) => fit(tech, found)));
    const rank = (tech: Entry) => {
      const isLinked = linked.has(pairKey("applicationTechnology", item.recordId!, tech.id));
      const isExact = !!found.version && fold(tech.version) === fold(found.version);
      const isNarrower = !!tech.eolCycle && fold(tech.eolCycle) !== fold(found.cycle);
      return (isNarrower ? -1000 : 0) + (isLinked ? 100 : 0) + (isExact ? 20 : versions.has(versionKey({ found, item }, tech.version)) ? 10 : 0) + fit(tech, found);
    };
    return seen.get(key)!.filter((tech) => fit(tech, found)).sort((a, b) => rank(b) - rank(a))[0];
  };

  const creates: SyncStep[] = [];
  const updates: SyncStep[] = [];
  const links: SyncStep[] = [];
  const unlinks: SyncStep[] = [];
  const notes: SyncPlan["notes"] = [];

  /** Completes an entry of the catalog. It is changed here as well, so that the next item finds it complete. */
  const complete = (tech: Entry, { found, item }: Found) => {
    const data = missingData(tech, found);
    if (!Object.keys(data).length) return;
    Object.assign(tech, data);
    const planned = creates.find((step) => step.plannedId === tech.id);
    if (planned) return void Object.assign(planned.set!, data);
    const dates = Object.keys(data).filter((field) => field.endsWith("Date")).map(fieldLabel);
    const text = `${techLabel(tech)} ${dates.length ? `gets missing dates: ${dates.join(", ")}` : "is linked to endoflife.date"}`;
    updates.push({ action: "update", key: "technology", recordId: tech.id, set: data, itemId: item.id, text });
  };
  const findOrPlan = ({ found, item }: Found): Entry => {
    const known = find({ found, item });
    if (known) {
      complete(known, { found, item });
      return known;
    }
    const data = { name: found.name, version: found.cycle, vendor: null, releaseDate: null, eolDate: null, extendedSupportEndDate: null, eolProduct: null, eolCycle: null, ...missingData({}, found) };
    const planned: Entry = { id: randomUUID(), ...data };
    catalog.push(planned);
    seen.set(releaseKey(found), [planned]);
    creates.push({ action: "create", key: "technology", recordId: null, plannedId: planned.id, set: { ...data, category: found.category }, itemId: item.id, text: `${techLabel(planned)} is added to the technologies` });
    return planned;
  };

  // ---- links the source justifies ----
  const wanted = new Map<string, { collection: LinkCollection; applicationId: string; targetId: string; items: LoadedItem[]; details: string[] }>();
  const want = (collection: LinkCollection, item: LoadedItem, targetId: string, details: string[]) => {
    const key = pairKey(collection, item.recordId!, targetId);
    const link = wanted.get(key) ?? { collection, applicationId: item.recordId!, targetId, items: [], details: [] };
    if (!link.items.includes(item)) link.items.push(item);
    link.details.push(...details);
    wanted.set(key, link);
  };
  const servers = new Map(active.filter((item) => item.kind === "server").map((item) => [`${item.connectionId} ${item.externalId}`, item.recordId!]));
  for (const item of active) {
    if (item.kind === "server") continue;
    for (const found of item.snapshot.technologies) {
      const tech = isOwn(item) ? findOrPlan({ found, item }) : find({ found, item });
      if (tech) want("applicationTechnology", item, tech.id, found.sources);
    }
    for (const server of item.snapshot.runsOn) {
      const assetId = servers.get(`${item.connectionId} ${server}`);
      if (assetId) want("applicationAsset", item, assetId, environmentsOf(item));
    }
  }

  // ---- operating systems ----
  const reported = new Map<string, Found[]>();
  for (const item of active) {
    const found = item.snapshot.operatingSystem;
    if (isOwn(item) && item.kind === "server" && found) reported.set(item.recordId!, [...(reported.get(item.recordId!) ?? []), { found, item }]);
  }
  for (const [assetId, systems] of reported) {
    const asset = assetById.get(assetId)!;
    const current = catalog.find((tech) => tech.id === asset.operatingSystemId);
    const same = current && systems.find(({ found }) => fit(current, found));
    if (same) {
      complete(current, same);
      continue;
    }
    const [{ item, found }] = systems;
    // A newer version of the same product is an upgrade; anything else was entered by somebody who may know better.
    const older = current && found.cycle.localeCompare(current.eolCycle || current.version, "en", { numeric: true }) < 0;
    if (current && (older || fold(current.eolProduct) !== found.product)) {
      notes.push({ itemId: item.id, text: `${asset.name} is recorded with ${techLabel(current)}, but the source reports ${techLabel({ name: found.name, version: found.cycle })}` });
      continue;
    }
    const tech = findOrPlan({ found, item });
    updates.push({ action: "update", key: "asset", recordId: assetId, set: { operatingSystemId: tech.id }, itemId: item.id, text: `${asset.name} runs ${techLabel(tech)}${current ? ` instead of ${techLabel(current)}` : ""}` });
  }

  // ---- compare with the links there are ----
  const targetName = (id: string) => assetById.get(id)?.name ?? techLabel(catalog.find((tech) => tech.id === id)!);
  const phrase = (collection: LinkCollection, applicationId: string, targetId: string, holds: boolean) => {
    const verb = collection === "applicationAsset" ? (holds ? "runs on" : "no longer runs on") : holds ? "uses" : "no longer uses";
    return `${applicationNames.get(applicationId)} ${verb} ${targetName(targetId)}`;
  };
  const owners = new Map<string, string[]>();
  for (const { recordId, itemId } of await tx.select().from(connectionLinks)) owners.set(recordId, [...(owners.get(recordId) ?? []), itemId]);
  // A connection never edits a link, so one that was edited has become somebody's own.
  const edited = await tx
    .select({ id: auditLog.recordId })
    .from(auditLog)
    .where(and(eq(auditLog.action, "update"), inArray(auditLog.collection, ["applicationTechnology", "applicationAsset"]), inArray(auditLog.recordId, tx.select({ id: connectionLinks.recordId }).from(connectionLinks))));
  for (const { id } of edited) owners.delete(id!);

  // An application can be linked to an asset several times, once for each environment. Any of
  // these links counts as the one the source justifies, so that none is added next to it.
  const itemById = new Map(items.map((item) => [item.id, item]));
  const current = new Set(existing.filter((link) => !link.planned).map((link) => pairKey(link.collection, link.applicationId, link.targetId)));
  const claimed: ConnectionLink[] = [];
  const released: ConnectionLink[] = [];
  for (const { id, collection, applicationId, targetId, environment } of existing) {
    const key = pairKey(collection, applicationId, targetId);
    const justifying = wanted.get(key)?.items.map((item) => item.id) ?? [];
    // A staging copy that runs there says nothing about a planned production.
    const here = justifying.find((itemId) => isOwn(itemById.get(itemId)) && (!environment || environmentOf(itemById.get(itemId)!) === environment));
    if (here && !current.has(key)) notes.push({ itemId: here, text: `${applicationNames.get(applicationId)} is recorded on ${targetName(targetId)} as planned (To-Be), but the source reports that it already runs there` });
    const holding = owners.get(id);
    if (!holding) continue;
    const added = justifying.filter((itemId) => !holding.includes(itemId));
    const dropped = holding.filter((itemId) => isOwn(itemById.get(itemId)) && !justifying.includes(itemId));
    claimed.push(...added.map((itemId) => ({ itemId, collection, recordId: id })));
    released.push(...dropped.map((itemId) => ({ itemId, collection, recordId: id })));
    if (dropped.length === holding.length + added.length) unlinks.push({ action: "unlink", key: collection, recordId: id, set: null, itemId: dropped[0], text: phrase(collection, applicationId, targetId, false) });
  }
  for (const [key, { collection, applicationId, targetId, items: justifying, details }] of wanted) {
    if (linked.has(key)) continue;
    const own = justifying.find(isOwn);
    if (!own) continue;
    const set = collection === "applicationTechnology" ? { applicationId, technologyId: targetId, usage: usageOf(details) } : { applicationId, assetId: targetId, role: roleOf(details, justifying) };
    links.push({ action: "link", key: collection, recordId: null, set, owners: justifying.map((item) => item.id), itemId: own.id, text: phrase(collection, applicationId, targetId, true) });
  }

  return { steps: [...creates, ...updates, ...links, ...unlinks], notes, claimed, released };
}
