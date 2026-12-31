import {
  ARCHITECTURE_STATES,
  ASSET_TYPES,
  CLASSIFICATION_DESCRIPTIONS,
  COST_CATEGORIES,
  CRITICALITIES,
  DATA_CLASSIFICATIONS,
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
  STRATEGY_DESCRIPTIONS,
  SUPPORT_LEVELS,
  TECH_CATEGORIES,
} from "@/lib/domain";
import { CURRENCY } from "@/lib/utils";
import type { FieldDef, Option } from "./entity-form";

export const opts = (values: readonly string[]): Option[] => values.map((v) => ({ value: v, label: v }));

export function applicationFields(domains: string[]): FieldDef[] {
  return [
    { name: "name", label: "Name", required: true, full: true },
    { name: "businessDomain", label: "Business domain", required: true, suggestions: domains },
    { name: "owner", label: "Owner / team" },
    { name: "criticality", label: "Business criticality", type: "select", options: opts(CRITICALITIES) },
    { name: "lifecycleStatus", label: "Lifecycle status", type: "select", options: opts(LIFECYCLE_STATUSES) },
    {
      name: "architectureState",
      label: "Architecture state",
      type: "select",
      options: opts(ARCHITECTURE_STATES),
      help: "As-Is = current only, To-Be = target only, Both = stays",
    },
    { name: "hostingModel", label: "Hosting model", type: "select", options: opts(HOSTING_MODELS) },
    { name: "goLiveDate", label: "Go-live date", type: "date" },
    { name: "plannedEolDate", label: "Planned EOL date", type: "date" },
    { name: "description", label: "Description", type: "textarea" },
  ];
}

export function technologyFields(vendors: string[]): FieldDef[] {
  return [
    { name: "name", label: "Name", required: true, placeholder: "e.g. PostgreSQL" },
    { name: "version", label: "Version", placeholder: "e.g. 17" },
    { name: "category", label: "Category", type: "select", options: opts(TECH_CATEGORIES) },
    { name: "vendor", label: "Vendor", suggestions: vendors },
    {
      name: "standardizationStatus",
      label: "Standardization status",
      type: "select",
      options: opts(STANDARDIZATION_STATUSES),
    },
    { name: "releaseDate", label: "Release date", type: "date" },
    { name: "eolDate", label: "Official EOL date", type: "date", help: "End of standard / mainstream support" },
    { name: "extendedSupportEndDate", label: "Extended support end", type: "date", help: "Paid extended / ESU support" },
    { name: "eolProduct", label: "Product on endoflife.date", placeholder: "e.g. postgresql", help: "Name in the address of its page; used to look up the dates" },
    { name: "eolCycle", label: "Release cycle there", placeholder: "e.g. 17", help: "Leave empty to use the version" },
    { name: "notes", label: "Notes", type: "textarea" },
  ];
}

export function assetFields(platforms: Option[], locations: string[], owners: string[]): FieldDef[] {
  return [
    { name: "name", label: "Name", required: true, full: true },
    { name: "assetType", label: "Asset type", type: "select", options: opts(ASSET_TYPES) },
    { name: "environment", label: "Environment", type: "select", options: opts(ENVIRONMENTS) },
    { name: "location", label: "Location / region", suggestions: locations },
    { name: "owner", label: "Owner", suggestions: owners },
    {
      name: "operatingSystemId",
      label: "Operating system / platform",
      type: "select",
      options: platforms,
      allowEmpty: true,
      help: "Links the asset to the technology catalog for EOL tracking",
    },
    { name: "eolDate", label: "Hardware / contract end of support", type: "date" },
    { name: "description", label: "Description", type: "textarea" },
  ];
}

export function interfaceFields(apps: Option[], fixed?: { source?: boolean; target?: boolean }): FieldDef[] {
  return [
    { name: "name", label: "Interface name", required: true, full: true },
    ...(!fixed?.source
      ? [{ name: "sourceApplicationId", label: "Source (caller or sender)", type: "select", options: apps, required: true } as FieldDef]
      : []),
    ...(!fixed?.target
      ? [{ name: "targetApplicationId", label: "Target (called or receiver)", type: "select", options: apps, required: true } as FieldDef]
      : []),
    { name: "integrationPattern", label: "Integration pattern", type: "select", options: opts(INTEGRATION_PATTERNS) },
    { name: "protocol", label: "Protocol / technology", placeholder: "e.g. REST/HTTPS, Kafka, SFTP" },
    {
      name: "viaApplicationId",
      label: "Passed on by",
      type: "select",
      options: apps,
      full: true,
      allowEmpty: true,
      emptyLabel: "Nothing, they talk directly",
      help: "Only if a message broker or an API gateway stands in between. Source and target stay the two real ends",
    },
    { name: "direction", label: "Direction", type: "select", options: opts(INTERFACE_DIRECTIONS) },
    { name: "architectureState", label: "Architecture state", type: "select", options: opts(ARCHITECTURE_STATES) },
    { name: "dataFlow", label: "Data flow / business objects", full: true, placeholder: "e.g. Sales orders, invoices" },
    { name: "description", label: "Description", type: "textarea" },
  ];
}

export const classificationField: FieldDef = {
  name: "classification",
  label: "Classification",
  type: "select",
  options: DATA_CLASSIFICATIONS.map((c) => ({ value: c, label: `${c} – ${CLASSIFICATION_DESCRIPTIONS[c]}` })),
  full: true,
};
export const personalDataField: FieldDef = { name: "personalData", label: "Contains personal data", type: "checkbox", help: "Data about people, such as names, addresses or positions" };

export function dataObjectFields(apps: Option[]): FieldDef[] {
  return [
    { name: "name", label: "Name", required: true, full: true, placeholder: "e.g. Customer", help: "Business information, not a table or a file" },
    classificationField,
    personalDataField,
    { name: "leadingApplicationId", label: "Leading application", type: "select", options: apps, allowEmpty: true, help: "Holds the copy that counts when others differ" },
    { name: "owner", label: "Owner", help: "Person or team that decides who may use it" },
    { name: "description", label: "Description", type: "textarea", placeholder: "e.g. name, address and contact persons of a customer" },
  ];
}

export const flowFields: FieldDef[] = [
  { name: "name", label: "Name", required: true, full: true, placeholder: "e.g. Customer books an appointment", help: "What happens from beginning to end, in the words of the business" },
  { name: "trigger", label: "What starts it?", placeholder: "e.g. A customer pays, or Every night at 2" },
  { name: "owner", label: "Owner", help: "Person or team that knows how it works" },
  { name: "description", label: "Description", type: "textarea", placeholder: "e.g. what it is for and how it ends" },
];

export function initiativeFields(): FieldDef[] {
  return [
    { name: "name", label: "Name", required: true, full: true },
    {
      name: "strategy",
      label: "Migration strategy",
      type: "select",
      options: MIGRATION_STRATEGIES.map((s) => ({ value: s, label: `${s} – ${STRATEGY_DESCRIPTIONS[s]}` })),
    },
    { name: "status", label: "Status", type: "select", options: opts(INITIATIVE_STATUSES) },
    { name: "owner", label: "Owner" },
    { name: "riskLevel", label: "Risk level", type: "select", options: opts(RISK_LEVELS) },
    { name: "startDate", label: "Start date", type: "date" },
    { name: "targetDate", label: "Target completion", type: "date" },
    { name: "budget", label: "Budget", type: "number", placeholder: "e.g. 250000" },
    { name: "effortPersonDays", label: "Effort (person-days)", type: "number" },
    { name: "description", label: "Description", type: "textarea" },
    { name: "riskNotes", label: "Risk notes", type: "textarea" },
  ];
}

export function phaseFields(): FieldDef[] {
  return [
    { name: "name", label: "Phase / milestone", required: true, full: true },
    { name: "startDate", label: "Start", type: "date" },
    { name: "endDate", label: "End", type: "date" },
    { name: "status", label: "Status", type: "select", options: opts(PHASE_STATUSES) },
    { name: "sortOrder", label: "Order", type: "number" },
  ];
}

export function itemFields(apps: Option[], techs: Option[]): FieldDef[] {
  const isApp = (v: Record<string, string>) => v.kind === "Application";
  const isTech = (v: Record<string, string>) => v.kind === "Technology";
  return [
    { name: "kind", label: "Item type", type: "select", options: opts(ITEM_KINDS), full: true },
    { name: "sourceApplicationId", label: "Source (As-Is) application", type: "select", options: apps, allowEmpty: true, visible: isApp },
    { name: "targetApplicationId", label: "Target (To-Be) application", type: "select", options: apps, allowEmpty: true, visible: isApp },
    { name: "sourceTechnologyId", label: "Source (As-Is) technology", type: "select", options: techs, allowEmpty: true, visible: isTech },
    { name: "targetTechnologyId", label: "Target (To-Be) technology", type: "select", options: techs, allowEmpty: true, visible: isTech },
    { name: "notes", label: "Notes", full: true },
  ];
}

export function appTechFields(techs: Option[]): FieldDef[] {
  return [
    { name: "technologyId", label: "Technology", type: "select", options: techs, required: true, full: true },
    { name: "usage", label: "Usage", placeholder: "e.g. Primary database", full: true },
  ];
}

/** Where an application runs, from either side: pass the options of the side that can be chosen, or neither to edit an entry. */
export function appAssetFields(entries: Option[], choose?: { assets?: Option[]; applications?: Option[] }): FieldDef[] {
  return [
    ...(choose?.assets ? [{ name: "assetId", label: "IT asset", type: "select", options: choose.assets, required: true, full: true } as FieldDef] : []),
    ...(choose?.applications ? [{ name: "applicationId", label: "Application", type: "select", options: choose.applications, required: true, full: true } as FieldDef] : []),
    { name: "role", label: "Role", placeholder: "e.g. Application server", full: true, help: "What it does for the application. Write “Database” or “Storage” if it only keeps data" },
    {
      name: "environment",
      label: "Environment",
      type: "select",
      options: opts(ENVIRONMENTS),
      allowEmpty: true,
      emptyLabel: "As the asset",
      help: "Choose one if it differs, e.g. a staging copy on a production server",
    },
    {
      name: "architectureState",
      label: "Architecture state",
      type: "select",
      options: opts(ARCHITECTURE_STATES),
      help: "For a planned move: As-Is for the old place, To-Be for the new one. Otherwise Both",
    },
    { name: "address", label: "Address", placeholder: "e.g. https://shop.example.com", help: "Under which others reach it there. Leave empty if Coolify is connected: its domains are found by themselves" },
    { name: "entryApplicationId", label: "In front of it", type: "select", options: entries, allowEmpty: true, emptyLabel: "Nothing", help: "A CDN or gateway that all calls from outside pass first" },
  ];
}

export function costFields(): FieldDef[] {
  return [
    { name: "category", label: "Category", type: "select", options: opts(COST_CATEGORIES) },
    { name: "annualAmount", label: `Amount per year (${CURRENCY})`, type: "number", required: true, placeholder: "e.g. 120000", help: "Enter 0 if it costs nothing" },
    { name: "validFrom", label: "Valid from", type: "date", help: "Leave empty if it has always applied" },
    { name: "validTo", label: "Valid to (last day)", type: "date", help: "Leave empty if no end is planned" },
    { name: "notes", label: "Notes", full: true, placeholder: "e.g. contract number" },
  ];
}

export function capabilityFields(parents: Option[]): FieldDef[] {
  return [
    { name: "name", label: "Name", required: true, full: true, placeholder: "e.g. Order Management" },
    { name: "parentId", label: "Part of", type: "select", options: parents, allowEmpty: true, help: "Empty = top level" },
    { name: "sortOrder", label: "Order", type: "number", help: "Position among its siblings" },
    { name: "description", label: "Description", type: "textarea" },
  ];
}

const supportFields: FieldDef[] = [
  { name: "supportLevel", label: "Support", type: "select", options: opts(SUPPORT_LEVELS), help: "Partial = covers only some of it" },
  { name: "notes", label: "Notes", full: true },
];

/** Link from either side: pass the options of the side that can be chosen, or none to edit a link. */
export function appCapabilityFields(choose?: { capabilities?: Option[]; applications?: Option[] }): FieldDef[] {
  return [
    ...(choose?.capabilities ? [{ name: "capabilityId", label: "Capability", type: "select", options: choose.capabilities, required: true, full: true } as FieldDef] : []),
    ...(choose?.applications ? [{ name: "applicationId", label: "Application", type: "select", options: choose.applications, required: true, full: true } as FieldDef] : []),
    ...supportFields,
  ];
}
