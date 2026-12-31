import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  json,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { ConnectionKind, Decision, Evidence, ItemKind, ItemSnapshot } from "../connections/types";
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
  ROLES,
  STANDARDIZATION_STATUSES,
  SUPPORT_LEVELS,
  TECH_CATEGORIES,
} from "../domain";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------
export const criticalityEnum = pgEnum("criticality", CRITICALITIES);
export const lifecycleStatusEnum = pgEnum("lifecycle_status", LIFECYCLE_STATUSES);
export const architectureStateEnum = pgEnum("architecture_state", ARCHITECTURE_STATES);
export const hostingModelEnum = pgEnum("hosting_model", HOSTING_MODELS);
export const techCategoryEnum = pgEnum("tech_category", TECH_CATEGORIES);
export const standardizationStatusEnum = pgEnum("standardization_status", STANDARDIZATION_STATUSES);
export const assetTypeEnum = pgEnum("asset_type", ASSET_TYPES);
export const environmentEnum = pgEnum("environment", ENVIRONMENTS);
export const integrationPatternEnum = pgEnum("integration_pattern", INTEGRATION_PATTERNS);
export const interfaceDirectionEnum = pgEnum("interface_direction", INTERFACE_DIRECTIONS);
export const migrationStrategyEnum = pgEnum("migration_strategy", MIGRATION_STRATEGIES);
export const initiativeStatusEnum = pgEnum("initiative_status", INITIATIVE_STATUSES);
export const phaseStatusEnum = pgEnum("phase_status", PHASE_STATUSES);
export const riskLevelEnum = pgEnum("risk_level", RISK_LEVELS);
export const itemKindEnum = pgEnum("item_kind", ITEM_KINDS);
export const supportLevelEnum = pgEnum("support_level", SUPPORT_LEVELS);
export const costCategoryEnum = pgEnum("cost_category", COST_CATEGORIES);
export const roleEnum = pgEnum("role", ROLES);
export const dataClassificationEnum = pgEnum("data_classification", DATA_CLASSIFICATIONS);
export const dataDirectionEnum = pgEnum("data_direction", DATA_DIRECTIONS);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/** Columns every architecture record carries. */
const recordColumns = {
  /** Counts the versions of the record; the API uses it as `ETag` to detect conflicting edits. */
  revision: integer("revision")
    .notNull()
    .default(1)
    .$onUpdate(() => sql`"revision" + 1`),
  ...timestamps,
};

/** Date order rule. Added as NOT VALID in the migration, so existing rows never block a start. */
const ordered = (name: string, from: AnyPgColumn, to: AnyPgColumn) => check(name, sql`${from} is null or ${to} is null or ${to} >= ${from}`);

// ---------------------------------------------------------------------------
// Core entities
// ---------------------------------------------------------------------------
export const applications = pgTable(
  "applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description"),
    businessDomain: text("business_domain").notNull(),
    criticality: criticalityEnum("criticality").notNull().default("Tier 2"),
    owner: text("owner"),
    lifecycleStatus: lifecycleStatusEnum("lifecycle_status").notNull().default("Active"),
    architectureState: architectureStateEnum("architecture_state").notNull().default("Both"),
    goLiveDate: date("go_live_date", { mode: "string" }),
    plannedEolDate: date("planned_eol_date", { mode: "string" }),
    hostingModel: hostingModelEnum("hosting_model").notNull().default("On-Premises"),
    ...recordColumns,
  },
  (t) => [
    uniqueIndex("applications_name_uq").on(t.name),
    ordered("applications_dates_ordered", t.goLiveDate, t.plannedEolDate),
    index("applications_domain_idx").on(t.businessDomain),
  ],
);

export const technologies = pgTable(
  "technologies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    category: techCategoryEnum("category").notNull(),
    version: text("version").notNull().default(""),
    vendor: text("vendor"),
    releaseDate: date("release_date", { mode: "string" }),
    eolDate: date("eol_date", { mode: "string" }),
    extendedSupportEndDate: date("extended_support_end_date", { mode: "string" }),
    standardizationStatus: standardizationStatusEnum("standardization_status").notNull().default("Approved"),
    notes: text("notes"),
    /** Product and release cycle on endoflife.date, used to look up lifecycle dates. */
    eolProduct: text("eol_product"),
    eolCycle: text("eol_cycle"),
    /** When the lookup last answered for this entry. Maintained by the server. */
    eolCheckedAt: timestamp("eol_checked_at", { withTimezone: true }),
    ...recordColumns,
  },
  (t) => [
    uniqueIndex("technologies_name_version_uq").on(t.name, t.version),
    ordered("technologies_eol_ordered", t.releaseDate, t.eolDate),
    ordered("technologies_extended_support_ordered", t.eolDate, t.extendedSupportEndDate),
  ],
);

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    assetType: assetTypeEnum("asset_type").notNull(),
    environment: environmentEnum("environment").notNull().default("Prod"),
    location: text("location"),
    /** Operating system / platform the asset runs – a reference into the technology catalog. */
    operatingSystemId: uuid("operating_system_id").references(() => technologies.id, { onDelete: "set null" }),
    owner: text("owner"),
    /** Hardware / contract end of support. */
    eolDate: date("eol_date", { mode: "string" }),
    description: text("description"),
    ...recordColumns,
  },
  (t) => [uniqueIndex("assets_name_uq").on(t.name), index("assets_operating_system_idx").on(t.operatingSystemId)],
);

// ---------------------------------------------------------------------------
// Relationships
// ---------------------------------------------------------------------------
export const interfaces = pgTable(
  "interfaces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    sourceApplicationId: uuid("source_application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    targetApplicationId: uuid("target_application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    dataFlow: text("data_flow"),
    protocol: text("protocol"),
    integrationPattern: integrationPatternEnum("integration_pattern").notNull().default("Synchronous API"),
    /** What passes the data on, e.g. a message broker or an API gateway. Source and target stay the two real ends. */
    viaApplicationId: uuid("via_application_id").references(() => applications.id, { onDelete: "set null" }),
    direction: interfaceDirectionEnum("direction").notNull().default("Unidirectional"),
    architectureState: architectureStateEnum("architecture_state").notNull().default("Both"),
    description: text("description"),
    ...recordColumns,
  },
  (t) => [
    index("interfaces_source_idx").on(t.sourceApplicationId),
    index("interfaces_target_idx").on(t.targetApplicationId),
    check("interfaces_no_self_loop", sql`${t.sourceApplicationId} <> ${t.targetApplicationId}`),
  ],
);

export const applicationTechnologies = pgTable(
  "application_technologies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    technologyId: uuid("technology_id")
      .notNull()
      .references(() => technologies.id, { onDelete: "cascade" }),
    usage: text("usage"),
    ...recordColumns,
  },
  (t) => [
    uniqueIndex("application_technologies_uq").on(t.applicationId, t.technologyId),
    index("application_technologies_tech_idx").on(t.technologyId),
  ],
);

/** Where an application runs. What a connection finds out by itself does not have to be entered here. */
export const applicationAssets = pgTable(
  "application_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    role: text("role"),
    /** Environment of the application there; null = that of the asset. */
    environment: environmentEnum("environment"),
    /** Address under which others reach it there, e.g. "https://shop.example.com" or "db.internal:5432". */
    address: text("address"),
    /** What stands in front of it, e.g. a CDN or an API gateway. */
    entryApplicationId: uuid("entry_application_id").references(() => applications.id, { onDelete: "set null" }),
    architectureState: architectureStateEnum("architecture_state").notNull().default("Both"),
    ...recordColumns,
  },
  (t) => [
    // Two indexes, because PostgreSQL 14 takes every null for a different value. That null means the
    // environment of the asset is checked by `settlePlace` and by the import.
    uniqueIndex("application_assets_uq").on(t.applicationId, t.assetId).where(sql`${t.environment} is null`),
    uniqueIndex("application_assets_environment_uq").on(t.applicationId, t.assetId, t.environment).where(sql`${t.environment} is not null`),
    index("application_assets_asset_idx").on(t.assetId),
  ],
);

/** Business information such as "Customer" or "Invoice", not a table or a file. */
export const dataObjects = pgTable(
  "data_objects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description"),
    classification: dataClassificationEnum("classification").notNull().default("Internal"),
    personalData: boolean("personal_data").notNull().default(false),
    /** Application that holds the leading copy. */
    leadingApplicationId: uuid("leading_application_id").references(() => applications.id, { onDelete: "set null" }),
    owner: text("owner"),
    ...recordColumns,
  },
  (t) => [uniqueIndex("data_objects_name_uq").on(t.name)],
);

/** The logical data flow: which data object an interface carries, and which way. */
export const interfaceDataObjects = pgTable(
  "interface_data_objects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    interfaceId: uuid("interface_id")
      .notNull()
      .references(() => interfaces.id, { onDelete: "cascade" }),
    dataObjectId: uuid("data_object_id")
      .notNull()
      .references(() => dataObjects.id, { onDelete: "cascade" }),
    direction: dataDirectionEnum("direction").notNull().default("Source to target"),
    notes: text("notes"),
    ...recordColumns,
  },
  (t) => [uniqueIndex("interface_data_objects_uq").on(t.interfaceId, t.dataObjectId), index("interface_data_objects_object_idx").on(t.dataObjectId)],
);

// ---------------------------------------------------------------------------
// Transformations
// ---------------------------------------------------------------------------
export const initiatives = pgTable(
  "initiatives",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description"),
    strategy: migrationStrategyEnum("strategy").notNull(),
    status: initiativeStatusEnum("status").notNull().default("Backlog"),
    owner: text("owner"),
    startDate: date("start_date", { mode: "string" }),
    targetDate: date("target_date", { mode: "string" }),
    /** Budget in whole currency units. */
    budget: integer("budget"),
    effortPersonDays: integer("effort_person_days"),
    riskLevel: riskLevelEnum("risk_level").notNull().default("Medium"),
    riskNotes: text("risk_notes"),
    ...recordColumns,
  },
  (t) => [uniqueIndex("initiatives_name_uq").on(t.name), ordered("initiatives_dates_ordered", t.startDate, t.targetDate)],
);

/**
 * Links an As-Is source (application or technology) to its To-Be target.
 * Either side may be empty: a retirement has no target, a greenfield build has no source.
 */
export const initiativeItems = pgTable(
  "initiative_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    initiativeId: uuid("initiative_id")
      .notNull()
      .references(() => initiatives.id, { onDelete: "cascade" }),
    kind: itemKindEnum("kind").notNull(),
    sourceApplicationId: uuid("source_application_id").references(() => applications.id, { onDelete: "cascade" }),
    targetApplicationId: uuid("target_application_id").references(() => applications.id, { onDelete: "cascade" }),
    sourceTechnologyId: uuid("source_technology_id").references(() => technologies.id, { onDelete: "cascade" }),
    targetTechnologyId: uuid("target_technology_id").references(() => technologies.id, { onDelete: "cascade" }),
    notes: text("notes"),
    ...recordColumns,
  },
  (t) => [
    index("initiative_items_initiative_idx").on(t.initiativeId),
    index("initiative_items_source_application_idx").on(t.sourceApplicationId),
    index("initiative_items_target_application_idx").on(t.targetApplicationId),
    index("initiative_items_source_technology_idx").on(t.sourceTechnologyId),
    index("initiative_items_target_technology_idx").on(t.targetTechnologyId),
    check(
      "initiative_items_kind_matches",
      sql`case when ${t.kind} = 'Application'
        then ${t.sourceTechnologyId} is null and ${t.targetTechnologyId} is null and num_nonnulls(${t.sourceApplicationId}, ${t.targetApplicationId}) > 0
        else ${t.sourceApplicationId} is null and ${t.targetApplicationId} is null and num_nonnulls(${t.sourceTechnologyId}, ${t.targetTechnologyId}) > 0 end`,
    ),
  ],
);

export const initiativePhases = pgTable(
  "initiative_phases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    initiativeId: uuid("initiative_id")
      .notNull()
      .references(() => initiatives.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    startDate: date("start_date", { mode: "string" }),
    endDate: date("end_date", { mode: "string" }),
    status: phaseStatusEnum("status").notNull().default("Planned"),
    sortOrder: integer("sort_order").notNull().default(0),
    ...recordColumns,
  },
  (t) => [index("initiative_phases_initiative_idx").on(t.initiativeId), ordered("initiative_phases_dates_ordered", t.startDate, t.endDate)],
);

// ---------------------------------------------------------------------------
// Business capabilities and run costs
// ---------------------------------------------------------------------------
export const capabilities = pgTable(
  "capabilities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description"),
    /** Parent capability; null for the top level. */
    parentId: uuid("parent_id").references((): AnyPgColumn => capabilities.id, { onDelete: "set null" }),
    sortOrder: integer("sort_order").notNull().default(0),
    ...recordColumns,
  },
  (t) => [
    uniqueIndex("capabilities_name_uq").on(t.name),
    index("capabilities_parent_idx").on(t.parentId),
    check("capabilities_no_self_parent", sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
  ],
);

export const applicationCapabilities = pgTable(
  "application_capabilities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    capabilityId: uuid("capability_id")
      .notNull()
      .references(() => capabilities.id, { onDelete: "cascade" }),
    supportLevel: supportLevelEnum("support_level").notNull().default("Full"),
    notes: text("notes"),
    ...recordColumns,
  },
  (t) => [
    uniqueIndex("application_capabilities_uq").on(t.applicationId, t.capabilityId),
    index("application_capabilities_capability_idx").on(t.capabilityId),
  ],
);

/** Yearly run costs of an application. A line counts while its validity period covers today. */
export const applicationCosts = pgTable(
  "application_costs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    category: costCategoryEnum("category").notNull(),
    /** Whole currency units per year. */
    annualAmount: integer("annual_amount").notNull(),
    validFrom: date("valid_from", { mode: "string" }),
    validTo: date("valid_to", { mode: "string" }),
    notes: text("notes"),
    ...recordColumns,
  },
  (t) => [
    index("application_costs_application_idx").on(t.applicationId),
    ordered("application_costs_dates_ordered", t.validFrom, t.validTo),
    check("application_costs_amount_positive", sql`${t.annualAmount} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// People, access and history. None of these tables references an architecture
// record: "Clear all data" truncates with CASCADE and must not reach them.
// ---------------------------------------------------------------------------
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    role: roleEnum("role").notNull().default("viewer"),
    active: boolean("active").notNull().default(true),
    /** Identity at the OIDC provider; null for local accounts. */
    oidcIssuer: text("oidc_issuer"),
    oidcSubject: text("oidc_subject"),
    /** scrypt hash; null for accounts that sign in through OIDC only. */
    passwordHash: text("password_hash"),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("users_email_uq").on(sql`lower(${t.email})`), uniqueIndex("users_oidc_uq").on(t.oidcIssuer, t.oidcSubject)],
);

export const sessions = pgTable(
  "sessions",
  {
    /** SHA-256 of the cookie value; the value itself is never stored. */
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId), index("sessions_expires_idx").on(t.expiresAt)],
);

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** First characters of the token, so that people can recognise it in the list. */
    prefix: text("prefix").notNull(),
    role: roleEnum("role").notNull().default("viewer"),
    createdBy: text("created_by"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("api_tokens_hash_uq").on(t.tokenHash)],
);

/** One row per changed record. Rows of one operation share `changeId`. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    changeId: uuid("change_id").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    /** User or token id; null for the shared login and for the system. */
    actorId: text("actor_id"),
    actorName: text("actor_name").notNull(),
    /** Interface the change came through: ui, api, mcp, import, connection or system. */
    source: text("source").notNull(),
    /** create, update, delete, clear, seed or restore. */
    action: text("action").notNull(),
    /** Resource key, e.g. "application"; null when the whole repository was changed. */
    collection: text("collection"),
    recordId: uuid("record_id"),
    recordName: text("record_name"),
    /** Full rows; `before` is null on create, `after` on delete. */
    before: jsonb("before").$type<Record<string, unknown>>(),
    after: jsonb("after").$type<Record<string, unknown>>(),
    /** True when the change is a consequence, e.g. an interface deleted together with its application. */
    cascaded: boolean("cascaded").notNull().default(false),
  },
  (t) => [index("audit_log_record_idx").on(t.collection, t.recordId), index("audit_log_change_idx").on(t.changeId), index("audit_log_at_idx").on(t.at)],
);

export const webhooks = pgTable("webhooks", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  /** Signs every delivery (HMAC-SHA256). */
  secret: text("secret").notNull(),
  /** Event types to deliver, e.g. "record.changed", "eol.digest"; empty = all. */
  events: jsonb("events").$type<string[]>().notNull().default([]),
  active: boolean("active").notNull().default(true),
  ...timestamps,
});

/** Outbox: written in the transaction of the change, delivered afterwards with retries. */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    webhookId: uuid("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    attempts: integer("attempts").notNull().default(0),
    /** Next attempt; null once delivered or given up. */
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("webhook_deliveries_due_idx").on(t.nextAttemptAt), index("webhook_deliveries_webhook_idx").on(t.webhookId)],
);

/** Systems HorizonEA reads from: a Coolify instance or GitHub repositories. */
export const connections = pgTable("connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").$type<ConnectionKind>().notNull(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  /** Encrypted with ENCRYPTION_KEY, see `secret-box.ts`. */
  token: text("token").notNull(),
  /** Coolify only: also read host names from environment variables. Needs a token that may read secrets, so it is off by default. */
  readAddresses: boolean("read_addresses").notNull().default(false),
  /** GitHub only: "owner/repo". */
  repositories: jsonb("repositories").$type<string[]>().notNull().default([]),
  /** Read once a day and apply what follows without asking. Only items somebody has linked are touched. */
  automatic: boolean("automatic").notNull().default(false),
  /** Last read that worked. */
  lastReadAt: timestamp("last_read_at", { withTimezone: true }),
  /** Start of the last read; also decides which replica does the daily one. */
  lastStartedAt: timestamp("last_started_at", { withTimezone: true }),
  /** Last time changes were applied. */
  lastAppliedAt: timestamp("last_applied_at", { withTimezone: true }),
  /** Why the last read failed or was incomplete, one line each. */
  problems: jsonb("problems").$type<string[]>().notNull().default([]),
  ...timestamps,
});

/**
 * What a connection has found at its source, and what somebody decided about it.
 * `recordId` has no foreign key on purpose (see above); a record that is gone
 * makes the item undecided again.
 */
export const connectionItems = pgTable(
  "connection_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ItemKind>().notNull(),
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    /** json, because jsonb would not keep the order of the facts. */
    snapshot: json("snapshot").$type<ItemSnapshot>().notNull(),
    decision: text("decision").$type<Decision>().notNull().default("new"),
    /** The asset or application this item stands for, when linked. */
    recordId: uuid("record_id"),
    /** Whether `recordId` is an asset or an application; null = as `collectionOf` says. Only a host can be either. */
    recordCollection: text("record_collection").$type<"asset" | "application">(),
    /** Since when the source no longer lists it. */
    missingSince: timestamp("missing_since", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("connection_items_external_uq").on(t.connectionId, t.externalId), index("connection_items_record_idx").on(t.recordId)],
);

/** An end-to-end flow people know by name, e.g. "Customer books an appointment". Its steps go over interfaces that are documented anyway. */
export const flows = pgTable(
  "flows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description"),
    /** What starts it, e.g. "A customer pays" or "Every night at 2". */
    trigger: text("trigger"),
    owner: text("owner"),
    ...recordColumns,
  },
  (t) => [uniqueIndex("flows_name_uq").on(t.name)],
);

/** One step of a flow: over an interface, or inside one application. */
export const flowSteps = pgTable(
  "flow_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    flowId: uuid("flow_id")
      .notNull()
      .references(() => flows.id, { onDelete: "cascade" }),
    /** What happens, e.g. "Send the confirmation". */
    name: text("name").notNull(),
    /** Steps with the same position happen at the same time. */
    position: integer("position").notNull().default(0),
    interfaceId: uuid("interface_id").references(() => interfaces.id, { onDelete: "cascade" }),
    /** Instead of an interface: the application in which the step happens. */
    applicationId: uuid("application_id").references(() => applications.id, { onDelete: "cascade" }),
    dataObjectId: uuid("data_object_id").references(() => dataObjects.id, { onDelete: "set null" }),
    /** Which way the data goes over the interface in this step. */
    direction: dataDirectionEnum("direction").notNull().default("Source to target"),
    notes: text("notes"),
    ...recordColumns,
  },
  (t) => [
    index("flow_steps_flow_idx").on(t.flowId, t.position),
    index("flow_steps_interface_idx").on(t.interfaceId),
    index("flow_steps_application_idx").on(t.applicationId),
    index("flow_steps_object_idx").on(t.dataObjectId),
  ],
);

/**
 * Calls a connection has seen or found configured: from an item that calls (an
 * application, a service in the traces) to the item that stands for the host.
 * Compared with the interfaces people have documented, see `../observed.ts`.
 */
export const connectionFlows = pgTable(
  "connection_flows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    fromItemId: uuid("from_item_id")
      .notNull()
      .references(() => connectionItems.id, { onDelete: "cascade" }),
    toItemId: uuid("to_item_id")
      .notNull()
      .references(() => connectionItems.id, { onDelete: "cascade" }),
    evidence: text("evidence").$type<Evidence>().notNull(),
    /** e.g. "https" or "postgresql"; null when the source does not say. */
    protocol: text("protocol"),
    /** Where it was found, e.g. the names of the environment variables. Never a value. */
    detail: text("detail"),
    /** Calls within the last 24 hours of the read; null for a configured address. */
    calls: integer("calls"),
    /** Somebody has decided that this needs no interface. */
    ignored: boolean("ignored").notNull().default(false),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    /** Last read that found it. */
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("connection_flows_uq").on(t.fromItemId, t.toItemId, t.evidence), index("connection_flows_connection_idx").on(t.connectionId)],
);

/** Links between records that a connection added, so that it removes only its own again. */
export const connectionLinks = pgTable(
  "connection_links",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => connectionItems.id, { onDelete: "cascade" }),
    collection: text("collection").$type<"applicationTechnology" | "applicationAsset">().notNull(),
    recordId: uuid("record_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.collection, t.recordId] }), index("connection_links_record_idx").on(t.recordId)],
);

/** Remembers which notifications went out, so that each one is sent once. */
export const notificationLog = pgTable("notification_log", {
  key: text("key").primaryKey(),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Named filter settings of a page, shared by everyone. */
export const savedViews = pgTable(
  "saved_views",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** Page the view belongs to, e.g. "/applications". */
    path: text("path").notNull(),
    /** Query string without "?". */
    query: text("query").notNull(),
    createdBy: text("created_by"),
    ...timestamps,
  },
  (t) => [uniqueIndex("saved_views_name_uq").on(t.path, t.name)],
);

export type Application = typeof applications.$inferSelect;
export type NewApplication = typeof applications.$inferInsert;
export type Technology = typeof technologies.$inferSelect;
export type NewTechnology = typeof technologies.$inferInsert;
export type Asset = typeof assets.$inferSelect;
export type NewAsset = typeof assets.$inferInsert;
export type Interface = typeof interfaces.$inferSelect;
export type NewInterface = typeof interfaces.$inferInsert;
export type ApplicationTechnology = typeof applicationTechnologies.$inferSelect;
export type ApplicationAsset = typeof applicationAssets.$inferSelect;
export type Initiative = typeof initiatives.$inferSelect;
export type NewInitiative = typeof initiatives.$inferInsert;
export type InitiativeItem = typeof initiativeItems.$inferSelect;
export type InitiativePhase = typeof initiativePhases.$inferSelect;
export type Capability = typeof capabilities.$inferSelect;
export type ApplicationCapability = typeof applicationCapabilities.$inferSelect;
export type ApplicationCost = typeof applicationCosts.$inferSelect;
export type User = typeof users.$inferSelect;
export type ApiToken = typeof apiTokens.$inferSelect;
export type AuditEntry = typeof auditLog.$inferSelect;
export type Webhook = typeof webhooks.$inferSelect;
export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;
export type SavedView = typeof savedViews.$inferSelect;
export type Connection = typeof connections.$inferSelect;
export type ConnectionItem = typeof connectionItems.$inferSelect;
export type ConnectionLink = typeof connectionLinks.$inferSelect;
export type ConnectionFlow = typeof connectionFlows.$inferSelect;
export type DataObject = typeof dataObjects.$inferSelect;
export type InterfaceDataObject = typeof interfaceDataObjects.$inferSelect;
export type Flow = typeof flows.$inferSelect;
export type FlowStep = typeof flowSteps.$inferSelect;
