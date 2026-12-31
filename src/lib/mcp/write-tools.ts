import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ApiError, createRecord, deleteRecord, updateRecord, type Row } from "../api/records";
import { IMPORT_ORDER, RESOURCES, type ResourceKey } from "../api/resources";
import type { LoadedModel } from "../data/portfolio";
import { importData, readCollections, resourceBySlug } from "../import-export";
import { guarded, loadContextModel, result, toolFieldNames, type McpContext } from "./context";
import { dependentsOf, findRecord, labelOf, nounOf, resolveReferences } from "./lookup";
import { createSchema, updateSchema } from "./schemas";
import { recordView } from "./views";

const snake = (key: string) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const SLUGS = IMPORT_ORDER.map((key) => RESOURCES[key].slug) as [string, ...string[]];

/** What each create tool is for; the update tools derive their text from the noun. */
const CREATE: Record<ResourceKey, string> = {
  application: "Adds an application to the portfolio.",
  technology: "Adds a technology version to the catalog.",
  asset: "Adds an IT asset such as a server, cluster or cloud account.",
  interface: "Adds an interface (data flow) between two applications.",
  applicationTechnology: "Records that an application uses a technology.",
  applicationAsset: "Records that an application runs on an IT asset.",
  initiative: "Adds a transformation initiative. Add its As-Is to To-Be mappings and phases with the initiative item and phase tools.",
  initiativeItem: "Maps an As-Is application or technology to its To-Be counterpart within an initiative.",
  initiativePhase: "Adds a phase or milestone to an initiative.",
  capability: "Adds a business capability to the capability map.",
  applicationCapability: "Records that an application supports a business capability.",
  applicationCost: "Adds a yearly run cost line to an application.",
  dataObject: "Adds a data object: business information such as Customer or Invoice, with its confidentiality.",
  interfaceDataObject: "Records that an interface carries a data object, and which way it goes.",
  flow: "Adds a flow: something that runs from beginning to end over several interfaces, e.g. Customer books an appointment. Add its steps with create_flow_step.",
  flowStep: "Adds a step to a flow: over an interface, or inside one application. Without a position it comes after all others; steps with the same position happen at the same time. A call and its answer are two steps over the same interface.",
};

/** How a record of the collection is addressed in update calls. */
const RECORD: Record<ResourceKey, string> = {
  application: "Name or id of the application to update",
  technology: 'Name with version (e.g. "PostgreSQL 17") or id of the technology to update',
  asset: "Name or id of the asset to update",
  interface: "Name or id of the interface to update; use the id when several share a name",
  applicationTechnology: "Id of the link, returned as linkId by get_application and get_technology",
  applicationAsset: "Id of the link, returned as linkId by get_application and get_asset",
  initiative: "Name or id of the initiative to update",
  initiativeItem: "Id of the item, returned by get_initiative",
  initiativePhase: "Id of the phase, returned by get_initiative; its name works when it is unique",
  capability: "Name or id of the capability to update",
  applicationCapability: "Id of the link, returned by get_application",
  applicationCost: "Id of the cost line, returned by get_application",
  dataObject: "Name or id of the data object to update",
  interfaceDataObject: "Id of the link, returned by get_interface",
  flow: "Name or id of the flow to update",
  flowStep: "Id of the step, returned by get_flow; its name works when it is unique",
};

// Built once: the schemas are the same for every request.
const SCHEMAS = Object.fromEntries(IMPORT_ORDER.map((key) => [key, { create: createSchema(key), update: updateSchema(key, RECORD[key]) }])) as Record<
  ResourceKey,
  { create: ReturnType<typeof createSchema>; update: ReturnType<typeof updateSchema> }
>;

export function registerWriteTools(server: McpServer, ctx: McpContext) {
  const model = () => loadContextModel(ctx);
  const view = async (key: ResourceKey, row: Row) => recordView(await model(), key, row);

  for (const key of IMPORT_ORDER) {
    const noun = nounOf(key);
    server.registerTool(
      `create_${snake(key)}`,
      {
        title: `Create ${noun}`,
        description: CREATE[key],
        inputSchema: SCHEMAS[key].create,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      guarded(async (args: Row) => {
        const row = await createRecord(await ctx.getDb(), key, resolveReferences(await model(), key, args), ctx.principal);
        return result({ created: await view(key, row) });
      }),
    );
    server.registerTool(
      `update_${snake(key)}`,
      {
        title: `Update ${noun}`,
        description: `Changes ${/^[aeiou]/.test(noun) ? "an" : "a"} ${noun}. Fields you leave out keep their value; send null to clear an optional field.`,
        inputSchema: SCHEMAS[key].update,
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      },
      guarded(async ({ record, ...fields }: Row) => {
        if (!Object.keys(fields).length) throw new ApiError(400, "Nothing to update: send at least one field to change");
        const m = await model();
        const { id } = findRecord(m, key, String(record), { forWrite: true });
        const row = await updateRecord(await ctx.getDb(), key, String(id), resolveReferences(m, key, fields), ctx.principal);
        return result({ updated: await view(key, row) });
      }),
    );
  }

  server.registerTool(
    "delete_record",
    {
      title: "Delete record",
      description:
        "Deletes one record permanently. Links, interfaces, steps of flows, initiative items and phases that belong to it are deleted with it, and so is what belongs to those, such as the links between an interface and its data objects. Without confirm=true nothing is deleted and the call only reports what would be; show that to the user before confirming. To retire a system, prefer updating its lifecycleStatus.",
      inputSchema: z.strictObject({
        collection: z.enum(SLUGS).describe("Collection the record belongs to"),
        record: z.string().min(1).describe("Name or id; links and initiative items need the id"),
        confirm: z.boolean().default(false).describe("true = delete, false = preview"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guarded(async ({ collection, record, confirm }) => {
      const key = resourceBySlug(collection)!.key;
      const m = await model();
      const row = findRecord(m, key, record, { forWrite: true });
      const { deleted, unlinked } = await dependentsOf(m, key, String(row.id));
      const describe = (groups: Partial<Record<ResourceKey, Row[]>>) =>
        Object.fromEntries(
          Object.entries(groups).map(([child, rows]) => [
            RESOURCES[child as ResourceKey].slug,
            { count: rows.length, records: rows.slice(0, 20).map((r) => describeRecord(m, child as ResourceKey, r)) },
          ]),
        );
      if (confirm) await deleteRecord(await ctx.getDb(), key, String(row.id), ctx.principal);
      return result({
        deleted: confirm,
        record: { id: row.id, name: describeRecord(m, key, row) },
        alsoDeleted: describe(deleted),
        unlinked: describe(unlinked),
        ...(confirm ? {} : { next: "Nothing was deleted. Call again with confirm=true to delete the record and everything in alsoDeleted." }),
      });
    }),
  );

  server.registerTool(
    "import_records",
    {
      title: "Import records",
      description:
        "Creates and updates many records in one all-or-nothing step. Rows match existing records by id, then by name (technologies: name and version; interfaces: name, source and target; links and initiative items: the records they connect, for an IT asset also the environment, where none means that of the asset; run costs: application, category and validFrom; steps of flows: flow, name, and interface or application), so repeating an import changes nothing. Number the steps of flows here: only create_flow_step puts one without a position at the end. Use the field names of the create tools; references accept names. Runs as a dry run unless dryRun=false, so validate first. Never deletes anything.",
      inputSchema: z.strictObject({
        data: z
          .strictObject(Object.fromEntries(SLUGS.map((slug) => [slug, z.array(z.record(z.string(), z.unknown())).optional()])))
          .describe("Rows per collection. Rows can refer to records created in the same call"),
        dryRun: z.boolean().default(true).describe("true = validate only, false = write"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guarded(async ({ data, dryRun }) => {
      const filled = Object.fromEntries(Object.entries(data).filter(([, rows]) => rows?.length));
      if (!Object.keys(filled).length) throw new ApiError(400, `Nothing to import: data needs at least one row in one of ${SLUGS.join(", ")}`);
      const file = readCollections(filled);
      // The importer skips unknown fields (spreadsheets often have extras); a model should hear about a misspelt one.
      if (file.warnings.length) throw new ApiError(422, `Unknown fields, nothing was imported. ${file.warnings.map((w) => `${w.resource} row ${w.row}: ${w.message}`).join("; ")}`);
      const report = await importData(await ctx.getDb(), file, { mode: "merge", dryRun }, ctx.principal);
      const errors = report.errors.map((e) => ({ ...e, issues: toolFieldNames(e.issues) }));
      return result({ ...report, errors }, errors.length > 0);
    }),
  );
}

/** The name, or both ends of a link or initiative item, which have no name of their own. A step says little without its flow. */
function describeRecord(m: LoadedModel, key: ResourceKey, row: Row) {
  if (row.name && key !== "flowStep") return labelOf(key, row);
  const v = recordView(m, key, row);
  if (key === "flowStep") return `${v.flow}: ${row.name}`;
  const from = v.application ?? v.interface ?? v.sourceApplication ?? v.sourceTechnology;
  const to = v.technology ?? v.asset ?? v.capability ?? v.category ?? v.dataObject ?? v.targetApplication ?? v.targetTechnology;
  // An application can run on the same asset in several environments.
  return `${v.initiative ? `${v.initiative}: ` : ""}${from ?? "none"} → ${to ?? "none"}${v.environment ? ` (${v.environment})` : ""}`;
}
