import { ProtocolError, ProtocolErrorCode, ResourceNotFoundError, ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";
import { ApiError, toApiError, type Row } from "../api/records";
import { REFERENCES, IMPORT_ORDER, RESOURCES, type ResourceKey } from "../api/resources";
import type { LoadedModel } from "../data/portfolio";
import type { Application, Asset, Initiative, Technology } from "../db/schema";
import type { DataChange, RecordChange } from "../events";
import { exportRows, resourceBySlug, toCsv } from "../import-export";
import type { Deployment } from "../runtime";
import { loadContextDeployments, loadContextModel, type McpContext } from "./context";
import { dataModelGuide } from "./guide";
import { findRecord, labelOf, nounOf, rowsOf } from "./lookup";
import { applicationDetail, assetDetail, initiativeDetail, portfolioSummary, technologyDetail } from "./views";

export const DASHBOARD_URI = "horizon://dashboard";

/** Collections whose records are addressable resources. */
const DETAILS: Partial<Record<ResourceKey, (model: LoadedModel, row: Row, deployments: Deployment[]) => Record<string, unknown>>> = {
  application: (m, row, deployments) => applicationDetail(m, row as unknown as Application, deployments),
  technology: (m, row) => technologyDetail(m, row as unknown as Technology),
  asset: (m, row, deployments) => assetDetail(m, row as unknown as Asset, deployments),
  initiative: (m, row) => initiativeDetail(m, row as unknown as Initiative),
};
export const RECORD_RESOURCES = Object.keys(DETAILS) as ResourceKey[];

/** `record` is an id or a name; both address the same resource. */
export const recordUri = (key: ResourceKey, record: string) => `horizon://${RESOURCES[key].slug}/${encodeURIComponent(record)}`;
const exportUri = (key: ResourceKey) => `horizon://export/${RESOURCES[key].slug}`;

/** Names containing the typed text, those starting with it first. */
export function completeName(model: LoadedModel, key: ResourceKey, typed: string): string[] {
  const text = typed.trim().toLowerCase();
  const names = rowsOf(model, key).map((row) => labelOf(key, row));
  const starts = names.filter((name) => name.toLowerCase().startsWith(text));
  return [...starts, ...names.filter((name) => !name.toLowerCase().startsWith(text) && name.toLowerCase().includes(text))];
}

const json = (uri: URL, data: unknown) => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(data, null, 2) }] });

/** Resource callbacks have no `isError` channel: map failures to protocol errors without leaking internals. */
async function read<T>(uri: URL, load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    const { status, message } = error instanceof ApiError ? error : toApiError(error);
    if (status === 404) throw new ResourceNotFoundError(uri.href);
    throw new ProtocolError(status >= 500 ? ProtocolErrorCode.InternalError : ProtocolErrorCode.InvalidParams, message);
  }
}

function decode(variable: string | string[]) {
  const text = String(variable);
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function registerResources(server: McpServer, ctx: McpContext) {
  const model = () => loadContextModel(ctx);

  server.registerResource(
    "data-model",
    "horizon://data-model",
    { title: "Data model", description: "Collections, fields, allowed values and how risk, EOL status and delta are calculated", mimeType: "text/markdown" },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: dataModelGuide() }] }),
  );

  server.registerResource(
    "dashboard",
    DASHBOARD_URI,
    { title: "Executive dashboard", description: "KPIs, distributions, the ten highest risks and the next ten end-of-life dates", mimeType: "application/json" },
    (uri) => read(uri, async () => json(uri, portfolioSummary(await model()))),
  );

  for (const key of RECORD_RESOURCES) {
    const { slug, label } = RESOURCES[key];
    server.registerResource(
      nounOf(key),
      new ResourceTemplate(`horizon://${slug}/{record}`, {
        // Applications and initiatives are what people attach to a chat. The catalogs stay
        // reachable through the template (with completion) without flooding resources/list.
        list:
          key === "application" || key === "initiative"
            ? async () => ({
                resources: rowsOf(await model(), key).map((row) => ({
                  uri: recordUri(key, String(row.id)),
                  name: labelOf(key, row),
                  mimeType: "application/json",
                  ...(row.description ? { description: String(row.description) } : {}),
                })),
              })
            : undefined,
        complete: { record: async (value) => completeName(await model(), key, decode(value)) },
      }),
      { title: label, description: `One record from ${label} with everything linked to it, by name or id`, mimeType: "application/json" },
      (uri, { record }) =>
        read(uri, async () => {
          const m = await model();
          return json(uri, DETAILS[key]!(m, findRecord(m, key, decode(record)), await loadContextDeployments(ctx, m)));
        }),
    );
  }

  const slugs = IMPORT_ORDER.map((key) => RESOURCES[key].slug);
  server.registerResource(
    "export",
    new ResourceTemplate("horizon://export/{collection}", {
      list: undefined,
      complete: { collection: (value) => slugs.filter((slug) => slug.startsWith(value)) },
    }),
    { title: "CSV export", description: `A whole collection as CSV with readable reference columns. Collections: ${slugs.join(", ")}`, mimeType: "text/csv" },
    (uri, { collection }) =>
      read(uri, async () => {
        const resource = resourceBySlug(decode(collection));
        if (!resource) throw new ApiError(404, "Unknown collection");
        const { columns, rows } = await exportRows(await ctx.getDb(), resource.key);
        return { contents: [{ uri: uri.href, mimeType: "text/csv", text: toCsv(columns, rows) }] };
      }),
  );
}

/**
 * Resources to report as updated after a change: the record itself (by id and by
 * name), the records it links to before and after, the applications that show it,
 * the exports of its collection and the dashboard.
 * Effects further away, such as a new EOL date changing the risk of every
 * application, reach clients through the dashboard only.
 */
function affectedUris(changes: RecordChange[]): Set<string> {
  const uris = new Set([DASHBOARD_URI]);
  for (const { key, id, before, after, applicationIds = [] } of changes) {
    uris.add(exportUri(key));
    for (const applicationId of applicationIds) uris.add(recordUri("application", applicationId));
    if (RECORD_RESOURCES.includes(key)) {
      uris.add(recordUri(key, id));
      for (const row of [before, after]) if (row) uris.add(recordUri(key, labelOf(key, row)));
    }
    for (const { field, target } of REFERENCES[key] ?? []) {
      for (const row of [before, after]) if (row?.[field]) uris.add(recordUri(target, String(row[field])));
    }
  }
  return uris;
}

/** Whether resources/list itself changed: an application or initiative was added, removed, renamed or redescribed. */
const listAffected = (changes: RecordChange[]) =>
  changes.some(
    ({ key, before, after }) =>
      (key === "application" || key === "initiative") && (!before || !after || before.name !== after.name || before.description !== after.description),
  );

/** Translates a data change into MCP notifications, whatever the transport. */
export function notifyClients(change: DataChange, client: { listChanged: () => void; updated: (uri: string) => void }) {
  if (!change || listAffected(change)) client.listChanged();
  for (const uri of change ? affectedUris(change) : [DASHBOARD_URI, ...IMPORT_ORDER.map(exportUri)]) client.updated(uri);
}
