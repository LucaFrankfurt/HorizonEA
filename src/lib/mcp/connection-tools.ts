import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ApiError } from "../api/errors";
import { listConnections, type ConnectionDetails, type ConnectionView, type ItemView } from "../connections/store";
import { applyConnection, connectionDetails, decide, readConnection, type ItemDecision } from "../connections/sync";
import { collectionOf, DECISIONS, type FoundTechnology } from "../connections/types";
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

const connectionSummary = ({ id, kind, name, url, repositories, automatic, problems, lastReadAt, lastAppliedAt, items }: ConnectionView) => ({
  id,
  kind,
  name,
  url,
  ...(kind === "github" ? { repositories } : {}),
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

const connection = z.string().min(1).describe("Name or id of the connection");
const limit = z.number().int().min(1).max(200).default(50).describe("Maximum number of undecided items to return");

/** Connections to Coolify and GitHub. Setting one up is left to the app, because an access token does not belong into a conversation. */
export function registerConnectionTools(server: McpServer, ctx: McpContext) {
  const resolve = async (ref: string) => pick(await listConnections(await ctx.getDb()), ref, "connection");

  server.registerTool(
    "list_connections",
    {
      title: "List connections",
      description:
        "Connections to Coolify and GitHub that HorizonEA reads servers, applications and technologies from, with the number of items by decision (new = nobody has decided yet, missing = no longer at the source) and the problems of the last read. An admin adds them in the app under Settings, Connections.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(async () => result({ connections: (await listConnections(await ctx.getDb())).map(connectionSummary) })),
  );

  server.registerTool(
    "read_connection",
    {
      title: "Read connection",
      description:
        "Asks the source of a connection what exists there and returns the items nobody has decided about, each with the existing record it probably is (suggestion), and the plan: what apply_connection would change. Changes no architecture record. Decide with decide_connection_items next.",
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
        "Says what items of a connection are: linked = this application or, for a server, this IT asset, either an existing record or a new one (create); ignored = leave it out; new = undecided again. All or nothing. Several items can belong to one application, e.g. its web server and its database. Look records up first and ask the user when a suggestion is not certain. Technologies and links follow with apply_connection, and within the hour by themselves when the connection is automatic.",
      inputSchema: z.strictObject({
        connection,
        decisions: z
          .array(
            z.strictObject({
              item: z.string().min(1).describe("Id or name of the item"),
              decision: z.enum(DECISIONS),
              record: z.string().min(1).optional().describe("With linked: name or id of the existing application, or of the IT asset for a server"),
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
        return { itemId: item.id, decision, recordId: record && String(findRecord(model, collectionOf(item.kind), record, { forWrite: true }).id), create };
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
}
