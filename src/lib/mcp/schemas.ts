import { z } from "zod";
import { REFERENCES, RESOURCES, type ResourceKey } from "../api/resources";

/**
 * Tool input schemas for creating and updating records, derived from the
 * validation schemas in `../validation` so that a new column or enum value
 * reaches MCP clients without a second definition. Only the descriptions live
 * here; `tests/mcp.test.ts` fails when a field has none.
 */
type JsonSchema = {
  type?: string;
  anyOf?: JsonSchema[];
  enum?: unknown[];
  default?: unknown;
  description?: string;
  [keyword: string]: unknown;
};

const DATE = "ISO date (YYYY-MM-DD)";

export const FIELD_DESCRIPTIONS: Record<ResourceKey, Record<string, string>> = {
  application: {
    name: "Unique application name",
    description: "What the application does",
    businessDomain: "Business domain, e.g. Finance. Reuse an existing domain where one fits",
    criticality: "Business criticality; Tier 1 is mission critical and weighs most in the risk score",
    owner: "Responsible person or team",
    lifecycleStatus: "Where the application is in its life",
    architectureState: "As-Is = only in the current landscape, To-Be = only in the target landscape, Both = kept",
    goLiveDate: `Go-live. ${DATE}`,
    plannedEolDate: `Planned end of life; must not be before the go-live date. ${DATE}`,
    hostingModel: "Where it runs",
  },
  technology: {
    name: "Product name without the version, e.g. PostgreSQL. Name and version together are unique",
    category: "Technology category",
    version: "Version, e.g. 17",
    vendor: "Vendor or project",
    releaseDate: `Release of this version. ${DATE}`,
    eolDate: `End of standard support; must not be before the release date. ${DATE}`,
    extendedSupportEndDate: `End of paid extended support; must not be before the EOL date. ${DATE}`,
    standardizationStatus: "Approved = preferred, Containment = existing use only, Sunset = migrate away, Prohibited = must not be used",
    notes: "Free text",
    eolProduct: "Product name on endoflife.date, e.g. postgresql; enables the lookup of lifecycle dates",
    eolCycle: "Release cycle on endoflife.date, e.g. 17",
  },
  asset: {
    name: "Unique asset name",
    assetType: "Kind of asset",
    environment: "Environment it serves",
    location: "Data centre, region or site",
    operatingSystem: "Operating system or platform from the technology catalog; the asset inherits its EOL risk",
    owner: "Responsible person or team",
    eolDate: `End of hardware or contract support. ${DATE}`,
    description: "Free text",
  },
  interface: {
    name: "Interface name, e.g. Order events",
    sourceApplication: "Application that calls the other one (Synchronous API) or sends the data (all other patterns)",
    targetApplication: "Application that is called or receives the data; must differ from the source",
    dataFlow: "What is transferred, as free text. Link data objects to it for the logical view",
    protocol: "Protocol, e.g. REST/HTTPS, Kafka, SFTP",
    integrationPattern: "Integration pattern",
    viaApplication: "Application that only passes the data on, e.g. a message broker or an API gateway. Source and target stay the two real ends",
    direction: "Bidirectional = both sides depend on each other. Which way the data goes is recorded per data object",
    architectureState: "As-Is = current landscape only, To-Be = target landscape only, Both = kept",
    description: "Free text",
  },
  applicationTechnology: {
    application: "Application that uses the technology",
    technology: "Technology it uses",
    usage: "What it is used for, e.g. Primary database",
  },
  applicationAsset: {
    application: "Application that runs on the asset",
    asset: "Asset it runs on",
    role: "Role of the asset, e.g. Application server. Write Database or Storage when it only keeps data: such a place answers no calls. For an asset of the type Storage or Network Device that is clear",
    environment: "Environment of the application there; leave out when it is that of the asset. One link for each environment. An update without it leaves the link where it is",
    address: "Address under which others reach it there, e.g. https://shop.example.com or db.internal:5432. Without user name, password or parameters",
    entryApplication: "Application in front of it, e.g. a CDN or an API gateway",
    architectureState: "As-Is = runs there today only, To-Be = will run there, Both = stays",
  },
  initiative: {
    name: "Unique initiative name",
    description: "Goal and scope",
    strategy:
      "Migration strategy: Rehost = lift and shift, Replatform = new platform with few changes, Refactor = re-architect, Replace = different product, Retire = decommission, Retain = keep for now",
    status: "Progress of the initiative",
    owner: "Responsible person or team",
    startDate: `Start. ${DATE}`,
    targetDate: `Target completion; must not be before the start. ${DATE}`,
    budget: "Budget in whole currency units",
    effortPersonDays: "Estimated effort in person days",
    riskLevel: "Delivery risk",
    riskNotes: "Known risks and mitigations",
  },
  initiativeItem: {
    initiative: "Initiative this mapping belongs to",
    kind: "Whether the mapping is between applications or between technologies",
    sourceApplication: "As-Is application (kind Application). Leave out for a new build",
    targetApplication: "To-Be application (kind Application). Leave out for a retirement",
    sourceTechnology: "As-Is technology (kind Technology)",
    targetTechnology: "To-Be technology (kind Technology)",
    notes: "Free text",
  },
  initiativePhase: {
    initiative: "Initiative this phase belongs to",
    name: "Phase or milestone name",
    startDate: `Start. ${DATE}`,
    endDate: `End; must not be before the start. ${DATE}`,
    status: "Progress of the phase",
    sortOrder: "Position in the plan, ascending",
  },
  capability: {
    name: "Unique capability name, e.g. Order Management",
    description: "What the business does with it",
    parent: "Parent capability; leave out for the top level",
    sortOrder: "Position among its siblings, ascending",
  },
  applicationCapability: {
    application: "Application that supports the capability",
    capability: "Capability it supports",
    supportLevel: "Whether the application covers the capability fully or only in part",
    notes: "Free text",
  },
  applicationCost: {
    application: "Application the cost belongs to",
    category: "Kind of cost",
    annualAmount: "Cost per year in whole currency units",
    validFrom: `First day the cost applies; leave out when it always has. ${DATE}`,
    validTo: `Last day the cost applies; must not be before validFrom. ${DATE}`,
    notes: "Free text, e.g. contract number",
  },
  dataObject: {
    name: "Unique name of the business information, e.g. Customer. Not a table or a file",
    description: "What it contains",
    classification: "How confidential it is",
    personalData: "Whether it contains data about people",
    leadingApplication: "Application that holds the leading copy",
    owner: "Responsible person or team",
  },
  interfaceDataObject: {
    interface: "Interface that carries it",
    dataObject: "Data object it carries",
    direction: "Which way the data goes. For a Synchronous API the source calls the target, but often gets the data from it",
    notes: "Purpose or scope",
  },
  flow: {
    name: "Unique name people use for it, e.g. Customer books an appointment",
    description: "What it is for and how it ends",
    trigger: "What starts it, e.g. A customer pays, or Every night at 2",
    owner: "Responsible person or team",
  },
  flowStep: {
    flow: "Flow the step belongs to",
    name: "What happens, e.g. Send the confirmation",
    position: "Order of the step, ascending. Steps with the same position happen at the same time. A new step without one comes after all others",
    interface: "Interface the step goes over. Either this or application",
    application: "Application the step happens in when nothing goes over an interface. Either this or interface",
    dataObject: "What travels or is worked on in this step",
    direction: "Which way the data goes over the interface in this step. For a Synchronous API the source calls the target, but often gets the data from it",
    notes: "Conditions or exceptions",
  },
};

const REFERENCE_HINT: Partial<Record<ResourceKey, string>> = {
  application: "name or id",
  technology: 'name with version (e.g. "PostgreSQL 17") or id',
  asset: "name or id",
  initiative: "name or id",
  capability: "name or id",
  interface: "name or id",
  dataObject: "name or id",
  flow: "name or id",
};

const isNullable = (schema: JsonSchema) => !!schema.anyOf?.some((option) => option.type === "null");

/** JSON Schema properties of a collection, with id references replaced by "name or id" fields. */
function recordProperties(key: ResourceKey) {
  const { schema } = RESOURCES[key];
  const { properties: source, required: filled } = z.toJSONSchema(schema, { io: "output" }) as { properties: Record<string, JsonSchema>; required: string[] };
  const references = REFERENCES[key] ?? [];
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const [field, original] of Object.entries(source)) {
    const reference = references.find((r) => r.field === field);
    const name = reference?.label ?? field;
    let property: JsonSchema = { ...original };
    let description = FIELD_DESCRIPTIONS[key][name];
    if (reference) {
      const text: JsonSchema = { type: "string", minLength: 1 };
      property = isNullable(original) ? { anyOf: [text, { type: "null" }] } : text;
      description += ` (${REFERENCE_HINT[reference.target]})`;
    }
    properties[name] = { ...property, description };
    if (!isNullable(original) && original.default === undefined && filled.includes(field)) required.push(name);
  }
  return { properties, required };
}

/**
 * Built field by field: a converted `anyOf [type, null]` would answer every
 * mistake with a bare "Invalid input", while `.nullable()` keeps the reason.
 */
function toZod(properties: Record<string, JsonSchema>, required: string[]): z.ZodType<Record<string, unknown>> {
  const shape = Object.entries(properties).map(([name, { description, ...property }]) => {
    const nullable = isNullable(property);
    let field = z.fromJSONSchema((nullable ? property.anyOf!.find((option) => option.type !== "null") : property) as never) as z.ZodType;
    if (nullable) field = field.nullable();
    field = field.describe(description ?? "");
    return [name, required.includes(name) || property.default !== undefined ? field : field.optional()];
  });
  return z.strictObject(Object.fromEntries(shape));
}

export function createSchema(key: ResourceKey) {
  const { properties, required } = recordProperties(key);
  return toZod(properties, required);
}

/** All fields optional and without defaults, so a field that is not sent is never overwritten. */
export function updateSchema(key: ResourceKey, recordDescription: string) {
  const { properties } = recordProperties(key);
  for (const [name, property] of Object.entries(properties)) {
    // An empty text default (the technology version) means the field can be cleared like any optional one.
    if (property.default === "") properties[name] = { anyOf: [{ type: property.type, maxLength: property.maxLength }, { type: "null" }], description: property.description };
    else delete property.default;
  }
  return toZod({ record: { type: "string", minLength: 1, description: recordDescription }, ...properties }, ["record"]);
}
