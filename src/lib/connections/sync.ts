import { and, eq, gt, inArray, isNull, lt, not, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { nounOf } from "../api/nouns";
import { ApiError, createIn, deleteIn, toApiError, updateIn } from "../api/records";
import type { Principal } from "../auth/principal";
import { withChanges } from "../changes";
import type { Database } from "../db/client";
import { readConsistently } from "../db/collections";
import { applicationAssets, applications, assets, connectionFlows, connectionItems, connectionLinks, connections, type Connection, type ConnectionItem } from "../db/schema";
import { environmentOf } from "../runtime";
import { unseal } from "../secret-box";
import { zodIssues } from "../validation";
import { dropOldHosts, inParts, isExpected, storeFlows } from "./flow-store";
import { planSync, publicPlan, type PlannedChange } from "./plan";
import { readSource } from "./read";
import { byId, getConnection, loadItems, notFound, type ConnectionDetails, type ConnectionView, type ItemView, type LoadedItem } from "./store";
import { suggester } from "./suggest";
import { collectionOf, DECISIONS, recordCollectionOf, SOURCE_KINDS } from "./types";

/**
 * The way from the source to the repository: read → decide → apply. Reading and
 * deciding only change what is known about the connection; `applyConnection` is
 * what changes links, technologies and assets.
 */
export type Reader = typeof readSource;

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------
/** A read that worked has set `lastReadAt`, one that failed has left a problem. After 10 minutes its process must have died. */
const isRunning = and(
  gt(connections.lastStartedAt, sql`now() - interval '10 minutes'`),
  or(isNull(connections.lastReadAt), lt(connections.lastReadAt, connections.lastStartedAt)),
  eq(connections.problems, []),
);
const isDue = and(eq(connections.automatic, true), sql`coalesce(${connections.lastStartedAt} < now() - interval '24 hours', true)`);

/** Marks the start. Only one of several callers gets the connection, also on different replicas. Rounded, because a Date has no microseconds. */
async function startRead(db: Database, where: SQL | undefined): Promise<Connection | undefined> {
  const [connection] = await db
    .update(connections)
    .set({ lastStartedAt: sql`date_trunc('milliseconds', now())`, problems: [] })
    .where(and(where, sql`(${isRunning}) is not true`))
    .returning();
  return connection;
}

/** Asks the source. Its messages are stored and shown, so the token is taken out in case one contains it. */
async function ask({ id, kind, url, token, repositories, readAddresses }: Connection, read: Reader) {
  const secret = unseal(token, id);
  const clean = (text: string) => text.replaceAll(secret, "…").slice(0, 300);
  try {
    const { items, problems, ...calls } = await read(kind, { url, token: secret, repositories, ...(readAddresses && { readAddresses }) });
    const found = new Map(items.map((item) => [item.externalId, item]));
    return {
      found,
      ...calls,
      problems: problems.map(({ externalId, message }) => {
        const name = found.get(externalId)?.name ?? (externalId.includes("/") ? externalId : ""); // a Coolify id says nothing to people
        return { externalId, message: clean(message.toLowerCase().includes(name.toLowerCase()) ? message : `${name}: ${message}`) };
      }),
    };
  } catch (error) {
    throw new ApiError(502, clean(error instanceof Error ? error.message : "") || "The source cannot be read");
  }
}

async function finishRead(db: Database, connection: Connection, read: Reader) {
  const { id: connectionId } = connection;
  const thisRead = and(eq(connections.id, connectionId), eq(connections.lastStartedAt, connection.lastStartedAt!));
  try {
    const { found, problems, ...calls } = await ask(connection, read);
    await db.transaction(async (tx) => {
      const [current] = await tx.select({ id: connections.id }).from(connections).where(thisRead).for("update");
      if (!current) throw new ApiError(409, "The connection was changed while it was being read. Read it again");

      const present = and(eq(connectionItems.connectionId, connectionId), isNull(connectionItems.missingSince));
      // What could not be read is not gone. What is in the answer has been read, also when there is a problem with a part of it.
      const unreadable = new Set(problems.map((p) => p.externalId));
      const gone = (await tx.select({ id: connectionItems.id, externalId: connectionItems.externalId }).from(connectionItems).where(present)).filter(
        ({ externalId }) => !found.has(externalId) && !unreadable.has(externalId) && !unreadable.has(externalId.split("#")[0]),
      );
      if (!found.size && gone.length) throw new ApiError(502, "The source lists nothing at all any more, so everything was left as it is");

      for (const items of inParts([...found.values()])) {
        await tx
          .insert(connectionItems)
          .values(items.map(({ kind, externalId, name, ...snapshot }) => ({ connectionId, kind, externalId, name, snapshot })))
          .onConflictDoUpdate({
            target: [connectionItems.connectionId, connectionItems.externalId],
            set: { kind: sql`excluded.kind`, name: sql`excluded.name`, snapshot: sql`excluded.snapshot`, missingSince: null },
          });
      }
      await storeFlows(tx, connectionId, calls);
      for (const items of inParts(gone)) await tx.update(connectionItems).set({ missingSince: sql`now()` }).where(and(inArray(connectionItems.id, items.map((item) => item.id)), not(isExpected)));
      await dropOldHosts(tx, connectionId, [...found.values()].flatMap(({ kind, externalId }) => (kind === "host" ? [externalId] : [])));
      await tx.update(connections).set({ lastReadAt: sql`now()`, problems: problems.map((p) => p.message) }).where(thisRead);
    });
  } catch (error) {
    const problem = toApiError(error);
    await db.update(connections).set({ problems: [problem.message] }).where(thisRead);
    throw problem;
  }
}

/** Reads the source now and stores what it has. Decisions stay; the repository is not touched. */
export async function readConnection(db: Database, id: string, read: Reader = readSource): Promise<ConnectionDetails> {
  const connection = await startRead(db, byId(id));
  if (!connection) {
    await getConnection(db, id);
    throw new ApiError(409, "This connection is being read right now. Try again in a moment");
  }
  await finishRead(db, connection, read);
  return connectionDetails(db, id);
}

/** The daily read. Answers false when it is not due, e.g. because another replica has just started it. */
export async function readIfDue(db: Database, id: string, read: Reader): Promise<boolean> {
  const connection = await startRead(db, and(byId(id), isDue));
  if (connection) await finishRead(db, connection, read);
  return !!connection;
}

export const dueConnections = (db: Database) => db.select({ id: connections.id, name: connections.name }).from(connections).where(isDue);

// ---------------------------------------------------------------------------
// Look and decide
// ---------------------------------------------------------------------------
const itemView = (item: LoadedItem, suggestion: ItemView["suggestion"]): ItemView => ({
  id: item.id,
  kind: item.kind,
  externalId: item.externalId,
  name: item.name,
  url: item.snapshot.url ?? null,
  facts: item.snapshot.facts,
  technologies: item.snapshot.technologies,
  operatingSystem: item.snapshot.operatingSystem ?? null,
  unresolved: item.snapshot.unresolved,
  decision: item.decision,
  record: item.decision === "linked" ? { collection: recordCollectionOf(item), id: item.recordId!, name: item.recordName! } : null,
  suggestion,
  missingSince: item.missingSince,
});

const namedRecords = async (tx: Database) => ({
  application: await tx.select({ id: applications.id, name: applications.name }).from(applications),
  asset: await tx.select({ id: assets.id, name: assets.name }).from(assets),
});

/** What the last read found, what was decided about it, and what applying it would do. Servers come first. */
export const connectionDetails = (db: Database, id: string): Promise<ConnectionDetails> =>
  readConsistently(db, async (tx) => {
    const connection = await getConnection(tx, id);
    const items = await loadItems(tx);
    const places = await tx.select({ applicationId: applicationAssets.applicationId, address: applicationAssets.address }).from(applicationAssets);
    const suggest = suggester(items, await namedRecords(tx), places);
    return {
      connection,
      items: items
        .filter((item) => item.connectionId === connection.id)
        .sort((a, b) => SOURCE_KINDS.indexOf(a.kind) - SOURCE_KINDS.indexOf(b.kind))
        .map((item) => itemView(item, item.decision === "new" ? suggest(item) : null)),
      plan: publicPlan(await planSync(tx, connection.id, items)),
    };
  });

const decided = {
  decision: z.enum(DECISIONS, `Must be one of: ${DECISIONS.join(", ")}`),
  recordId: z.guid("Must be a valid id").toLowerCase().nullish(),
};
const decisionsSchema = z
  .array(
    z.strictObject({
      itemId: z.guid("Must be the id of an item").toLowerCase(),
      ...decided,
      create: z
        .strictObject({ name: z.string("Required").trim().min(1, "Required").max(200), businessDomain: z.string().trim().max(120).nullish() })
        .nullish(),
      /** What the item showed when the decision was made. Without it the last one wins. */
      previous: z.strictObject(decided).nullish(),
    }),
    "Must be a list of decisions",
  )
  .min(1, "Must contain at least one decision");

export type ItemDecision = z.input<typeof decisionsSchema>[number];

/** Facts that change too often for a description, that become a link, or that say more about the callers. */
const PASSING = new Set(["Status", "Image", "Proxy", "Server", "Calls", "Calls to others", "Called by", "Used by", "Found in", "Note"]);

/** The new record as the source describes it. What others only call is a service of somebody else. */
function recordFor(item: ConnectionItem, name: string, businessDomain: string | null | undefined, connection: Connection) {
  const { Description: own, ...found } = item.snapshot.facts;
  const facts = item.kind === "host" ? { Address: item.name, ...found } : found;
  const details = Object.entries(facts).filter(([fact]) => !PASSING.has(fact)).map(([fact, value]) => `${fact}: ${value}`);
  const description = [own, `Added by the connection "${connection.name}".`, details.join("; ")].filter(Boolean).join("\n").slice(0, 4000);
  return item.kind === "server"
    ? { name, assetType: "Server", environment: environmentOf(item), description }
    : { name, businessDomain, description, hostingModel: item.kind === "host" ? "SaaS" : "Cloud", lifecycleStatus: "Active", architectureState: "Both" };
}

/** Stores a list of `ItemDecision`s, all of them or nothing. The links follow with the next `applyConnection`. */
export async function decide(db: Database, id: string, input: unknown, by: Principal): Promise<ConnectionDetails> {
  const parsed = decisionsSchema.safeParse(input);
  if (!parsed.success) throw new ApiError(422, "Validation failed", zodIssues(parsed.error));
  await withChanges(db, by, async (tx, changes) => {
    const [connection] = await tx.select().from(connections).where(byId(id)).for("update");
    if (!connection) throw notFound();
    const all = new Map((await loadItems(tx)).filter((item) => item.connectionId === connection.id).map((item) => [item.id, item]));
    /** Those the list has not named yet. */
    const items = new Map(all);
    // All of them at once, or somebody with a long list would have to save it once for each.
    const overtaken = parsed.data.flatMap(({ itemId, previous }, index) => {
      const item = items.get(itemId);
      if (!item || !previous || (previous.decision === item.decision && (!previous.recordId || previous.recordId === item.recordId))) return [];
      return [{ index, name: item.name, now: { new: "undecided", ignored: "ignored", linked: `linked to "${item.recordName}"` }[item.decision] }];
    });
    if (overtaken.length) {
      const issues = Object.fromEntries(overtaken.map(({ index, now }) => [`${index}.previous`, `Someone else was faster, it is now ${now}`]));
      throw new ApiError(409, `Nothing was saved because of "${overtaken[0].name}"`, issues);
    }
    const records = await namedRecords(tx);
    /** Several items may stand for the same new record. */
    const created = new Map<string, string>();
    /** Items that stand for something else than before. */
    const moved: string[] = [];
    for (const [index, { itemId, decision, recordId, create }] of parsed.data.entries()) {
      const item = items.get(itemId);
      const refuse = (field: string, message: string) => new ApiError(422, `Nothing was saved because of ${item ? `"${item.name}"` : "an unknown item"}`, { [`${index}.${field}`]: message });
      if (!item) throw refuse("itemId", "This connection has no such item, or the list names it twice");
      items.delete(itemId);
      const isKnownAsset = item.kind === "host" && records.asset.some((record) => record.id === recordId);
      const collection = isKnownAsset ? "asset" : collectionOf(item.kind);
      if (decision !== "linked" && (recordId || create)) throw refuse("decision", "Only a linked item has a record");
      if (decision === "linked" && !recordId === !create) throw refuse("recordId", "Name either an existing record or a new one");
      if (recordId && !records[collection].some((record) => record.id === recordId)) throw refuse("recordId", `There is no ${nounOf(collection)}${item.kind === "host" ? " and no IT asset" : ""} with this id`);
      if (create && collection === "application" && !create.businessDomain) throw refuse("create.businessDomain", "A new application needs a business domain");
      const name = create?.name.toLowerCase();
      if (records[collection].some((record) => record.name.toLowerCase() === name)) throw refuse("create.name", `There is already an ${nounOf(collection)} with this name. Link the item to it`);

      const key = name && `${collection} ${name}`;
      let target = recordId ?? (key && created.get(key));
      if (create && key && !target) {
        // What runs here says more about the record than an address that belongs to it as well.
        const sharing = parsed.data.filter((other) => other.create?.name.toLowerCase() === name).flatMap((other) => all.get(other.itemId) ?? []);
        const best = sharing.find((other) => other.kind !== "host" && collectionOf(other.kind) === collection) ?? item;
        target = String((await createIn(tx, changes, collection, recordFor(best, create.name, create.businessDomain, connection))).id);
        created.set(key, target);
      }
      await tx.update(connectionItems).set({ decision, recordId: target ?? null, recordCollection: item.kind === "host" && target ? collection : null }).where(eq(connectionItems.id, itemId));
      if (item.recordId && item.recordId !== target) moved.push(itemId);
    }
    // Which calls are ignored was said about the records they were between.
    if (moved.length) await tx.update(connectionFlows).set({ ignored: false }).where(or(inArray(connectionFlows.fromItemId, moved), inArray(connectionFlows.toItemId, moved)));
  });
  return connectionDetails(db, id);
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------
/** Brings the linked records in step with the last read. The plan is worked out again while nobody else can change anything. */
export async function applyConnection(db: Database, id: string, by: Principal): Promise<{ applied: PlannedChange[]; connection: ConnectionView }> {
  const applied = await withChanges(
    db,
    by,
    async (tx, changes) => {
      const [connection] = await tx.select({ id: connections.id }).from(connections).where(byId(id)).for("update");
      if (!connection) throw notFound();
      const plan = await planSync(tx, connection.id, await loadItems(tx));
      const claimed = [...plan.claimed];
      const created = new Map<unknown, unknown>();
      for (const { key, recordId, set, plannedId, owners } of plan.steps) {
        const input = set && Object.fromEntries(Object.entries(set).map(([field, value]) => [field, created.get(value) ?? value]));
        if (!input) await deleteIn(tx, changes, key, recordId!);
        else if (recordId) await updateIn(tx, changes, key, recordId, input);
        else {
          const record = await createIn(tx, changes, key, input);
          if (plannedId) created.set(plannedId, record.id);
          for (const itemId of owners ?? []) claimed.push({ itemId, collection: key as (typeof claimed)[number]["collection"], recordId: String(record.id) });
        }
      }
      if (claimed.length) await tx.insert(connectionLinks).values(claimed).onConflictDoNothing();
      for (const { itemId, recordId } of plan.released) await tx.delete(connectionLinks).where(and(eq(connectionLinks.itemId, itemId), eq(connectionLinks.recordId, recordId)));
      if (plan.steps.length) await tx.update(connections).set({ lastAppliedAt: sql`now()` }).where(eq(connections.id, connection.id));
      return publicPlan(plan).changes;
    },
    { exclusive: true },
  );
  return { applied, connection: await getConnection(db, id) };
}
