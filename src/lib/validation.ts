import { z } from "zod";
import { isISODate, normalizeDate } from "./dates";
import {
  ARCHITECTURE_STATES,
  ASSET_TYPES,
  COST_CATEGORIES,
  CRITICALITIES,
  DATA_CLASSIFICATIONS,
  DATA_DIRECTIONS,
  ENVIRONMENTS,
  HOSTING_MODELS,
  INITIATIVE_STATUSES,
  INTEGRATION_PATTERNS,
  INTERFACE_DIRECTIONS,
  ITEM_KINDS,
  LIFECYCLE_STATUSES,
  MIGRATION_STRATEGIES,
  PHASE_STATUSES,
  RISK_LEVELS,
  STANDARDIZATION_STATUSES,
  SUPPORT_LEVELS,
  TECH_CATEGORIES,
} from "./domain";

// ---------------------------------------------------------------------------
// Field helpers – lenient on input (CSV / forms), strict on output.
// ---------------------------------------------------------------------------
const blankToNull = (v: unknown) => (v === undefined || v === null || (typeof v === "string" && v.trim() === "") ? null : v);
const squash = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");

const requiredText = (max = 200) => z.string({ error: "Required" }).trim().min(1, "Required").max(max);
const optionalText = (max = 4000) => z.preprocess(blankToNull, z.string().trim().max(max).nullable());
const optionalDate = z.preprocess(
  (v) => normalizeDate(v),
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Use the format YYYY-MM-DD", abort: true })
    .refine(isISODate, "This date does not exist")
    .nullable(),
);
/** Largest value of a PostgreSQL integer column. */
export const MAX_INT = 2_147_483_647;
const optionalInt = z.preprocess(
  (v) => {
    const b = blankToNull(v);
    if (b === null) return null;
    if (typeof b === "string") return Number(b.replace(/[\s,_']/g, ""));
    return b;
  },
  z.number({ error: "Must be a number" }).int("Must be a whole number").min(0, "Must be ≥ 0").max(MAX_INT, `Must be ≤ ${MAX_INT}`).nullable(),
);
/** In small letters, as PostgreSQL returns them, so that ids can be compared as text. */
const id = z.guid("Must be a valid id").toLowerCase();
const optionalId = z.preprocess(blankToNull, id.nullable());
const wholeNumber = z.number().int().min(-MAX_INT).max(MAX_INT);
const sortOrder = z.preprocess((v) => (blankToNull(v) === null ? 0 : Number(v)), wholeNumber).default(0);

/**
 * Enum that accepts case / punctuation variations, e.g. "tier1", "on premises", "AS-IS".
 * Blank values (empty CSV cells) count as "not supplied" so the default applies.
 */
export function looseEnum<const T extends readonly [string, ...string[]]>(values: T, fallback?: T[number]) {
  const lookup = new Map(values.map((v) => [squash(v), v]));
  const inner = z.preprocess(
    (v) => (typeof v === "string" ? (lookup.get(squash(v)) ?? v.trim()) : v),
    z.enum(values, { error: () => `Must be one of: ${values.join(", ")}` }),
  );
  return z.preprocess((v) => (v === null || (typeof v === "string" && v.trim() === "") ? undefined : v), fallback ? inner.default(fallback as never) : inner);
}

/** For spreadsheets as well, which write "yes" or "TRUE". */
const flag = z.preprocess((v) => {
  if (v === null || v === undefined || (typeof v === "string" && v.trim() === "")) return undefined;
  const word = typeof v === "string" ? v.trim().toLowerCase() : v;
  return word === "true" || word === "yes" ? true : word === "false" || word === "no" ? false : v;
}, z.boolean("Must be true or false").default(false));

/** "https://shop.example.com", "db.internal:5432" or "10.0.0.5". Everybody can read it, so it must not carry access data. */
const optionalAddress = optionalText(300).superRefine((text, ctx) => {
  if (!text) return;
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `tcp://${text}`;
  if (/\s/.test(text) || !URL.canParse(url) || !new URL(url).hostname) ctx.addIssue({ code: "custom", message: "Enter an address, e.g. https://shop.example.com or db.internal:5432" });
  // Connection strings carry access data in many places: "user:password@", "?password=" or ";password=".
  else if (/[@?;#]/.test(text)) ctx.addIssue({ code: "custom", message: "The address must not contain a user name or password, or parameters after ?, ; or #" });
});

// ---------------------------------------------------------------------------
// Entity schemas (base objects; use `.partial()` for updates)
// ---------------------------------------------------------------------------
export const applicationSchema = z.object({
  name: requiredText(),
  description: optionalText(),
  businessDomain: requiredText(120),
  criticality: looseEnum(CRITICALITIES, "Tier 2"),
  owner: optionalText(200),
  lifecycleStatus: looseEnum(LIFECYCLE_STATUSES, "Active"),
  architectureState: looseEnum(ARCHITECTURE_STATES, "Both"),
  goLiveDate: optionalDate,
  plannedEolDate: optionalDate,
  hostingModel: looseEnum(HOSTING_MODELS, "On-Premises"),
});

export const technologySchema = z.object({
  name: requiredText(),
  category: looseEnum(TECH_CATEGORIES),
  version: z.preprocess((v) => (v === null || v === undefined ? "" : String(v).trim()), z.string().max(60)).default(""),
  vendor: optionalText(200),
  releaseDate: optionalDate,
  eolDate: optionalDate,
  extendedSupportEndDate: optionalDate,
  standardizationStatus: looseEnum(STANDARDIZATION_STATUSES, "Approved"),
  notes: optionalText(),
  eolProduct: optionalText(100),
  eolCycle: optionalText(60),
});

export const assetSchema = z.object({
  name: requiredText(),
  assetType: looseEnum(ASSET_TYPES),
  environment: looseEnum(ENVIRONMENTS, "Prod"),
  location: optionalText(200),
  operatingSystemId: optionalId,
  owner: optionalText(200),
  eolDate: optionalDate,
  description: optionalText(),
});

export const interfaceSchema = z.object({
  name: requiredText(),
  sourceApplicationId: id,
  targetApplicationId: id,
  dataFlow: optionalText(500),
  protocol: optionalText(120),
  integrationPattern: looseEnum(INTEGRATION_PATTERNS, "Synchronous API"),
  viaApplicationId: optionalId,
  direction: looseEnum(INTERFACE_DIRECTIONS, "Unidirectional"),
  architectureState: looseEnum(ARCHITECTURE_STATES, "Both"),
  description: optionalText(),
});

export const applicationTechnologySchema = z.object({
  applicationId: id,
  technologyId: id,
  usage: optionalText(200),
});

export const applicationAssetSchema = z.object({
  applicationId: id,
  assetId: id,
  role: optionalText(200),
  environment: z.preprocess((v) => (v === undefined || (typeof v === "string" && v.trim() === "") ? null : v), z.union([z.null(), looseEnum(ENVIRONMENTS)], { error: () => `Must be one of: ${ENVIRONMENTS.join(", ")}` })),
  address: optionalAddress,
  entryApplicationId: optionalId,
  architectureState: looseEnum(ARCHITECTURE_STATES, "Both"),
});

export const dataObjectSchema = z.object({
  name: requiredText(),
  description: optionalText(),
  classification: looseEnum(DATA_CLASSIFICATIONS, "Internal"),
  personalData: flag,
  leadingApplicationId: optionalId,
  owner: optionalText(200),
});

export const interfaceDataObjectSchema = z.object({
  interfaceId: id,
  dataObjectId: id,
  direction: looseEnum(DATA_DIRECTIONS, "Source to target"),
  notes: optionalText(500),
});

export const flowSchema = z.object({
  name: requiredText(),
  description: optionalText(),
  trigger: optionalText(300),
  owner: optionalText(200),
});

export const flowStepSchema = z.object({
  flowId: id,
  name: requiredText(),
  /** Left out, a new step goes to the end of its flow. Only `createIn` knows where that is. */
  position: z.preprocess((v) => (blankToNull(v) === null ? undefined : Number(v)), wholeNumber.optional()),
  interfaceId: optionalId,
  applicationId: optionalId,
  dataObjectId: optionalId,
  direction: looseEnum(DATA_DIRECTIONS, "Source to target"),
  notes: optionalText(500),
});

export const initiativeSchema = z.object({
  name: requiredText(),
  description: optionalText(),
  strategy: looseEnum(MIGRATION_STRATEGIES),
  status: looseEnum(INITIATIVE_STATUSES, "Backlog"),
  owner: optionalText(200),
  startDate: optionalDate,
  targetDate: optionalDate,
  budget: optionalInt,
  effortPersonDays: optionalInt,
  riskLevel: looseEnum(RISK_LEVELS, "Medium"),
  riskNotes: optionalText(),
});

export const initiativeItemSchema = z.object({
  initiativeId: id,
  kind: looseEnum(ITEM_KINDS),
  sourceApplicationId: optionalId,
  targetApplicationId: optionalId,
  sourceTechnologyId: optionalId,
  targetTechnologyId: optionalId,
  notes: optionalText(500),
});

export const initiativePhaseSchema = z.object({
  initiativeId: id,
  name: requiredText(),
  startDate: optionalDate,
  endDate: optionalDate,
  status: looseEnum(PHASE_STATUSES, "Planned"),
  sortOrder,
});


export const capabilitySchema = z.object({
  name: requiredText(),
  description: optionalText(),
  parentId: optionalId,
  sortOrder,
});

export const applicationCapabilitySchema = z.object({
  applicationId: id,
  capabilityId: id,
  supportLevel: looseEnum(SUPPORT_LEVELS, "Full"),
  notes: optionalText(500),
});

export const applicationCostSchema = z.object({
  applicationId: id,
  category: looseEnum(COST_CATEGORIES),
  annualAmount: z.preprocess(
    (v) => (typeof v === "string" && v.trim() !== "" ? Number(v.replace(/[\s,_']/g, "")) : v),
    z.number({ error: "Must be a number" }).int("Must be a whole number").min(0, "Must be ≥ 0").max(MAX_INT, `Must be ≤ ${MAX_INT}`),
  ),
  validFrom: optionalDate,
  validTo: optionalDate,
  notes: optionalText(500),
});

// ---------------------------------------------------------------------------
// Cross-field rules, evaluated on the merged record (create or update).
// ---------------------------------------------------------------------------
export type Issues = Record<string, string>;
type Rec = Record<string, unknown>;

const dateOrder = (rec: Rec, from: string, to: string, message: string): Issues =>
  rec[from] && rec[to] && String(rec[to]) < String(rec[from]) ? { [to]: message } : {};

export const crossRules: Record<string, (rec: Rec) => Issues> = {
  application: (r) => dateOrder(r, "goLiveDate", "plannedEolDate", "Planned EOL must be after the go-live date"),
  technology: (r) => ({
    ...dateOrder(r, "releaseDate", "eolDate", "EOL must be after the release date"),
    ...dateOrder(r, "eolDate", "extendedSupportEndDate", "Extended support must end after the official EOL"),
  }),
  asset: () => ({}),
  interface: (r) => {
    const issues: Issues = {};
    if (r.sourceApplicationId && r.sourceApplicationId === r.targetApplicationId) issues.targetApplicationId = "Source and target must be different applications";
    if (r.viaApplicationId && (r.viaApplicationId === r.sourceApplicationId || r.viaApplicationId === r.targetApplicationId)) issues.viaApplicationId = "Must be neither the source nor the target";
    return issues;
  },
  applicationTechnology: () => ({}),
  applicationAsset: (r): Issues => (r.entryApplicationId && r.entryApplicationId === r.applicationId ? { entryApplicationId: "An application cannot stand in front of itself" } : {}),
  dataObject: () => ({}),
  interfaceDataObject: () => ({}),
  flow: () => ({}),
  flowStep: (r): Issues =>
    r.interfaceId && r.applicationId
      ? { applicationId: "A step goes over an interface or happens in one application, not both" }
      : r.interfaceId || r.applicationId
        ? {}
        : { interfaceId: "Choose the interface the step goes over, or the application it happens in" },
  initiative: (r) => dateOrder(r, "startDate", "targetDate", "Target completion must be after the start date"),
  initiativeItem: (r) => {
    const issues: Issues = {};
    if (r.kind === "Application") {
      if (!r.sourceApplicationId && !r.targetApplicationId)
        issues.sourceApplicationId = "Select a source and/or a target application";
      if (r.sourceTechnologyId || r.targetTechnologyId)
        issues.kind = "Application items cannot reference technologies";
    } else if (r.kind === "Technology") {
      if (!r.sourceTechnologyId && !r.targetTechnologyId)
        issues.sourceTechnologyId = "Select a source and/or a target technology";
      if (r.sourceApplicationId || r.targetApplicationId)
        issues.kind = "Technology items cannot reference applications";
    }
    return issues;
  },
  initiativePhase: (r) => dateOrder(r, "startDate", "endDate", "End date must be after the start date"),
  capability: (r): Issues => (r.id && r.parentId === r.id ? { parentId: "A capability cannot be its own parent" } : {}),
  applicationCapability: () => ({}),
  applicationCost: (r) => dateOrder(r, "validFrom", "validTo", "The end must be after the start"),
};

/**
 * Validates a partial update. Zod 4 applies `.default()` (and our preprocessors)
 * even for absent keys inside `.partial()`, so the result is reduced to the keys
 * that were actually supplied – absent fields are never overwritten.
 */
export function parsePartial(schema: z.ZodObject, input: Record<string, unknown>) {
  const result = schema.partial().safeParse(input);
  if (!result.success) return result;
  const isBlank = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");
  const data = Object.fromEntries(
    Object.entries(result.data as Record<string, unknown>).filter(
      // keep supplied keys; a blank value that resolved to a default (e.g. an empty enum cell) or to nothing at all is treated
      // as "not supplied", while one that stays blank clears the field
      ([key, value]) => key in input && value !== undefined && !(isBlank(input[key]) && !isBlank(value)),
    ),
  );
  return { success: true as const, data };
}

export function zodIssues(error: z.ZodError): Issues {
  const issues: Issues = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_";
    if (!issues[key]) issues[key] = issue.message;
  }
  return issues;
}
