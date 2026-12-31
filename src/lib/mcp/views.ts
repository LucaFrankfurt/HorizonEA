import type { Row } from "../api/records";
import { capabilityPath } from "../capabilities";
import { planText } from "../eol-plan";
import { REFERENCES, RESOURCES, type ResourceKey } from "../api/resources";
import { annualCost } from "../costs";
import { carriedObjects, externalRecipients, holdersOf } from "../data-flows";
import { buildDashboard } from "../data/dashboard";
import type { LoadedModel } from "../data/portfolio";
import type { Application, Asset, DataObject, Flow, Initiative, Interface, Technology } from "../db/schema";
import { interfaceDelta, TRANSFORMING_STRATEGIES, visibleInMode } from "../delta";
import { factsOf, flowsThrough, modelIn, stagesOf, type FlowStepView } from "../flows";
import type { InterfaceEvidence } from "../observed";
import { eolStatus, techLabel } from "../risk";
import { pathsOf, type Deployment } from "../runtime";
import { applicationsOn, placesOn, runtimeOf, type Place } from "../runtime-view";
import { applicationCostView, initiativeCostView, portfolioCostView } from "./cost-views";
import { labelOf, rowsOf } from "./lookup";

/**
 * JSON shapes returned to MCP clients. List rows stay compact, detail views
 * carry the ids of every linked record so it can be updated or deleted.
 */
const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));

export function paginate<T>(items: T[], { limit, offset }: { limit: number; offset: number }) {
  const page = items.slice(offset, offset + limit);
  const next = offset + page.length;
  return { total: items.length, offset, returned: page.length, nextOffset: next < items.length ? next : null, items: page };
}

/** A stored row without timestamps, with a readable name next to every reference id. */
export function recordView(model: LoadedModel, key: ResourceKey, row: Row): Row {
  const out: Row = { id: row.id };
  for (const field of Object.keys(RESOURCES[key].schema.shape)) {
    const reference = REFERENCES[key]?.find((r) => r.field === field);
    if (reference) {
      const target = row[field] ? rowsOf(model, reference.target).find((r) => r.id === row[field]) : undefined;
      out[reference.label] = target ? labelOf(reference.target, target) : null;
    }
    out[field] = row[field];
  }
  return out;
}

/** The overview behind get_portfolio_summary and the dashboard resource. */
export function portfolioSummary(model: LoadedModel) {
  const { today, kpis, distributions, radar, upcomingEol, runCosts } = buildDashboard(model);
  const businessDomains: Record<string, number> = {};
  for (const app of model.applications) businessDomains[app.businessDomain] = (businessDomains[app.businessDomain] ?? 0) + 1;
  return {
    today,
    kpis,
    distributions: { ...distributions, businessDomains },
    runCosts: portfolioCostView(runCosts),
    topRisks: radar.slice(0, 10).map(({ id, name, businessDomain, criticality, level, score }) => ({ id, name, businessDomain, criticality, level, score })),
    nextEol: upcomingEol.slice(0, 10),
  };
}

const technologyEol = (tech: Technology, today: string) => eolStatus(tech.eolDate, today, tech.extendedSupportEndDate);

export function applicationSummary(model: LoadedModel, app: Application) {
  const risk = model.risks.get(app.id);
  return {
    id: app.id,
    name: app.name,
    businessDomain: app.businessDomain,
    criticality: app.criticality,
    owner: app.owner,
    lifecycleStatus: app.lifecycleStatus,
    architectureState: app.architectureState,
    delta: model.deltas.get(app.id),
    hostingModel: app.hostingModel,
    plannedEolDate: app.plannedEolDate,
    annualCost: annualCost(model.applicationCosts.filter((c) => c.applicationId === app.id), model.today),
    riskLevel: risk?.level ?? "none",
    riskScore: risk?.score ?? 0,
  };
}

/** Where an application runs, for either end of the link. `linkId` is null for what only a connection knows; more than one entry about a place is the exception. */
const placeView = ({ furtherLinkIds, environment, role, addresses, proxy, entry, state, found }: Place) => ({
  ...(furtherLinkIds && { furtherLinkIds }),
  environment,
  role,
  addresses,
  proxy,
  entryApplication: entry?.name ?? null,
  architectureState: state,
  source: found ? "connection" : "entered",
});

export function applicationDetail(model: LoadedModel, app: Application, deployments: Deployment[]) {
  const technologies = byId(model.technologies);
  const assets = byId(model.assets);
  const applications = byId(model.applications);
  const carried = carriedObjects(model);
  const risk = model.risks.get(app.id);
  const runtime = runtimeOf(model, deployments, app.id);
  return {
    ...recordView(model, "application", app),
    delta: model.deltas.get(app.id),
    risk: {
      level: risk?.level ?? "none",
      score: risk?.score ?? 0,
      findings: (risk?.findings ?? []).map(({ severity, message, date, plan }) => ({
        severity,
        message,
        date: date ?? null,
        ...(plan ? { plan: { ...(plan.technology ? { technology: planText(plan.technology) } : {}), application: planText(plan.application) } } : {}),
      })),
    },
    technologies: model.applicationTechnologies
      .filter((link) => link.applicationId === app.id)
      .map((link) => {
        const tech = technologies.get(link.technologyId)!;
        return {
          linkId: link.id,
          id: tech.id,
          name: techLabel(tech),
          category: tech.category,
          usage: link.usage,
          eolDate: tech.eolDate,
          eolStatus: technologyEol(tech, model.today),
          standardizationStatus: tech.standardizationStatus,
        };
      }),
    assets: runtime
      .flatMap((r) => r.places)
      .map((place) => ({
        linkId: place.linkId,
        id: place.asset?.id ?? null,
        name: place.asset?.name ?? null,
        assetType: place.asset?.assetType ?? null,
        location: place.asset?.location ?? null,
        eolDate: assets.get(place.asset?.id ?? "")?.eolDate ?? null,
        ...placeView(place),
      })),
    capabilities: model.applicationCapabilities
      .filter((link) => link.applicationId === app.id)
      .map((link) => ({
        linkId: link.id,
        id: link.capabilityId,
        name: capabilityPath(model.capabilities, link.capabilityId).map((c) => c.name).join(" › "),
        supportLevel: link.supportLevel,
        notes: link.notes,
      })),
    interfaces: model.interfaces
      .filter((i) => i.sourceApplicationId === app.id || i.targetApplicationId === app.id)
      .map((i) => {
        const outbound = i.sourceApplicationId === app.id;
        const partner = applications.get(outbound ? i.targetApplicationId : i.sourceApplicationId);
        return {
          id: i.id,
          name: i.name,
          flow: outbound ? "outbound" : "inbound",
          partner: partner?.name ?? null,
          partnerId: partner?.id ?? null,
          dataFlow: i.dataFlow,
          dataObjects: carried.get(i.id) ?? [],
          protocol: i.protocol,
          integrationPattern: i.integrationPattern,
          viaApplication: applications.get(i.viaApplicationId ?? "")?.name ?? null,
          direction: i.direction,
          architectureState: i.architectureState,
          partnerRunsOn: runtime.flatMap(({ environment, otherEnds }) =>
            otherEnds
              .filter((end) => end.interfaceId === i.id)
              .flatMap((end) => end.places.map(({ asset, addresses, state }) => ({ environment, asset: asset?.name ?? null, addresses, architectureState: state }))),
          ),
        };
      }),
    flows: flowParts(model, { applicationId: app.id }),
    runCosts: applicationCostView(model, app),
    initiatives: initiativesFor(model, app.id),
  };
}

/**
 * Initiatives behind an application, with the reason in `via`: they map the
 * application itself, or they are open and replace a technology it uses. These
 * are the rules by which `modifiedApplicationIds` marks it as modified.
 */
export function initiativesFor(model: LoadedModel, applicationId: string) {
  const technologies = byId(model.technologies);
  const used = new Set(model.applicationTechnologies.filter((l) => l.applicationId === applicationId).map((l) => l.technologyId));
  return model.initiatives.flatMap(({ id, name, strategy, status, targetDate }) => {
    const items = model.initiativeItems.filter((item) => item.initiativeId === id);
    const direct = items.some((item) => item.sourceApplicationId === applicationId || item.targetApplicationId === applicationId);
    const replaced =
      status !== "Completed" && TRANSFORMING_STRATEGIES.has(strategy)
        ? items.flatMap((item) => (item.sourceTechnologyId && used.has(item.sourceTechnologyId) ? [techLabel(technologies.get(item.sourceTechnologyId)!)] : []))
        : [];
    if (!direct && !replaced.length) return [];
    return [{ id, name, strategy, status, targetDate, via: direct ? "application" : `technology ${[...new Set(replaced)].join(", ")}` }];
  });
}

function initiativesTouching(model: LoadedModel, matches: (item: LoadedModel["initiativeItems"][number]) => boolean) {
  const ids = new Set(model.initiativeItems.filter(matches).map((item) => item.initiativeId));
  return model.initiatives.filter((i) => ids.has(i.id)).map(({ id, name, strategy, status, targetDate }) => ({ id, name, strategy, status, targetDate }));
}

/** Applications that use a technology directly or through the platform of an asset they run on. */
function applicationsUsing(model: LoadedModel, technologyId: string) {
  const usage = new Map<string, string[]>();
  // On the same asset in several environments is still one reason.
  const add = (applicationId: string, via: string) => usage.set(applicationId, [...new Set([...(usage.get(applicationId) ?? []), via])]);
  for (const link of model.applicationTechnologies) if (link.technologyId === technologyId) add(link.applicationId, link.usage ?? "direct use");
  const hosts = new Map(model.assets.filter((a) => a.operatingSystemId === technologyId).map((a) => [a.id, a.name]));
  for (const link of model.applicationAssets) if (hosts.has(link.assetId)) add(link.applicationId, `platform of ${hosts.get(link.assetId)}`);
  return usage;
}

export function technologySummary(model: LoadedModel, tech: Technology) {
  return {
    id: tech.id,
    name: techLabel(tech),
    category: tech.category,
    vendor: tech.vendor,
    eolDate: tech.eolDate,
    extendedSupportEndDate: tech.extendedSupportEndDate,
    eolStatus: technologyEol(tech, model.today),
    standardizationStatus: tech.standardizationStatus,
    applicationCount: applicationsUsing(model, tech.id).size,
  };
}

export function technologyDetail(model: LoadedModel, tech: Technology) {
  const usage = applicationsUsing(model, tech.id);
  const links = new Map(model.applicationTechnologies.filter((l) => l.technologyId === tech.id).map((l) => [l.applicationId, l.id]));
  return {
    ...recordView(model, "technology", tech),
    eolStatus: technologyEol(tech, model.today),
    applications: model.applications
      .filter((app) => usage.has(app.id))
      .map((app) => ({
        linkId: links.get(app.id) ?? null,
        id: app.id,
        name: app.name,
        businessDomain: app.businessDomain,
        criticality: app.criticality,
        lifecycleStatus: app.lifecycleStatus,
        usage: usage.get(app.id),
      })),
    assets: model.assets.filter((a) => a.operatingSystemId === tech.id).map(({ id, name, environment }) => ({ id, name, environment })),
    initiatives: initiativesTouching(model, (item) => item.sourceTechnologyId === tech.id || item.targetTechnologyId === tech.id),
  };
}

export function assetSummary(model: LoadedModel, asset: Asset, deployments: Deployment[]) {
  const platform = asset.operatingSystemId ? model.technologies.find((t) => t.id === asset.operatingSystemId) : undefined;
  return {
    id: asset.id,
    name: asset.name,
    assetType: asset.assetType,
    environment: asset.environment,
    location: asset.location,
    owner: asset.owner,
    operatingSystem: platform ? techLabel(platform) : null,
    operatingSystemEolStatus: platform ? technologyEol(platform, model.today) : null,
    eolDate: asset.eolDate,
    eolStatus: eolStatus(asset.eolDate, model.today),
    applicationCount: applicationsOn(deployments, asset.id).size,
  };
}

export function assetDetail(model: LoadedModel, asset: Asset, deployments: Deployment[]) {
  const applications = byId(model.applications);
  return {
    ...recordView(model, "asset", asset),
    ...assetSummary(model, asset, deployments),
    applications: placesOn(model, deployments, asset.id).map((place) => {
      const app = applications.get(place.application.id)!;
      return { linkId: place.linkId, id: app.id, name: app.name, criticality: app.criticality, lifecycleStatus: app.lifecycleStatus, ...placeView(place) };
    }),
  };
}

export const interfaceView = (model: LoadedModel, iface: Interface) => ({
  ...recordView(model, "interface", iface as unknown as Row),
  delta: interfaceDelta(iface),
});

/** How an interface runs. A planned move is a path of its own, with the architectureState To-Be. */
function runtimePaths(model: LoadedModel, iface: Interface, deployments: Deployment[]) {
  const applications = byId(model.applications);
  const assets = byId(model.assets);
  const nameOf = (id: string | null) => (id ? (applications.get(id)?.name ?? null) : null);
  const place = (applicationId: string, deployment: Deployment | null) => {
    const asset = deployment?.assetId ? assets.get(deployment.assetId) : undefined;
    return {
      application: nameOf(applicationId),
      external: applications.get(applicationId)?.hostingModel === "SaaS",
      asset: asset?.name ?? null,
      location: asset?.location ?? null,
      addresses: deployment?.addresses ?? [],
      proxy: deployment?.proxy ?? null,
      entryApplication: nameOf(deployment?.entryApplicationId ?? null),
    };
  };
  return pathsOf({ interfaces: [iface] }, deployments).map(({ state, environment, certain, from, viaApplicationId, to }) => ({
    architectureState: state,
    environment,
    certain,
    from: place(iface.sourceApplicationId, from),
    viaApplication: nameOf(viaApplicationId),
    to: place(iface.targetApplicationId, to),
  }));
}

export function interfaceDetail(model: LoadedModel, iface: Interface, deployments: Deployment[], evidence: InterfaceEvidence, connectionNames: Map<string, string>) {
  const notes = new Map(model.interfaceDataObjects.map((link) => [link.id, link.notes]));
  return {
    ...interfaceView(model, iface),
    dataObjects: (carriedObjects(model).get(iface.id) ?? []).map((object) => ({ ...object, notes: notes.get(object.linkId) })),
    flows: flowParts(model, { interfaceId: iface.id }),
    paths: runtimePaths(model, iface, deployments),
    observed: {
      status: evidence.status,
      callsPerDay: evidence.calls,
      lastSeenAt: evidence.lastSeenAt,
      undecidedAddresses: evidence.undecided,
      evidence: evidence.flows.map(({ connectionId, from, to, evidence: kind, protocol, detail, calls, lastSeenAt }) => ({
        connection: connectionNames.get(connectionId) ?? null,
        evidence: kind,
        from: from.name,
        to: to.name,
        protocol,
        foundIn: detail,
        callsPerDay: calls,
        lastSeenAt,
      })),
    },
  };
}

/** The flows that go through an interface or an application, with the steps that do. */
const flowParts = (model: LoadedModel, through: Parameters<typeof flowsThrough>[1]) =>
  flowsThrough(model, through).map(({ flow, steps }) => ({ id: flow.id, name: flow.name, steps: steps.map((step) => step.name) }));

type LandscapeState = "as-is" | "to-be";

/** The steps a flow has in one landscape, those that do not exist there, and what it touches. */
function flowIn(model: LoadedModel, flow: Flow, state: LandscapeState) {
  const { stages, missing } = stagesOf(modelIn(model, state), flow.id);
  const { applicationIds, dataObjectIds, externalIds, ...facts } = factsOf(stages, model);
  const applications = byId(model.applications);
  const nameOf = (id: string) => applications.get(id)!.name;
  return { steps: stages.flat(), missing, dataObjectIds, facts: { applications: applicationIds.map(nameOf), ...facts, externalRecipients: externalIds.map(nameOf) } };
}

/** A row of the list, without the steps. */
export function flowSummary(model: LoadedModel, flow: Flow, state: LandscapeState) {
  const { steps, missing, facts } = flowIn(model, flow, state);
  return { id: flow.id, name: flow.name, trigger: flow.trigger, ...facts, stepCount: steps.length, missingStepCount: missing.length };
}

export function flowDetail(model: LoadedModel, flow: Flow, state: LandscapeState, observed: Map<string, InterfaceEvidence>) {
  const { steps, missing, dataObjectIds, facts } = flowIn(model, flow, state);
  const [applications, interfaces, objects] = [byId(model.applications), byId(model.interfaces), byId(model.dataObjects)];
  const nameOf = (id: string | null) => (id ? applications.get(id)!.name : null);
  const stepView = ({ step, from, to, via }: Omit<FlowStepView, "number">) => {
    const object = objects.get(step.dataObjectId ?? "");
    return {
      id: step.id,
      position: step.position,
      name: step.name,
      from: nameOf(from),
      to: nameOf(to),
      viaApplication: nameOf(via),
      interface: interfaces.get(step.interfaceId ?? "")?.name ?? null,
      interfaceId: step.interfaceId,
      direction: step.direction,
      dataObject: object ? { id: object.id, name: object.name, classification: object.classification, personalData: object.personalData } : null,
      notes: step.notes,
    };
  };
  const elsewhere = new Set(stagesOf(modelIn(model, state === "as-is" ? "to-be" : "as-is"), flow.id).stages.flatMap((stage) => stage.map(({ step }) => step.id)));
  const gone = new Set(missing.map(({ id }) => id));
  return {
    ...recordView(model, "flow", flow as unknown as Row),
    state,
    ...facts,
    dataObjects: dataObjectIds.map((id) => objects.get(id)!.name),
    steps: steps.map((view) => ({ number: view.number, ...stepView(view), observed: view.step.interfaceId ? (observed.get(view.step.interfaceId)?.status ?? null) : null })),
    missingSteps: stagesOf(model, flow.id)
      .stages.flat()
      .filter(({ step }) => gone.has(step.id))
      .map((view) => ({ ...stepView(view), existsIn: elsewhere.has(view.step.id) ? (state === "as-is" ? "to-be" : "as-is") : null })),
  };
}

/** Who has a data object in one landscape. */
export function holdersIn(model: LoadedModel, object: DataObject, state: LandscapeState) {
  const exists = ({ architectureState }: Pick<Interface, "architectureState">) => visibleInMode(architectureState, state);
  return holdersOf({ ...model, applications: model.applications.filter(exists), interfaces: model.interfaces.filter(exists) }, object.id);
}

/** A row of the list: names only, because a data object in the middle of the landscape has many holders and interfaces. */
export function dataObjectSummary(model: LoadedModel, object: DataObject, state: LandscapeState) {
  const applications = byId(model.applications);
  const nameOf = (id: string) => applications.get(id)!.name;
  const holders = holdersIn(model, object, state);
  const interfaces = model.interfaces.filter((i) => visibleInMode(i.architectureState, state));
  const carriers = new Set(model.interfaceDataObjects.filter((link) => link.dataObjectId === object.id).map((link) => link.interfaceId));
  return {
    ...recordView(model, "dataObject", object as unknown as Row),
    leadingApplicationInState: holders.some((h) => h.leading),
    sends: holders.filter((h) => h.sends).map((h) => nameOf(h.applicationId)),
    receives: holders.filter((h) => h.receives).map((h) => nameOf(h.applicationId)),
    externalRecipients: [...externalRecipients({ ...model, interfaces }, object.id).keys()].map(nameOf),
    interfaces: interfaces.filter((i) => carriers.has(i.id)).map((i) => i.name),
  };
}

export function initiativeSummary(model: LoadedModel, initiative: Initiative) {
  const phases = model.initiativePhases.filter((p) => p.initiativeId === initiative.id);
  return {
    id: initiative.id,
    name: initiative.name,
    strategy: initiative.strategy,
    status: initiative.status,
    owner: initiative.owner,
    startDate: initiative.startDate,
    targetDate: initiative.targetDate,
    overdue: isOverdue(model, initiative),
    budget: initiative.budget,
    effortPersonDays: initiative.effortPersonDays,
    riskLevel: initiative.riskLevel,
    phases: { completed: phases.filter((p) => p.status === "Completed").length, total: phases.length },
  };
}

export const isOverdue = (model: LoadedModel, initiative: Initiative) =>
  initiative.status !== "Completed" && !!initiative.targetDate && initiative.targetDate < model.today;

export function initiativeDetail(model: LoadedModel, initiative: Initiative) {
  return {
    ...recordView(model, "initiative", initiative as unknown as Row),
    overdue: isOverdue(model, initiative),
    items: model.initiativeItems
      .filter((item) => item.initiativeId === initiative.id)
      .map((item) => {
        const { id, kind, sourceApplication, targetApplication, sourceTechnology, targetTechnology, notes } = recordView(model, "initiativeItem", item);
        return { id, kind, source: sourceApplication ?? sourceTechnology, target: targetApplication ?? targetTechnology, notes };
      }),
    phases: model.initiativePhases
      .filter((p) => p.initiativeId === initiative.id)
      .map(({ id, name, startDate, endDate, status, sortOrder }) => ({ id, name, startDate, endDate, status, sortOrder })),
    runCosts: initiativeCostView(model, initiative),
  };
}
