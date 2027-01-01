import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ApiError } from "../api/records";
import { capabilityPath, capabilityTree, flatten } from "../capabilities";
import { loadComparison, loadDeployments } from "../data/flows";
import { buildDashboard, eolGapFinder, eolInUse, listEolEntries } from "../data/dashboard";
import type { LoadedModel } from "../data/portfolio";
import { addMonths } from "../dates";
import { connections, type Application, type Asset, type Flow, type Initiative, type Interface, type Technology } from "../db/schema";
import { interfaceDelta } from "../delta";
import {
  ARCHITECTURE_STATES,
  ASSET_TYPES,
  CRITICALITIES,
  DATA_CLASSIFICATIONS,
  ENVIRONMENTS,
  HOSTING_MODELS,
  INITIATIVE_STATUSES,
  INTEGRATION_PATTERNS,
  LIFECYCLE_STATUSES,
  MIGRATION_STRATEGIES,
  STANDARDIZATION_STATUSES,
  TECH_CATEGORIES,
} from "../domain";
import { planText } from "../eol-plan";
import { IMPACT_STARTS, impactReport, LANDSCAPES, withFoundEnvironments } from "../impact";
import { eolStatus, SEVERITY_ORDER } from "../risk";
import { guarded, loadContextDeployments, loadContextModel, result, type McpContext } from "./context";
import { findRecord, labelOf, rowsOf } from "./lookup";
import {
  applicationDetail,
  applicationSummary,
  assetDetail,
  assetSummary,
  dataObjectSummary,
  flowDetail,
  flowSummary,
  holdersIn,
  initiativeDetail,
  initiativeSummary,
  interfaceDetail,
  interfaceView,
  isOverdue,
  initiativesFor,
  paginate,
  portfolioSummary,
  technologyDetail,
  technologySummary,
} from "./views";

const EOL_STATUSES = ["expired", "extended", "within6", "within12", "supported", "unknown"] as const;
const RISK_LEVELS = ["critical", "high", "medium", "low", "none"] as const;
const DELTAS = ["new", "removed", "modified", "unchanged"] as const;

const EOL_HELP =
  "EOL status relative to today: expired = past end of life, extended = only paid extended support left, within6 / within12 = ends within 6 / 6 to 12 months, supported, unknown = no date recorded";
const DELTA_HELP =
  "As-Is to To-Be delta: new = only in the target landscape, removed = only in the current one, modified = in both and changed by an open initiative, unchanged";

const page = {
  limit: z.number().int().min(1).max(200).default(50).describe("Maximum number of items to return"),
  offset: z.number().int().min(0).default(0).describe("Items to skip; pass nextOffset of the previous page"),
};
const state = z.enum(["as-is", "to-be"]).default("as-is").describe("Interfaces and applications of the current or of the target landscape");
/** Capped, because every word is compared with every record. */
const MAX_QUERY = 200;
const query = z.string().max(MAX_QUERY).optional().describe("Words that must all appear in the text fields (case-insensitive)");
const domain = z.string().optional().describe("Exact business domain (case-insensitive)");

const words = (text?: string) => (text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
/** True when every word of the query occurs in one of the values. */
const matchesText = (text: string | undefined, ...values: unknown[]) => {
  const haystack = values.filter(Boolean).join(" ").toLowerCase();
  return words(text).every((word) => haystack.includes(word));
};
const same = (filter: string | undefined, value: string | null) => filter === undefined || filter.trim().toLowerCase() === (value ?? "").toLowerCase();
const equals = <T>(filter: T | undefined, value: T) => filter === undefined || filter === value;

const stepNames = (model: LoadedModel, flowId: unknown) => model.flowSteps.filter((step) => step.flowId === flowId).map((step) => step.name);

/** A typo in a free-text domain must not look like an empty result. */
function assertDomain(model: LoadedModel, value: string | undefined) {
  const domains = [...new Set(model.applications.map((a) => a.businessDomain))].sort();
  if (value === undefined || domains.some((d) => same(value, d))) return;
  throw new ApiError(404, `No application belongs to the business domain "${value}". Known domains: ${domains.join(", ") || "none"}`);
}

export function registerReadTools(server: McpServer, ctx: McpContext) {
  const annotations = { readOnlyHint: true, openWorldHint: false };
  const model = () => loadContextModel(ctx);

  server.registerTool(
    "get_portfolio_summary",
    {
      title: "Portfolio summary",
      description:
        "Overview of the whole landscape and the best first call: KPIs, business domains, distributions, yearly run costs, the ten riskiest applications and the next ten end-of-life dates.",
      annotations,
    },
    guarded(async () => result(portfolioSummary(await model()))),
  );

  server.registerTool(
    "search",
    {
      title: "Search",
      description: "Finds applications, technologies, assets, interfaces, data objects, flows and initiatives by text when you do not know which collection a term belongs to. A flow is also found by the names of its steps.",
      inputSchema: z.strictObject({ query: z.string().trim().min(1).max(MAX_QUERY).describe("Words that must all appear in the record"), limit: page.limit, offset: page.offset }),
      annotations,
    },
    guarded(async ({ query: text, limit, offset }) => {
      const m = await model();
      const hits = (["application", "technology", "asset", "initiative", "interface", "dataObject", "flow"] as const).flatMap((key) =>
        rowsOf(m, key)
          .filter((row) => matchesText(text, labelOf(key, row), row.description, row.owner, row.vendor, row.businessDomain, row.location, row.notes, row.dataFlow, row.protocol, row.riskNotes, row.trigger, ...(key === "flow" ? stepNames(m, row.id) : [])))
          .map((row) => ({ type: key, id: row.id, name: labelOf(key, row), description: row.description ?? row.notes ?? row.dataFlow ?? null })),
      );
      // Records whose name matches come first; the order within both groups is stable.
      const inName = (hit: (typeof hits)[number]) => (matchesText(text, hit.name) ? 0 : 1);
      return result(paginate(hits.sort((a, b) => inName(a) - inName(b)), { limit, offset }));
    }),
  );

  server.registerTool(
    "list_applications",
    {
      title: "List applications",
      description: `Applications with owner, lifecycle, delta, computed risk and yearly run cost (annualCost; null = none recorded for today). ${DELTA_HELP}.`,
      inputSchema: z.strictObject({
        query,
        businessDomain: domain,
        criticality: z.enum(CRITICALITIES).optional(),
        lifecycleStatus: z.enum(LIFECYCLE_STATUSES).optional(),
        architectureState: z.enum(ARCHITECTURE_STATES).optional(),
        hostingModel: z.enum(HOSTING_MODELS).optional(),
        delta: z.enum(DELTAS).optional().describe(DELTA_HELP),
        minRiskLevel: z.enum(["critical", "high", "medium", "low"]).optional().describe("Only applications at this risk level or worse"),
        sortBy: z.enum(["name", "risk", "cost"]).default("name").describe("risk = highest score first, cost = most expensive first"),
        ...page,
      }),
      annotations,
    },
    guarded(async (args) => {
      const m = await model();
      assertDomain(m, args.businessDomain);
      const rows = m.applications
        .filter(
          (a) =>
            matchesText(args.query, a.name, a.description, a.owner, a.businessDomain) &&
            same(args.businessDomain, a.businessDomain) &&
            equals(args.criticality, a.criticality) &&
            equals(args.lifecycleStatus, a.lifecycleStatus) &&
            equals(args.architectureState, a.architectureState) &&
            equals(args.hostingModel, a.hostingModel),
        )
        .map((a) => applicationSummary(m, a))
        .filter((a) => equals(args.delta, a.delta) && (!args.minRiskLevel || SEVERITY_ORDER[a.riskLevel] >= SEVERITY_ORDER[args.minRiskLevel]));
      if (args.sortBy === "risk") rows.sort((a, b) => b.riskScore - a.riskScore);
      if (args.sortBy === "cost") rows.sort((a, b) => (b.annualCost ?? -1) - (a.annualCost ?? -1));
      return result(paginate(rows, args));
    }),
  );

  server.registerTool(
    "get_application",
    {
      title: "Get application",
      description: "Everything about one application: risk findings, technology stack, assets, interfaces with their data objects, run cost lines and initiatives, with the ids of all linked records. assets lists where it runs, once per environment: source = connection (found by itself) or entered, linkId = null when only a connection knows it, furtherLinkIds = more links about the same place, of which only one is needed, entryApplication = what stands in front of it, architectureState To-Be = planned. interfaces[].partnerRunsOn says where the other end runs in the same environments. flows: the flows that go through it, with the names of their steps there; get_flow tells the whole way. initiatives[].via tells whether an initiative maps the application itself or replaces a technology it uses. runCosts.annualTotal counts the cost lines valid today; null means that none is recorded.",
      inputSchema: z.strictObject({ application: z.string().min(1).describe("Application name or id") }),
      annotations,
    },
    guarded(async ({ application }) => {
      const m = await model();
      return result(applicationDetail(m, findRecord(m, "application", application) as unknown as Application, await loadContextDeployments(ctx, m)));
    }),
  );

  server.registerTool(
    "list_technologies",
    {
      title: "List technologies",
      description: `Technology catalog with lifecycle dates, standardization status and the number of applications using each entry. ${EOL_HELP}.`,
      inputSchema: z.strictObject({
        query,
        category: z.enum(TECH_CATEGORIES).optional(),
        standardizationStatus: z.enum(STANDARDIZATION_STATUSES).optional(),
        eolStatus: z.enum(EOL_STATUSES).optional().describe(EOL_HELP),
        inUse: z.boolean().optional().describe("true = used by at least one application, false = unused"),
        ...page,
      }),
      annotations,
    },
    guarded(async (args) => {
      const m = await model();
      const rows = m.technologies
        .filter(
          (t) =>
            matchesText(args.query, t.name, t.version, t.vendor, t.notes) &&
            equals(args.category, t.category) &&
            equals(args.standardizationStatus, t.standardizationStatus),
        )
        .map((t) => technologySummary(m, t))
        .filter((t) => equals(args.eolStatus, t.eolStatus) && (args.inUse === undefined || args.inUse === t.applicationCount > 0));
      return result(paginate(rows, args));
    }),
  );

  server.registerTool(
    "get_technology",
    {
      title: "Get technology",
      description: "One technology with its lifecycle dates and every application, asset and initiative that depends on it. Shows who is affected by its end of life.",
      inputSchema: z.strictObject({ technology: z.string().min(1).describe('Name with version, e.g. "PostgreSQL 17", or id') }),
      annotations,
    },
    guarded(async ({ technology }) => {
      const m = await model();
      return result(technologyDetail(m, findRecord(m, "technology", technology) as unknown as Technology));
    }),
  );

  server.registerTool(
    "list_assets",
    {
      title: "List IT assets",
      description: "Servers, clusters, cloud accounts, network devices and storage with their platform, end of support and number of hosted applications.",
      inputSchema: z.strictObject({
        query,
        assetType: z.enum(ASSET_TYPES).optional(),
        environment: z.enum(ENVIRONMENTS).optional(),
        eolStatus: z.enum(EOL_STATUSES).optional().describe(`Status of the asset itself, not of its operating system. ${EOL_HELP}`),
        ...page,
      }),
      annotations,
    },
    guarded(async (args) => {
      const m = await model();
      const deployments = await loadContextDeployments(ctx, m);
      const rows = m.assets
        .filter(
          (a) =>
            matchesText(args.query, a.name, a.description, a.owner, a.location) &&
            equals(args.assetType, a.assetType) &&
            equals(args.environment, a.environment) &&
            equals(args.eolStatus, eolStatus(a.eolDate, m.today)),
        )
        .map((a) => assetSummary(m, a, deployments));
      return result(paginate(rows, args));
    }),
  );

  server.registerTool(
    "get_asset",
    {
      title: "Get IT asset",
      description: "One IT asset with its platform, end of support and the applications that run on it, once per environment, with their addresses. source = connection (found by itself) or entered. applicationCount includes what a connection has found.",
      inputSchema: z.strictObject({ asset: z.string().min(1).describe("Asset name or id") }),
      annotations,
    },
    guarded(async ({ asset }) => {
      const m = await model();
      return result(assetDetail(m, findRecord(m, "asset", asset) as unknown as Asset, await loadContextDeployments(ctx, m)));
    }),
  );

  server.registerTool(
    "list_interfaces",
    {
      title: "List interfaces",
      description: "Interfaces (data flows) between applications. Filter by application to see everything connected to it. get_interface adds the data objects, how it runs and whether it was seen.",
      inputSchema: z.strictObject({
        query,
        application: z.string().optional().describe("Name or id; matches the source or the target"),
        integrationPattern: z.enum(INTEGRATION_PATTERNS).optional(),
        architectureState: z.enum(ARCHITECTURE_STATES).optional(),
        ...page,
      }),
      annotations,
    },
    guarded(async (args) => {
      const m = await model();
      const appId = args.application ? findRecord(m, "application", args.application).id : undefined;
      const rows = m.interfaces
        .filter(
          (i) =>
            matchesText(args.query, i.name, i.dataFlow, i.protocol, i.description) &&
            (appId === undefined || i.sourceApplicationId === appId || i.targetApplicationId === appId) &&
            equals(args.integrationPattern, i.integrationPattern) &&
            equals(args.architectureState, i.architectureState),
        )
        .map((i) => interfaceView(m, i));
      return result(paginate(rows, args));
    }),
  );

  server.registerTool(
    "get_interface",
    {
      title: "Get interface",
      description:
        "One interface with the three views on it. dataObjects: which business information it carries and which way (for a Synchronous API the source calls, but often gets the data from the target). flows: which flows use it, and for which steps. paths: where it runs per environment, worked out from connections and links to IT assets; certain = false means that nothing says which place answers, because the called application runs in several there, or none is known in that environment and architectureState; a way that is certain in one state only is listed once for each; external = a SaaS. observed: seen = calls were recorded within the last 30 days, configured = only an address is set, not seen = the caller is watched but the call did not show up within the last 30 days (a hint and no proof), not checked = nothing that could have seen it is connected, or it is only planned. lastSeenAt can be older than 30 days: it is the last recorded call. When it is null although evidence lists calls, these are on a part of the way through viaApplication that other interfaces share. undecidedAddresses are called by the same application, but nobody has said what answers there: while there are any, one of them may be this interface. observed.evidence[].foundIn names the environment variables that hold the address; only editors get it. linkId is what update_interface_data_object and delete_record need.",
      inputSchema: z.strictObject({ interface: z.string().min(1).describe("Interface name or id; use the id when several share a name") }),
      annotations,
    },
    guarded(async (args) => {
      const m = await model();
      const db = await ctx.getDb();
      const iface = findRecord(m, "interface", args.interface) as unknown as Interface;
      const names = new Map((await db.select({ id: connections.id, name: connections.name }).from(connections)).map(({ id, name }) => [id, name]));
      return result(interfaceDetail(m, iface, await loadDeployments(m, db), (await loadComparison(m, ctx.principal, db)).interfaces.get(iface.id)!, names));
    }),
  );

  server.registerTool(
    "list_data_objects",
    {
      title: "List data objects",
      description:
        "Business information such as Customer or Invoice with its classification and who has it. leadingApplication holds the copy that counts; leadingApplicationInState = false means that none is recorded or that it does not exist in the chosen landscape. sends and receives: the applications that send it and those that get it. externalRecipients: applications with the hosting model SaaS that get it or pass it on. interfaces: which ones carry it; get_interface tells the details. Use it to answer where personal or confidential data goes.",
      inputSchema: z.strictObject({
        query,
        classification: z.enum(DATA_CLASSIFICATIONS).optional(),
        personalData: z.boolean().optional(),
        application: z.string().optional().describe("Name or id; only what this application leads, sends or receives"),
        external: z.boolean().optional().describe("true = only what goes to a SaaS, false = only what does not"),
        state: z.enum(["as-is", "to-be"]).default("as-is").describe("The current or the target landscape. An interface counts where it and both its applications exist"),
        ...page,
      }),
      annotations,
    },
    guarded(async (args) => {
      const m = await model();
      const appId = args.application ? findRecord(m, "application", args.application).id : undefined;
      const rows = m.dataObjects
        .filter((o) => matchesText(args.query, o.name, o.description, o.owner) && equals(args.classification, o.classification) && equals(args.personalData, o.personalData))
        .filter((o) => appId === undefined || holdersIn(m, o, args.state).some((h) => h.applicationId === appId))
        .map((o) => dataObjectSummary(m, o, args.state))
        .filter((o) => equals(args.external, o.externalRecipients.length > 0));
      return result(paginate(rows, args));
    }),
  );

  server.registerTool(
    "list_flows",
    {
      title: "List flows",
      description:
        "Flows such as Customer books an appointment: named chains of steps over several interfaces, from beginning to end. trigger = what starts it, applications = in the order in which the flow reaches them, those that only pass something on included. classification = the most confidential data object of its steps, personalData = whether one of them is about people, externalRecipients = applications with the hosting model SaaS that get data or pass it on. missingStepCount = steps that do not exist in the chosen landscape. get_flow returns the steps. For where a single data object goes, use list_data_objects.",
      inputSchema: z.strictObject({
        query,
        application: z.string().optional().describe("Name or id; only flows that go through this application"),
        classification: z.enum(DATA_CLASSIFICATIONS).optional().describe("Only flows whose most confidential data has this classification"),
        personalData: z.boolean().optional(),
        external: z.boolean().optional().describe("true = only flows that reach a SaaS, false = only those that do not"),
        state,
        ...page,
      }),
      annotations,
    },
    guarded(async (args) => {
      const m = await model();
      const appName = args.application ? labelOf("application", findRecord(m, "application", args.application)) : undefined;
      const rows = m.flows
        .filter((flow) => matchesText(args.query, flow.name, flow.description, flow.trigger, flow.owner, ...stepNames(m, flow.id)))
        .map((flow) => flowSummary(m, flow, args.state))
        .filter(
          (flow) =>
            (appName === undefined || flow.applications.includes(appName)) &&
            equals<string | null | undefined>(args.classification, flow.classification) &&
            equals(args.personalData, flow.personalData) &&
            equals(args.external, flow.externalRecipients.length > 0),
        );
      return result(paginate(rows, args));
    }),
  );

  server.registerTool(
    "get_flow",
    {
      title: "Get flow",
      description:
        "One flow with its steps in order. number: 3, or 3a and 3b for steps at the same time. from and to follow the data; both are the same when a step happens inside one application, and then interface is null. direction says how the data goes in relation to source and target of the interface. viaApplication only passes it on. observed: whether calls of the interface were recorded, as in get_interface; not seen is a hint and no proof. missingSteps: steps of the flow that do not exist in the chosen landscape, with existsIn = the landscape that has them, or null when none has. id and position are what update_flow_step and delete_record need.",
      inputSchema: z.strictObject({ flow: z.string().min(1).describe("Flow name or id"), state }),
      annotations,
    },
    guarded(async (args) => {
      const m = await model();
      const flow = findRecord(m, "flow", args.flow) as unknown as Flow;
      return result(flowDetail(m, flow, args.state, (await loadComparison(m, ctx.principal, await ctx.getDb())).interfaces));
    }),
  );

  server.registerTool(
    "list_capabilities",
    {
      title: "List business capabilities",
      description:
        "Business capability map: every capability with its place in the tree, the applications that support it directly, the number of applications including everything below it, and the highest risk among them. coverage: gap = no application, overlap = several applications do the same job, single = one or covered further down. Use it to find missing or duplicate support.",
      inputSchema: z.strictObject({
        query,
        state: z.enum(["as-is", "to-be"]).default("as-is").describe("Count the applications of the current or of the target landscape"),
        coverage: z.enum(["gap", "single", "overlap"]).optional(),
        ...page,
      }),
      annotations,
    },
    guarded(async (args) => {
      const m = await model();
      const rows = flatten(capabilityTree(m, args.state))
        .map(({ id, description, applications, applicationCount, worstRisk, coverage }) => ({
          id,
          name: capabilityPath(m.capabilities, id).map((c) => c.name).join(" › "),
          description,
          coverage,
          applicationCount,
          worstRisk,
          applications: applications.map(({ name, supportLevel, risk }) => ({ name, supportLevel, risk })),
        }))
        .filter((c) => matchesText(args.query, c.name, c.description, ...c.applications.map((a) => a.name)) && equals(args.coverage, c.coverage));
      return result(paginate(rows, args));
    }),
  );

  server.registerTool(
    "list_initiatives",
    {
      title: "List initiatives",
      description: "Transformation initiatives with strategy, status, dates, budget and phase progress, ordered by target date.",
      inputSchema: z.strictObject({
        query,
        status: z.enum(INITIATIVE_STATUSES).optional(),
        strategy: z.enum(MIGRATION_STRATEGIES).optional(),
        overdue: z.boolean().optional().describe("true = open and past the target date"),
        ...page,
      }),
      annotations,
    },
    guarded(async (args) => {
      const m = await model();
      const rows = m.initiatives
        .filter(
          (i) =>
            matchesText(args.query, i.name, i.description, i.owner, i.riskNotes) &&
            equals(args.status, i.status) &&
            equals(args.strategy, i.strategy) &&
            equals(args.overdue, isOverdue(m, i)),
        )
        .map((i) => initiativeSummary(m, i));
      return result(paginate(rows, args));
    }),
  );

  server.registerTool(
    "get_initiative",
    {
      title: "Get initiative",
      description: "One initiative with its As-Is to To-Be mappings (items) and phases, including their ids, and the run costs of the mapped applications before and after it with the payback time of the budget. Quote runCosts.payback.explanation and the notes: they say when a cost is missing or run costs rise.",
      inputSchema: z.strictObject({ initiative: z.string().min(1).describe("Initiative name or id") }),
      annotations,
    },
    guarded(async ({ initiative }) => {
      const m = await model();
      return result(initiativeDetail(m, findRecord(m, "initiative", initiative) as unknown as Initiative));
    }),
  );

  server.registerTool(
    "get_eol_report",
    {
      title: "End-of-life report",
      description: "Technologies, assets and applications that are past their end of life or reach it within a horizon, earliest first, with the number of affected applications. date is the end of standard support; extendedSupportEndDate shows when paid support for a technology ends. plan tells whether an open initiative replaces the entry before all support ends, uncoveredApplications which applications no initiative moves away in time. Call get_technology or get_asset for the affected applications and their criticality.",
      inputSchema: z.strictObject({
        months: z.number().int().min(1).max(120).default(12).describe("Look ahead this many months"),
        kind: z.enum(["technology", "asset", "application"]).optional(),
        includePast: z.boolean().default(true).describe("Include dates that have already passed"),
        inUseOnly: z.boolean().default(true).describe("Leave out technologies and assets that no operational application (lifecycleStatus Active or Phase-Out, not Planned) depends on"),
        ...page,
      }),
      annotations,
    },
    guarded(async (args) => {
      const m = await model();
      const until = addMonths(m.today, args.months);
      const rows = listEolEntries(m).filter(
        (e) => e.date <= until && (args.includePast || e.date >= m.today) && equals(args.kind, e.kind) && (!args.inUseOnly || eolInUse(e)),
      );
      const gapOf = eolGapFinder(m);
      const extended = new Map(m.technologies.map((t) => [t.id, t.extendedSupportEndDate]));
      const { items, ...paging } = paginate(rows, args);
      return result({ today: m.today, until, ...paging, items: items.map((e) => {
          const { plan, uncovered } = gapOf(e);
          return { ...e, ...(e.kind === "technology" ? { extendedSupportEndDate: extended.get(e.id) ?? null } : {}), plan: planText(plan), initiative: plan.initiative?.name ?? null, uncoveredApplications: uncovered.map((a) => a.name) };
        }),
      });
    }),
  );

  server.registerTool(
    "get_risk_report",
    {
      title: "Risk report",
      description:
        "Operational applications (lifecycleStatus Active or Phase-Out, not Planned; use list_applications for those) with risk findings, highest score first, including the reason for every finding. Score = severity weights (critical 10, high 5, medium 2, low 1) times criticality (Tier 1 = 3, Tier 2 = 2, Tier 3 = 1).",
      inputSchema: z.strictObject({
        minLevel: z.enum(["critical", "high", "medium", "low"]).default("low").describe("Only applications at this risk level or worse"),
        businessDomain: domain,
        ...page,
        limit: page.limit.default(20), // every finding is spelled out, so rows are long
      }),
      annotations,
    },
    guarded(async (args) => {
      const m = await model();
      assertDomain(m, args.businessDomain);
      const { today, radar } = buildDashboard(m);
      const rows = radar.filter((r) => SEVERITY_ORDER[r.level] >= SEVERITY_ORDER[args.minLevel] && same(args.businessDomain, r.businessDomain));
      const levels = Object.fromEntries(RISK_LEVELS.slice(0, 4).map((level) => [level, rows.filter((r) => r.level === level).length]));
      return result({ today, levels, ...paginate(rows, args) });
    }),
  );

  const start = z.string().min(1).optional();
  server.registerTool(
    "analyze_impact",
    {
      title: "Impact analysis",
      description:
        "What breaks when an application, IT asset or technology goes away: every application that depends on it, directly or through others, nearest and most critical first. distance is the number of steps; path names the interfaces, platforms, hosting links and entry points (such as a CDN in front of an application) on the way. certain = false means that a step only may be a dependency. flows: certain = true are the flows that stop, because a step needs what goes away or an application that goes down with its technology or its asset in production; certain = false are those that only need an application that is affected in another way, or may be, and that may go on, so do not report them as stopped. step = the step that says best why, application = what this step needs. Give exactly one of application, asset and technology.",
      inputSchema: z.strictObject({
        application: start.describe("Application name or id"),
        asset: start.describe("Asset name or id"),
        technology: start.describe('Name with version, e.g. "PostgreSQL 17", or id'),
        architectureState: z.enum(LANDSCAPES).optional().describe("Landscape to analyse. By default As-Is, or To-Be for an application that exists only there"),
        ...page,
      }),
      annotations,
    },
    guarded(async (args) => {
      const [type, ...others] = IMPACT_STARTS.filter((key) => args[key]);
      if (!type || others.length) throw new ApiError(422, "Give exactly one of application, asset and technology");
      const m = await model();
      const { affected, ...report } = impactReport(withFoundEnvironments(m, await loadContextDeployments(ctx, m)), { type, id: String(findRecord(m, type, args[type]!).id) }, args.architectureState);
      return result({ ...report, ...paginate(affected, args) });
    }),
  );

  server.registerTool(
    "compare_states",
    {
      title: "Compare As-Is and To-Be",
      description: `What changes between the current and the target landscape: introduced, decommissioned and modified applications with the open initiatives behind each one (retired applications are already gone and left out), and the number of interfaces that change. An empty initiatives list means that no open initiative delivers the change. For the interfaces call list_interfaces with architectureState To-Be (new) or As-Is (removed). ${DELTA_HELP}.`,
      inputSchema: z.strictObject({ businessDomain: domain }),
      annotations,
    },
    guarded(async ({ businessDomain }) => {
      const m = await model();
      assertDomain(m, businessDomain);
      const scope = m.applications.filter((a) => a.lifecycleStatus !== "Retired" && same(businessDomain, a.businessDomain));
      const scopeIds = new Set(scope.map((a) => a.id));
      const interfaces = m.interfaces.filter((i) => scopeIds.has(i.sourceApplicationId) || scopeIds.has(i.targetApplicationId));
      const applications = (delta: (typeof DELTAS)[number]) =>
        scope
          .filter((a) => m.deltas.get(a.id) === delta)
          .map((a) => ({ id: a.id, name: a.name, businessDomain: a.businessDomain, lifecycleStatus: a.lifecycleStatus, initiatives: openInitiatives(m, a.id, delta) }));
      const flows = (delta: (typeof DELTAS)[number]) => interfaces.filter((i) => interfaceDelta(i) === delta).length;
      const unchanged = scope.filter((a) => m.deltas.get(a.id) === "unchanged").length;
      return result({
        applications: { new: applications("new"), removed: applications("removed"), modified: applications("modified"), unchangedCount: unchanged },
        interfaceCounts: { new: flows("new"), removed: flows("removed"), unchanged: flows("unchanged") },
      });
    }),
  );
}

/**
 * Names of the open initiatives behind a change. Replacing a technology explains
 * why an application is modified, but not why it is introduced or decommissioned.
 */
const openInitiatives = (m: LoadedModel, applicationId: string, delta: (typeof DELTAS)[number]) =>
  initiativesFor(m, applicationId)
    .filter((i) => i.status !== "Completed" && (i.via === "application" || delta === "modified"))
    .map((i) => i.name);
