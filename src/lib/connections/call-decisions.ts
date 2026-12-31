import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { ApiError, createIn } from "../api/records";
import type { Principal } from "../auth/principal";
import { withChanges } from "../changes";
import type { Database } from "../db/client";
import { readConsistently } from "../db/collections";
import { applicationAssets, applications, assets, connectionFlows, connectionItems, connections, interfaces } from "../db/schema";
import { INTEGRATION_PATTERNS } from "../domain";
import { compareFlows } from "../observed";
import { looseEnum, zodIssues } from "../validation";
import { CALL_DECISIONS, callsIn, interfaceDefaults, interfaceEnds, roleDefault, unknownIn, type Call, type CallsView } from "./calls";
import { byId, loadItems, notFound } from "./store";

/**
 * Calls the connections have found and nobody has documented. A person decides
 * about each of them: it becomes an interface, or it is left out from now on.
 */
const optional = (max: number) => z.string().trim().max(max).nullish();
const decisionsSchema = z
  .array(
    z.strictObject({
      flowId: z.guid("Must be the id of a call").toLowerCase(),
      decision: z.enum(CALL_DECISIONS, `Must be one of: ${CALL_DECISIONS.join(", ")}`),
      /** With "add" and an application at the other end. What is missing is filled in as `interfaceDefaults` says, the name as `interfaceEnds` does. */
      name: optional(200),
      integrationPattern: looseEnum(INTEGRATION_PATTERNS).nullish(),
      protocol: optional(120),
      /** With "add" and an IT asset at the other end. */
      role: optional(200),
    }),
    "Must be a list of decisions",
  )
  .min(1, "Must contain at least one decision");

export type CallDecision = z.output<typeof decisionsSchema>[number];

/** What a decision has created. */
export interface Added {
  collection: "interface" | "applicationAsset";
  id: string;
  name: string;
}

async function load(tx: Database, connectionId?: string): Promise<CallsView> {
  const model = { interfaces: await tx.select().from(interfaces), applicationAssets: await tx.select().from(applicationAssets) };
  const [items, flows] = [await loadItems(tx), await tx.select().from(connectionFlows)];
  const { undocumented, ignored, unknown } = compareFlows(model, items, flows);
  const names = new Map(
    [...(await tx.select({ id: applications.id, name: applications.name }).from(applications)), ...(await tx.select({ id: assets.id, name: assets.name }).from(assets))].map(({ id, name }) => [id, name]),
  );
  const nameOf = (id: string) => names.get(id)!;
  const callers = new Set(flows.map(({ fromItemId }) => fromItemId));
  return {
    undocumented: callsIn(undocumented, nameOf, connectionId),
    ignored: callsIn(ignored, nameOf, connectionId),
    unknown: unknownIn(unknown, nameOf, connectionId),
    unknownCallers: items
      .filter((item) => item.decision === "new" && !item.missingSince && callers.has(item.id) && (!connectionId || item.connectionId === connectionId))
      .map((item) => ({ itemId: item.id, connectionId: item.connectionId, name: item.name })),
  };
}

const assertConnection = async (tx: Database, id: string) => {
  const [connection] = await tx.select({ id: connections.id }).from(connections).where(byId(id));
  if (!connection) throw notFound();
  return connection.id;
};

/** What `id` has found, or all connections together. */
export const undocumentedCalls = (db: Database, id?: string): Promise<CallsView> => readConsistently(db, async (tx) => load(tx, id && (await assertConnection(tx, id))));

function interfaceFor(call: Call, { name, integrationPattern, protocol }: CallDecision) {
  const defaults = interfaceDefaults(call);
  const pattern = integrationPattern || defaults.integrationPattern;
  const { source, target, name: usual } = interfaceEnds(call, pattern);
  const seen = call.found.some(({ evidence }) => evidence === "traces");
  return {
    name: name || usual,
    sourceApplicationId: source.id,
    targetApplicationId: target.id,
    integrationPattern: pattern,
    protocol: protocol === undefined ? defaults.protocol : protocol,
    description: `Found by a connection: ${call.from.name} calls ${call.to.name}, ${seen ? "as traces show" : "as its settings say"}.`,
  };
}

/** Adds the record that documents a call. */
async function document(tx: Database, changes: Parameters<typeof createIn>[1], call: Call, decision: CallDecision): Promise<Added> {
  if (call.to.collection === "asset") {
    const link = await createIn(tx, changes, "applicationAsset", { applicationId: call.from.id, assetId: call.to.id, role: decision.role || roleDefault(call) });
    return { collection: "applicationAsset", id: String(link.id), name: `${call.from.name} uses ${call.to.name}` };
  }
  const created = await createIn(tx, changes, "interface", interfaceFor(call, decision));
  return { collection: "interface", id: String(created.id), name: String(created.name) };
}

/** Why a decision does not fit the call: [field, message]. */
function misfit({ to }: Call, { decision, name, integrationPattern, protocol, role }: CallDecision): [string, string] | undefined {
  const forInterface = name || integrationPattern || protocol;
  if (decision !== "add") return forInterface || role ? ["decision", "Only a call that is added has details"] : undefined;
  if (to.collection === "asset") return forInterface ? ["decision", `"${to.name}" is an IT asset. It gets a link with a role, not an interface`] : undefined;
  return role ? ["role", "Only a link to an IT asset has a role"] : undefined;
}

/**
 * Stores a list of `CallDecision`s, all of them or nothing. `connectionId`
 * limits them to calls that this connection has found.
 */
export async function decideCalls(db: Database, input: unknown, by: Principal, connectionId?: string): Promise<CallsView & { added: Added[] }> {
  const parsed = decisionsSchema.safeParse(input);
  if (!parsed.success) throw new ApiError(422, "Validation failed", zodIssues(parsed.error));
  return withChanges(
    db,
    by,
    async (tx, changes) => {
      const connection = connectionId && (await assertConnection(tx, connectionId));
      const { undocumented, ignored } = await load(tx, connection);
      const calls = new Map([...undocumented, ...ignored].flatMap((call) => call.found.map(({ id }) => [id, call] as const)));
      const itemsOf = (recordId: string) => tx.select({ id: connectionItems.id }).from(connectionItems).where(eq(connectionItems.recordId, recordId));
      const decided = new Set<Call>();
      const added: Added[] = [];
      for (const [index, decision] of parsed.data.entries()) {
        const call = calls.get(decision.flowId);
        const refuse = (status: number, field: string, message: string) =>
          new ApiError(status, `Nothing was saved because of ${call ? `"${call.from.name} → ${call.to.name}"` : "an unknown call"}`, { [`${index}.${field}`]: message });
        if (!call) {
          const [stored] = await tx.select({ connectionId: connectionFlows.connectionId }).from(connectionFlows).where(eq(connectionFlows.id, decision.flowId));
          if (!stored || (connection && stored.connectionId !== connection)) throw refuse(422, "flowId", "There is no such call");
          throw refuse(409, "flowId", "It is documented by now, or one of its ends is not linked to a record any more");
        }
        if (decided.has(call)) throw refuse(422, "flowId", "The list names this call twice");
        decided.add(call);
        const problem = misfit(call, decision);
        if (problem) throw refuse(422, ...problem);

        // All that was ever found between the two, also what is too old to be listed.
        await tx
          .update(connectionFlows)
          .set({ ignored: decision.decision === "ignore" })
          .where(and(inArray(connectionFlows.fromItemId, itemsOf(call.from.id)), inArray(connectionFlows.toItemId, itemsOf(call.to.id))));
        if (decision.decision === "add") added.push(await document(tx, changes, call, decision));
      }
      return { ...(await load(tx, connection)), added };
    },
    // Two people who add the same call at the same time would otherwise both create an interface.
    { exclusive: true },
  );
}
