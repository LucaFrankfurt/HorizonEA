import type { PgColumn, PgTableWithColumns } from "drizzle-orm/pg-core";
import type { z } from "zod";
import * as s from "../db/schema";
import {
  applicationAssetSchema,
  applicationCapabilitySchema,
  applicationCostSchema,
  applicationSchema,
  applicationTechnologySchema,
  assetSchema,
  capabilitySchema,
  dataObjectSchema,
  flowSchema,
  flowStepSchema,
  initiativeItemSchema,
  initiativePhaseSchema,
  initiativeSchema,
  interfaceDataObjectSchema,
  interfaceSchema,
  technologySchema,
} from "../validation";

export interface ResourceDef {
  /** Key used for cross-field rules and import/export. */
  key: ResourceKey;
  /** URL segment under /api. */
  slug: string;
  label: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  table: PgTableWithColumns<any>;
  schema: z.ZodObject;
  orderBy: PgColumn[];
  /** Natural key used to match rows during CSV/JSON import when no id is given. Same columns as the unique index, if the table has one. */
  naturalKey: string[];
  /** Parts of the natural key that a file may leave out, e.g. one written before they existed. A row with none of them means the only record that agrees with the rest of the key. */
  optionalKeys?: string[];
}

export type ResourceKey =
  | "application"
  | "technology"
  | "asset"
  | "interface"
  | "applicationTechnology"
  | "applicationAsset"
  | "initiative"
  | "initiativeItem"
  | "initiativePhase"
  | "capability"
  | "applicationCapability"
  | "applicationCost"
  | "dataObject"
  | "interfaceDataObject"
  | "flow"
  | "flowStep";

export const RESOURCES: Record<ResourceKey, ResourceDef> = {
  application: {
    key: "application",
    slug: "applications",
    label: "Applications",
    table: s.applications,
    schema: applicationSchema,
    orderBy: [s.applications.name],
    naturalKey: ["name"],
  },
  technology: {
    key: "technology",
    slug: "technologies",
    label: "Technologies",
    table: s.technologies,
    schema: technologySchema,
    orderBy: [s.technologies.category, s.technologies.name, s.technologies.version],
    naturalKey: ["name", "version"],
  },
  asset: {
    key: "asset",
    slug: "assets",
    label: "IT Assets",
    table: s.assets,
    schema: assetSchema,
    orderBy: [s.assets.name],
    naturalKey: ["name"],
  },
  interface: {
    key: "interface",
    slug: "interfaces",
    label: "Interfaces",
    table: s.interfaces,
    schema: interfaceSchema,
    orderBy: [s.interfaces.name],
    naturalKey: ["name", "sourceApplicationId", "targetApplicationId"],
  },
  applicationTechnology: {
    key: "applicationTechnology",
    slug: "application-technologies",
    label: "Application ↔ Technology",
    table: s.applicationTechnologies,
    schema: applicationTechnologySchema,
    orderBy: [s.applicationTechnologies.createdAt],
    naturalKey: ["applicationId", "technologyId"],
  },
  applicationAsset: {
    key: "applicationAsset",
    slug: "application-assets",
    label: "Application ↔ IT Asset",
    table: s.applicationAssets,
    schema: applicationAssetSchema,
    orderBy: [s.applicationAssets.createdAt],
    naturalKey: ["applicationId", "assetId", "environment"],
    optionalKeys: ["environment"],
  },
  initiative: {
    key: "initiative",
    slug: "initiatives",
    label: "Initiatives",
    table: s.initiatives,
    schema: initiativeSchema,
    orderBy: [s.initiatives.name],
    naturalKey: ["name"],
  },
  initiativeItem: {
    key: "initiativeItem",
    slug: "initiative-items",
    label: "Initiative items (As-Is → To-Be)",
    table: s.initiativeItems,
    schema: initiativeItemSchema,
    orderBy: [s.initiativeItems.createdAt],
    naturalKey: ["initiativeId", "kind", "sourceApplicationId", "targetApplicationId", "sourceTechnologyId", "targetTechnologyId"],
  },
  initiativePhase: {
    key: "initiativePhase",
    slug: "initiative-phases",
    label: "Initiative phases",
    table: s.initiativePhases,
    schema: initiativePhaseSchema,
    orderBy: [s.initiativePhases.initiativeId, s.initiativePhases.sortOrder],
    naturalKey: ["initiativeId", "name"],
  },
  capability: {
    key: "capability",
    slug: "capabilities",
    label: "Business capabilities",
    table: s.capabilities,
    schema: capabilitySchema,
    orderBy: [s.capabilities.sortOrder, s.capabilities.name],
    naturalKey: ["name"],
  },
  applicationCapability: {
    key: "applicationCapability",
    slug: "application-capabilities",
    label: "Application ↔ Capability",
    table: s.applicationCapabilities,
    schema: applicationCapabilitySchema,
    orderBy: [s.applicationCapabilities.createdAt],
    naturalKey: ["applicationId", "capabilityId"],
  },
  applicationCost: {
    key: "applicationCost",
    slug: "application-costs",
    label: "Application run costs",
    table: s.applicationCosts,
    schema: applicationCostSchema,
    orderBy: [s.applicationCosts.applicationId, s.applicationCosts.category, s.applicationCosts.validFrom],
    naturalKey: ["applicationId", "category", "validFrom"],
  },
  dataObject: {
    key: "dataObject",
    slug: "data-objects",
    label: "Data objects",
    table: s.dataObjects,
    schema: dataObjectSchema,
    orderBy: [s.dataObjects.name],
    naturalKey: ["name"],
  },
  interfaceDataObject: {
    key: "interfaceDataObject",
    slug: "interface-data-objects",
    label: "Interface ↔ Data object",
    table: s.interfaceDataObjects,
    schema: interfaceDataObjectSchema,
    orderBy: [s.interfaceDataObjects.createdAt],
    naturalKey: ["interfaceId", "dataObjectId"],
  },
  flow: {
    key: "flow",
    slug: "flows",
    label: "Flows",
    table: s.flows,
    schema: flowSchema,
    orderBy: [s.flows.name],
    naturalKey: ["name"],
  },
  flowStep: {
    key: "flowStep",
    slug: "flow-steps",
    label: "Steps of flows",
    table: s.flowSteps,
    schema: flowStepSchema,
    orderBy: [s.flowSteps.flowId, s.flowSteps.position, s.flowSteps.createdAt],
    // A planned step often has the name of the one it replaces.
    naturalKey: ["flowId", "name", "interfaceId", "applicationId"],
    optionalKeys: ["interfaceId", "applicationId"],
  },
};

/** Insert order respecting foreign keys (reverse for deletes). */
export const IMPORT_ORDER: ResourceKey[] = [
  "technology",
  "asset",
  "application",
  "capability",
  "interface",
  "dataObject",
  "interfaceDataObject",
  "flow",
  "flowStep",
  "applicationTechnology",
  "applicationAsset",
  "applicationCapability",
  "applicationCost",
  "initiative",
  "initiativeItem",
  "initiativePhase",
];

export interface Reference {
  /** Id column. */
  field: string;
  /** Readable column used in CSV files and MCP tools instead of the id. */
  label: string;
  target: ResourceKey;
  /** What the database does with the record when the target is deleted. */
  onDelete: "cascade" | "set null";
}

const cascade = (field: string, target: ResourceKey): Reference => ({ field, label: field.replace(/Id$/, ""), target, onDelete: "cascade" });
const unlink = (field: string, target: ResourceKey): Reference => ({ ...cascade(field, target), onDelete: "set null" });

/** Every link between collections. Must match the foreign keys in `../db/schema`. */
export const REFERENCES: Partial<Record<ResourceKey, Reference[]>> = {
  asset: [unlink("operatingSystemId", "technology")],
  interface: [cascade("sourceApplicationId", "application"), cascade("targetApplicationId", "application"), unlink("viaApplicationId", "application")],
  applicationTechnology: [cascade("applicationId", "application"), cascade("technologyId", "technology")],
  applicationAsset: [cascade("applicationId", "application"), cascade("assetId", "asset"), unlink("entryApplicationId", "application")],
  dataObject: [unlink("leadingApplicationId", "application")],
  interfaceDataObject: [cascade("interfaceId", "interface"), cascade("dataObjectId", "dataObject")],
  initiativeItem: [
    cascade("initiativeId", "initiative"),
    cascade("sourceApplicationId", "application"),
    cascade("targetApplicationId", "application"),
    cascade("sourceTechnologyId", "technology"),
    cascade("targetTechnologyId", "technology"),
  ],
  initiativePhase: [cascade("initiativeId", "initiative")],
  capability: [unlink("parentId", "capability")],
  applicationCapability: [cascade("applicationId", "application"), cascade("capabilityId", "capability")],
  applicationCost: [cascade("applicationId", "application")],
  flowStep: [cascade("flowId", "flow"), cascade("interfaceId", "interface"), cascade("applicationId", "application"), unlink("dataObjectId", "dataObject")],
};
