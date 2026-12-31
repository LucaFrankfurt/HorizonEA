import { randomUUID } from "node:crypto";
import { and, asc, count, eq, getTableColumns, not, sql } from "drizzle-orm";
import { z } from "zod";
import { ApiError } from "../api/errors";
import type { Database } from "../db/client";
import { applications, assets, connectionItems, connections, type Connection, type ConnectionItem } from "../db/schema";
import { encryptionProblem, seal } from "../secret-box";
import { zodIssues, type Issues } from "../validation";
import type { SyncPlan } from "./plan";
import { CONNECTION_KINDS, type collectionOf, type Decision, type FoundTechnology, type ItemKind, type Unresolved } from "./types";

/** Connections and their items as the settings page, /api/connections and the MCP tools see them. The access token never leaves the server. */
const GITHUB_API = "https://api.github.com";
const MAX_REPOSITORIES = 50;

const address = (example: string) =>
  z
    .string("Required")
    .trim()
    .min(1, "Required")
    .max(2000)
    .transform((text, ctx) => {
      const refuse = (message: string) => {
        ctx.addIssue({ code: "custom", message });
        return z.NEVER;
      };
      if (!URL.canParse(text)) return refuse(`Enter a complete address, e.g. ${example}`);
      const url = new URL(text);
      if (url.protocol !== "https:" && url.protocol !== "http:") return refuse("The address must start with https:// or http://");
      if (url.username || url.password) return refuse("The address must not contain a user name or password");
      return (url.origin + url.pathname).replace(/\/+$/, "");
    });

/** One per line or as an array, by name or by the address of the page. */
const repositories = z.preprocess(
  (value) => (typeof value === "string" ? value.split(/[\s,]+/) : (value ?? [])),
  z.array(z.string()).transform((entries, ctx) => {
    const names = new Map<string, string>();
    for (const entry of entries.map((text) => text.trim()).filter(Boolean)) {
      const name = (/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#]+\/[^/?#]+)/i.exec(entry)?.[1] ?? entry).replace(/\.git$/i, "");
      if (!/^[\w-]+\/(?!\.+$)[\w.-]+$/.test(name)) ctx.addIssue({ code: "custom", message: `"${entry.slice(0, 100)}" is not a repository. Enter it as owner/name` });
      names.set(name.toLowerCase(), name);
    }
    if (!names.size) ctx.addIssue({ code: "custom", message: "Enter at least one repository" });
    if (names.size > MAX_REPOSITORIES) ctx.addIssue({ code: "custom", message: `At most ${MAX_REPOSITORIES} repositories per connection` });
    return [...names.values()];
  }),
);

/** Blank and the address of the website both mean github.com; an enterprise server has an address of its own. */
const githubApi = (value: unknown) => (typeof value === "string" ? value.trim().replace(/^(https?:\/\/)?(www\.)?github\.com\/?$/i, "") : value) || GITHUB_API;

const common = {
  name: z.string("Required").trim().min(1, "Required").max(200),
  // It is sent as a header, which has no room for anything else. A form leaves the field blank to keep the stored one.
  token: z.preprocess((value) => value ?? "", z.string().trim().max(2000).regex(/^[\x21-\x7e]*$/, "A token has no spaces or special characters")),
  automatic: z.boolean().default(false),
};
const noRepositories = z.unknown().optional().transform((): string[] => []);
const noAddresses = z.unknown().optional().transform(() => false);
const connectionSchema = z.discriminatedUnion(
  "kind",
  [
    z.object({ kind: z.literal("coolify"), ...common, url: address("https://coolify.example.com"), repositories: noRepositories, readAddresses: z.boolean().default(false) }),
    z.object({ kind: z.literal("github"), ...common, url: z.preprocess(githubApi, address(GITHUB_API)), repositories, readAddresses: noAddresses }),
    z.object({ kind: z.literal("grafana"), ...common, url: address("https://grafana.example.com"), repositories: noRepositories, readAddresses: noAddresses }),
  ],
  `Must be one of: ${CONNECTION_KINDS.join(", ")}`,
);

function validate(input: Record<string, unknown>, stored?: Connection) {
  const parsed = connectionSchema.safeParse(stored ? { ...stored, token: "", ...input } : input);
  const issues: Issues = parsed.success ? {} : zodIssues(parsed.error);
  if (stored && input.kind !== undefined && input.kind !== stored.kind) issues.kind = "Cannot be changed. Add a new connection instead";
  if (!stored && !String(input.token ?? "").trim()) issues.token = "Required";
  // Otherwise the stored token could be sent to any address by somebody who does not know it.
  if (stored && parsed.success && !parsed.data.token && parsed.data.url !== stored.url) issues.token = "Enter the token again, because the address has changed";
  if (!parsed.success || Object.keys(issues).length) throw new ApiError(422, "Validation failed", issues);
  return parsed.data;
}

/** A linked item whose record is gone counts as undecided; when the record is restored, it is linked again. */
const recordName = sql<string | null>`coalesce(${applications.name}, ${assets.name})`;
const decision = sql<Decision>`case when ${connectionItems.decision} = 'linked' and ${recordName} is null then 'new' else ${connectionItems.decision} end`;
/** `recordCollectionOf` for the database. */
const isAsset = sql`coalesce(${connectionItems.recordCollection} = 'asset', ${connectionItems.kind} = 'server')`;
const itsApplication = and(eq(applications.id, connectionItems.recordId), not(isAsset));
const itsAsset = and(eq(assets.id, connectionItems.recordId), isAsset);

export type LoadedItem = ConnectionItem & { recordName: string | null };

/** The items of all connections: a link can be justified by several of them. */
export const loadItems = (db: Database): Promise<LoadedItem[]> =>
  db
    .select({ ...getTableColumns(connectionItems), decision, recordName })
    .from(connectionItems)
    .leftJoin(applications, itsApplication)
    .leftJoin(assets, itsAsset)
    .orderBy(asc(connectionItems.name), asc(connectionItems.externalId));

export interface ConnectionView extends Pick<Connection, "id" | "kind" | "name" | "url" | "repositories" | "readAddresses" | "automatic" | "problems" | "lastReadAt" | "lastStartedAt" | "lastAppliedAt" | "createdAt"> {
  hasToken: boolean;
  /** Number of items by decision; those the source no longer lists count as missing only. */
  items: Record<Decision | "missing", number>;
}

export interface ItemView {
  id: string;
  kind: ItemKind;
  externalId: string;
  name: string;
  url: string | null;
  facts: Record<string, string>;
  technologies: FoundTechnology[];
  operatingSystem: FoundTechnology | null;
  unresolved: Unresolved[];
  decision: Decision;
  record: { collection: ReturnType<typeof collectionOf>; id: string; name: string } | null;
  /** The record it probably is, for an undecided item. */
  suggestion: ItemView["record"];
  missingSince: Date | null;
}

/** The answer of /api/connections/{id}/items and /read. */
export interface ConnectionDetails {
  connection: ConnectionView;
  items: ItemView[];
  plan: SyncPlan;
}

export const notFound = () => new ApiError(404, "Connection not found");
export const byId = (id: string) => {
  if (!z.guid().safeParse(id).success) throw notFound();
  return eq(connections.id, id);
};

const view = ({ id, kind, name, url, token, repositories, readAddresses, automatic, problems, lastReadAt, lastStartedAt, lastAppliedAt, createdAt }: Connection, items: ConnectionView["items"]): ConnectionView => ({
  id,
  kind,
  name,
  url,
  hasToken: token !== "",
  repositories,
  readAddresses,
  automatic,
  problems,
  lastReadAt,
  lastStartedAt,
  lastAppliedAt,
  createdAt,
  items,
});

export async function listConnections(db: Database): Promise<ConnectionView[]> {
  const rows = await db.select().from(connections).orderBy(asc(connections.name), asc(connections.createdAt));
  const state = sql<Decision | "missing">`case when ${connectionItems.missingSince} is not null then 'missing' else ${decision} end`;
  const counts = await db
    .select({ connectionId: connectionItems.connectionId, state, number: count() })
    .from(connectionItems)
    .leftJoin(applications, itsApplication)
    .leftJoin(assets, itsAsset)
    .groupBy(connectionItems.connectionId, state);
  return rows.map((row) => {
    const own = counts.filter((c) => c.connectionId === row.id);
    return view(row, { new: 0, linked: 0, ignored: 0, missing: 0, ...Object.fromEntries(own.map((c) => [c.state, c.number])) });
  });
}

export async function getConnection(db: Database, id: string): Promise<ConnectionView> {
  const connection = (await listConnections(db)).find((c) => c.id === id.toLowerCase());
  if (!connection) throw notFound();
  return connection;
}

export async function createConnection(db: Database, input: Record<string, unknown>): Promise<ConnectionView> {
  const problem = encryptionProblem();
  if (problem) throw new ApiError(503, problem);
  const { token, ...data } = validate(input);
  const id = randomUUID();
  await db.insert(connections).values({ ...data, id, token: seal(token, id) });
  return getConnection(db, id);
}

export async function updateConnection(db: Database, id: string, input: Record<string, unknown>): Promise<ConnectionView> {
  await db.transaction(async (tx) => {
    const [stored] = await tx.select().from(connections).where(byId(id)).for("update");
    if (!stored) throw notFound();
    const { token, ...data } = validate(input, stored);
    const sameSource = !token && data.url === stored.url && data.repositories.join() === stored.repositories.join() && data.readAddresses === stored.readAddresses;
    await tx
      .update(connections)
      // What is being read with the old settings right now no longer counts, and does not block the next read. Their problems say nothing about the new ones.
      .set({ ...data, ...(token ? { token: seal(token, stored.id) } : {}), ...(sameSource ? {} : { lastStartedAt: null, problems: [] }) })
      .where(byId(id));
  });
  return getConnection(db, id);
}

/** Removes the connection with everything it has found. The records it created or linked stay. */
export async function deleteConnection(db: Database, id: string) {
  const deleted = await db.delete(connections).where(byId(id)).returning({ id: connections.id });
  if (!deleted.length) throw notFound();
}
