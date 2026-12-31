import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ApiError } from "../api/errors";
import { decideCalls, undocumentedCalls } from "../connections/call-decisions";
import { CALL_DECISIONS, type Call } from "../connections/calls";
import { listConnections, type ConnectionDetails, type ConnectionView, type ItemView } from "../connections/store";
import { applyConnection, connectionDetails, decide, readConnection, type ItemDecision } from "../connections/sync";
import { collectionOf, DECISIONS, type FoundTechnology } from "../connections/types";
import { loadComparison } from "../data/flows";
import type { LoadedModel } from "../data/portfolio";
import { INTEGRATION_PATTERNS } from "../domain";
import type { InterfaceStatus } from "../observed";
import { techLabel } from "../risk";
import { guarded, loadContextModel, result, type McpContext } from "./context";
import { findRecord } from "./lookup";
import { paginate } from "./views";

const fold = (text: string) => text.trim().toLowerCase();

/** One of several things with an id and a name, or an error the model can act on. */
function pick<T extends { id: string; name: string }>(things: T[], ref: string, noun: string, others: (thing: T) => string[] = () => []): T {
  const wanted = fold(ref);
  const byId = things.find((thing) => thing.id === wanted);
  const matches = byId ? [byId] : things.filter((thing) => [thing.name, ...others(thing)].some((name) => fold(name) === wanted));
  if (matches.length === 1) return matches[0];
  const list = (some: T[]) => some.slice(0, 10).map((thing) => `${thing.name} (id ${thing.id})`).join(", ");
  if (matches.length) throw new ApiError(422, `"${ref}" matches ${matches.length} ${noun}s: ${list(matches)}. Use the id.`);
  const close = things.filter((thing) => fold(thing.name).includes(wanted));
  throw new ApiError(404, `No ${noun} found for "${ref}".${close.length ? ` Did you mean: ${list(close)}?` : ""}`);
}

const technologyText = (found: FoundTechnology) => `${techLabel({ name: found.name, version: found.cycle })}${found.eolDate ? ` (supported until ${found.eolDate})` : ""}`;

/** An item in few words; the REST API has all of it. */
const itemSummary = ({ id, kind, name, facts, technologies, operatingSystem, unresolved, suggestion }: ItemView) => ({
  id,
  kind,
  name,
  facts,
  technologies: technologies.map(technologyText),
  ...(operatingSystem ? { operatingSystem: technologyText(operatingSystem) } : {}),
  ...(unresolved.length ? { unresolved: unresolved.map((u) => `${u.name}: ${u.reason}`) } : {}),
  suggestion,
});

const connectionSummary = ({ id, kind, name, url, repositories, readAddresses, automatic, problems, lastReadAt, lastAppliedAt, items }: ConnectionView) => ({
  id,
  kind,
  name,
  url,
  ...(kind === "github" ? { repositories } : {}),
  ...(kind === "coolify" ? { readAddresses } : {}),
  automatic,
  problems,
  lastReadAt: lastReadAt?.toISOString() ?? null,
  lastAppliedAt: lastAppliedAt?.toISOString() ?? null,
  items,
});

const detailsView = ({ connection, items, plan }: ConnectionDetails, page: { limit: number; offset: number }) => ({
  connection: connectionSummary(connection),
  undecided: paginate(items.filter((item) => item.decision === "new" && !item.missingSince).map(itemSummary), page),
  plan: { changes: plan.changes.map((change) => change.text), notes: plan.notes.map((note) => note.text) },
});

/** An address can belong to an application or to an IT asset; everything else can only be one of them. */
function recordIdOf(model: LoadedModel, item: ItemView, ref: string): string {
  const inCollection = (key: "application" | "asset") => String(findRecord(model, key, ref, { forWrite: true }).id);
  if (item.kind !== "host") return inCollection(collectionOf(item.kind));
  const isNamed = ({ id, name }: { id: string; name: string }) => [id, name].some((text) => fold(text) === fold(ref));
  const [application, asset] = [model.applications.some(isNamed), model.assets.some(isNamed)];
  if (application && asset) throw new ApiError(422, `"${ref}" is the name of an application and of an IT asset. Use the id.`);
  return inCollection(asset ? "asset" : "application");
}

const callSummary = ({ id, from, to, protocol, calls, lastSeenAt, found }: Call) => ({
  flowId: id,
  from: from.name,
  to: to.name,
  toIs: to.collection === "asset" ? "IT asset" : "application",
  protocol,
  callsWithin24Hours: calls,
  lastSeenAt: lastSeenAt.toISOString(),
  evidence: found.map(({ from, to, evidence, detail }) => (evidence === "traces" ? `traces: ${from} calls ${to}` : `configuration: ${from} has the address of ${to}${detail ? ` in ${detail}` : ""}`)),
});

const connection = z.string().min(1).describe("Name or id of the connection");
const limit = z.number().int().min(1).max(200).default(50).describe("Maximum number of undecided items to return");

/** Connections to Coolify, GitHub and Grafana. Setting one up is left to the app, because an access token does not belong into a conversation. */
export function registerConnectionTools(server: McpServer, ctx: McpContext) {
  const resolve = async (ref: string) => pick(await listConnections(await ctx.getDb()), ref, "connection");

  server.registerTool(
    "list_connections",
    {
      title: "List connections",
      description:
        "Connections to Coolify, GitHub and Grafana that HorizonEA reads servers, applications, technologies and calls between applications from, with the number of items by decision (new = nobody has decided yet, missing = no longer at the source) and the problems of the last read. An admin adds them in the app under Settings, Connections.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(async () => result({ connections: (await listConnections(await ctx.getDb())).map(connectionSummary) })),
  );

  server.registerTool(
    "read_connection",
    {
      title: "Read connection",
      description:
        "Asks the source of a connection what exists there and returns the items nobody has decided about, each with the existing record it probably is (suggestion), and the plan: what apply_connection would change. The kind host is an address that others call, telemetry a service that sends traces. Changes no architecture record. Decide with decide_connection_items next; calls between items that are linked then appear in compare_data_flows.",
      inputSchema: z.strictObject({
        connection,
        refresh: z.boolean().default(true).describe("false = return the result of the last read without asking the source, e.g. for the next page"),
        limit,
        offset: z.number().int().min(0).default(0).describe("Items to skip; pass nextOffset of the previous page"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    guarded(async ({ connection: ref, refresh, ...page }) => {
      const { id } = await resolve(ref);
      const db = await ctx.getDb();
      return result(detailsView(await (refresh ? readConnection(db, id) : connectionDetails(db, id)), page));
    }),
  );

  server.registerTool(
    "decide_connection_items",
    {
      title: "Decide about connection items",
      description:
        "Says what items of a connection are: linked = this application, for a server this IT asset, and for a host either of them; an existing record or a new one (create, for a host a SaaS application); ignored = leave it out; new = undecided again. All or nothing. Several items can belong to one application, e.g. its web server and its database. Look records up first and ask the user when a suggestion is not certain. Technologies and links follow with apply_connection, and within the hour by themselves when the connection is automatic.",
      inputSchema: z.strictObject({
        connection,
        decisions: z
          .array(
            z.strictObject({
              item: z.string().min(1).describe("Id or name of the item"),
              decision: z.enum(DECISIONS),
              record: z.string().min(1).optional().describe("With linked: name or id of the existing application, or of the IT asset for a server or a host"),
              create: z
                .strictObject({ name: z.string().min(1).describe("Name of the new record"), businessDomain: z.string().optional().describe("Needed for an application; reuse an existing one") })
                .optional()
                .describe("With linked: adds the record. Items that create the same name share it"),
            }),
          )
          .min(1),
        limit,
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    guarded(async ({ connection: ref, decisions, limit }) => {
      const { id } = await resolve(ref);
      const db = await ctx.getDb();
      const { items } = await connectionDetails(db, id);
      const model = await loadContextModel(ctx);
      const input = decisions.map(({ item: itemRef, decision, record, create }): ItemDecision => {
        const item = pick(items, itemRef, "item", ({ externalId }) => [externalId]);
        return { itemId: item.id, decision, recordId: record && recordIdOf(model, item, record), create };
      });
      return result({ decided: input.length, ...detailsView(await decide(db, id, input, ctx.principal), { limit, offset: 0 }) });
    }),
  );

  server.registerTool(
    "apply_connection",
    {
      title: "Apply connection",
      description:
        "Brings the records linked to a connection in step with its last read: adds technologies with their support dates, links applications to technologies and servers, sets the operating system of servers, and removes links that the connection has added before and the source no longer confirms. Never deletes a record or overwrites what people have entered. Runs as a dry run unless dryRun=false; show the changes to the user first.",
      inputSchema: z.strictObject({ connection, dryRun: z.boolean().default(true).describe("true = only list the changes, false = make them") }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guarded(async ({ connection: ref, dryRun }) => {
      const { id } = await resolve(ref);
      const db = await ctx.getDb();
      const { plan } = await connectionDetails(db, id);
      const changes = dryRun ? plan.changes : (await applyConnection(db, id, ctx.principal)).applied;
      return result({ dryRun, applied: !dryRun && changes.length > 0, changes: changes.map((change) => change.text), notes: plan.notes.map((note) => note.text) });
    }),
  );

  server.registerTool(
    "compare_data_flows",
    {
      title: "Compare data flows with reality",
      description:
        "Compares the documented interfaces with what connections have found: calls in the traces of Grafana, and addresses in the settings of Coolify applications. Returns how many interfaces were seen (called within 30 days), are configured (the address is set, no call recorded within the last 30 days), not seen (the caller sends traces, but none of the last 30 days shows this call; lastSeenAt = the last one before) or not checked (nothing connected could have seen it); the interfaces not seen; undocumented calls between known records, each with a flowId for decide_data_flows, and those somebody has ignored; unknown addresses that known applications call; and unknownCallers, services and applications of which nobody has said what they are, so that their calls are in none of the lists. Settle both with decide_connection_items, which needs the connection and the itemId named there. Not seen is a hint, not a verdict: a call may be rare or leave no trace, or go to one of the undecidedAddresses of the caller, so settle those first.",
      inputSchema: z.strictObject({
        limit: z.number().int().min(1).max(200).default(50).describe("Maximum number of entries in each list"),
        offset: z.number().int().min(0).default(0).describe("Entries to skip in each list; pass nextOffset of the list"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(async (page) => {
      const db = await ctx.getDb();
      const model = await loadContextModel(ctx);
      const [comparison, calls] = [await loadComparison(model, ctx.principal, db), await undocumentedCalls(db)];
      const connections = new Map((await listConnections(db)).map(({ id, name }) => [id, name]));
      const nameOf = (id: string) => model.applications.find((app) => app.id === id)?.name ?? null;
      const interfaces: Record<InterfaceStatus, number> = { seen: 0, configured: 0, "not seen": 0, "not checked": 0 };
      for (const { status } of comparison.interfaces.values()) interfaces[status]++;
      const notSeen = model.interfaces.filter(({ id }) => comparison.interfaces.get(id)?.status === "not seen");
      return result({
        interfaces,
        notSeen: paginate(
          notSeen.map(({ id, name, sourceApplicationId, targetApplicationId }) => ({ id, name, source: nameOf(sourceApplicationId), target: nameOf(targetApplicationId), lastSeenAt: comparison.interfaces.get(id)!.lastSeenAt?.toISOString() ?? null, undecidedAddresses: comparison.interfaces.get(id)!.undecided })),
          page,
        ),
        undocumented: paginate(calls.undocumented.map(callSummary), page),
        ignored: paginate(calls.ignored.map(callSummary), page),
        unknown: paginate(
          calls.unknown.map(({ itemId, connectionId, name, callers, calls: number, lastSeenAt }) => ({ itemId, connection: connections.get(connectionId), address: name, calledBy: callers, callsWithin24Hours: number, lastSeenAt: lastSeenAt.toISOString() })),
          page,
        ),
        unknownCallers: paginate(calls.unknownCallers.map(({ itemId, connectionId, name }) => ({ itemId, connection: connections.get(connectionId), name })), page),
      });
    }),
  );

  server.registerTool(
    "decide_data_flows",
    {
      title: "Decide about undocumented calls",
      description:
        "Says what happens with undocumented calls from compare_data_flows: add = document it, as an interface between two applications or as a link from an application to an IT asset; ignore = leave it out from now on; restore = list an ignored one again. All or nothing. Ask the user before you add or ignore anything: a recorded call can be a test, or part of an interface that exists under another name. Data objects are linked to the new interface with create_interface_data_object.",
      inputSchema: z.strictObject({
        decisions: z
          .array(
            z.strictObject({
              flowId: z.string().min(1).describe("flowId from compare_data_flows"),
              decision: z.enum(CALL_DECISIONS),
              name: z.string().optional().describe('With add, for an interface: its name. Default: "<caller> to <called application>", or with Database Integration "<called application> to <caller> (database)"'),
              integrationPattern: z.enum(INTEGRATION_PATTERNS).optional().describe('With add, for an interface. Default: Synchronous API, or Database Integration for a database protocol, which makes the called application the source'),
              protocol: z.string().optional().describe("With add, for an interface. Default: what the connection has found"),
              role: z.string().optional().describe('With add, for an IT asset: what it is for, e.g. "Database". Say "Database" or "Storage" when it only keeps data, such as a cache. Otherwise the application counts as running there'),
            }),
          )
          .min(1),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    guarded(async ({ decisions }) => {
      const { added, undocumented, ignored } = await decideCalls(await ctx.getDb(), decisions, ctx.principal);
      return result({ decided: decisions.length, added, undocumented: undocumented.length, ignored: ignored.length });
    }),
  );
}
