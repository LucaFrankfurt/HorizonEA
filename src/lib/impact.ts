import type { ApplicationAsset, ApplicationTechnology, Asset, Flow, FlowStep, Interface } from "./db/schema";
import type { ViewMode } from "./delta";
import type { ArchitectureState, IntegrationPattern } from "./domain";
import type { LoadedModel } from "./data/portfolio";
import { modelIn, stagesOf } from "./flows";
import { techLabel } from "./risk";
import { callable, foundIn, isFoundLink, servesOf, type Deployment } from "./runtime";

/**
 * "What breaks if this goes away?" – follows the dependencies from an
 * application, asset or technology over any number of steps. Pure functions
 * over the loaded model, also used in the browser by the landscape map.
 *
 * An interface has a source and a target. What that says about dependence is
 * decided by its integration pattern:
 *
 * | Pattern                | Source → target      | Who depends on whom                                    |
 * | ---------------------- | -------------------- | ------------------------------------------------------ |
 * | Synchronous API        | caller → called      | The caller: it waits for an answer.                    |
 * | Asynchronous Messaging | sender → receiver    | The receiver: nothing arrives any more. The sender     |
 * | Event Streaming        | producer → consumer  | goes on; its messages, events and files wait.          |
 * | File Transfer          | sender → receiver    |                                                        |
 * | ETL / Batch            | origin → destination |                                                        |
 * | Database Integration   | owner → reader       | The reader. The owner only may: both work on the same  |
 * |                        |                      | database, but what the reader does there is not known. |
 *
 * A bidirectional interface makes both sides depend on each other. An
 * application the data is passed on by, e.g. a message broker, breaks the
 * interface for whoever depends on it.
 *
 * What an application needs besides its interfaces:
 *
 * | Goes away                   | The application is affected                              |
 * | --------------------------- | -------------------------------------------------------- |
 * | A technology it uses        | Yes                                                      |
 * | An asset it runs on         | Yes, if it runs there in production; otherwise possibly. |
 * |                             | The environment is that of the link, or of the asset; of |
 * |                             | a link by a connection the one it has found there.       |
 * | An application in front of  | Yes, if every place in production is reached through it; |
 * | it, e.g. a CDN              | otherwise possibly. Places that only keep data or pass   |
 * |                             | calls on count as long as nothing better is known.       |
 *
 * An asset depends on its platform. A link of the current or of the target
 * landscape only counts there.
 *
 * A step of a named flow needs the applications at either end, the one in
 * between, and the one it happens in. What that says about the flow:
 *
 * | A step needs                                            | The flow is affected |
 * | ------------------------------------------------------- | -------------------- |
 * | The application that goes away                          | Yes: it stops.       |
 * | An application that goes down with the technology it    | Yes: it stops.       |
 * | uses or the asset it runs on in production              |                      |
 * | Another affected application, e.g. one that calls what  | Possibly: it goes on |
 * | goes away, or is reached through it, and every one that | with the rest.       |
 * | itself only possibly is affected                        |                      |
 */
type Dependence = "yes" | "maybe" | "no";

const DEPENDENCE: Record<IntegrationPattern, { source: Dependence; target: Dependence }> = {
  "Synchronous API": { source: "yes", target: "no" },
  "Asynchronous Messaging": { source: "no", target: "yes" },
  "Event Streaming": { source: "no", target: "yes" },
  "File Transfer": { source: "no", target: "yes" },
  "ETL / Batch": { source: "no", target: "yes" },
  "Database Integration": { source: "maybe", target: "yes" },
};

/** The current and the target landscape are analysed on their own: a path through both would never exist. */
export type Landscape = Exclude<ArchitectureState, "Both">;
export const LANDSCAPES = ["As-Is", "To-Be"] as const;

export const IMPACT_STARTS = ["application", "asset", "technology"] as const;
export interface ImpactStart {
  type: (typeof IMPACT_STARTS)[number];
  id: string;
}

export interface ImpactStep {
  /** interface; usage of a technology; platform of an asset; hosting of an application on an asset; entry to an application through the one in front of it. */
  via: "interface" | "usage" | "platform" | "hosting" | "entry";
  /** Interface, link or asset behind the step. */
  id: string;
  /** Name of the interface, or what the technology or asset is used for. */
  name: string | null;
  integrationPattern: IntegrationPattern | null;
  certain: boolean;
  /** What the step reaches. */
  to: { type: "application" | "asset"; id: string; name: string };
}

interface ImpactApplication {
  id: string;
  name: string;
  businessDomain: string;
  criticality: string;
  lifecycleStatus: string;
  architectureState: ArchitectureState;
}

/** The part of the portfolio the analysis reads. */
export interface ImpactModel {
  applications: ImpactApplication[];
  interfaces: Pick<Interface, "id" | "name" | "sourceApplicationId" | "targetApplicationId" | "viaApplicationId" | "integrationPattern" | "direction" | "architectureState">[];
  assets?: (Pick<Asset, "id" | "name" | "environment"> & Partial<Pick<Asset, "assetType" | "operatingSystemId">>)[];
  applicationTechnologies?: Pick<ApplicationTechnology, "id" | "applicationId" | "technologyId" | "usage">[];
  applicationAssets?: Pick<ApplicationAsset, "id" | "applicationId" | "assetId" | "role" | "environment" | "entryApplicationId" | "architectureState">[];
  flows?: Pick<Flow, "id" | "name">[];
  flowSteps?: FlowStep[];
}

export interface AffectedApplication extends Omit<ImpactApplication, "architectureState"> {
  /** Number of steps on the path. */
  distance: number;
  /** False when a step on the path only may be a dependency. */
  certain: boolean;
  /** Shortest path from the start; a certain one if there is any. */
  path: ImpactStep[];
}

/** A named flow that stops, or may. */
export interface AffectedFlow {
  id: string;
  name: string;
  /** True when a step needs the start itself or what goes down with it; false when one only needs an application that is affected otherwise. */
  certain: boolean;
  /** The step that says best why: one that stops if there is any, else one that needs an application which surely is affected, and of those the one nearest to the start. */
  step: { id: string; number: string; name: string };
  /** What that step needs. */
  application: { id: string; name: string };
}

/**
 * What a connection links has no environment of its own. This takes over the one
 * in which the application was found on that asset, production before the others,
 * so that the analysis says the same as the pages.
 */
export function withFoundEnvironments<M extends Required<Pick<ImpactModel, "applicationAssets">>>(model: M, deployments: Deployment[]): M {
  const found = foundIn(deployments);
  return { ...model, applicationAssets: model.applicationAssets.map((link) => (link.environment || !isFoundLink(link) ? link : { ...link, environment: found(link) })) };
}

const keyOf = ({ type, id }: { type: string; id: string }) => `${type}:${id}`;
const existsIn = (state: ArchitectureState, landscape: Landscape) => state === "Both" || state === landscape;

/** Every step from something to what depends on it directly. */
function dependencySteps(model: ImpactModel, start: ImpactStart, landscape: Landscape) {
  const steps = new Map<string, ImpactStep[]>();
  const add = (from: ImpactStart, step: ImpactStep) => {
    const known = steps.get(keyOf(from));
    if (known) known.push(step);
    else steps.set(keyOf(from), [step]);
  };

  // Retired applications are switched off: nothing can break them and they pass nothing on.
  // As a start they still show who has an interface to them.
  const running = new Map(
    model.applications
      .filter((a) => existsIn(a.architectureState, landscape) && (a.lifecycleStatus !== "Retired" || a.id === start.id))
      .map((a) => [a.id, { type: "application" as const, id: a.id, name: a.name }]),
  );
  const assets = new Map((model.assets ?? []).map((a) => [a.id, a]));

  for (const { id, name, sourceApplicationId, targetApplicationId, viaApplicationId, integrationPattern, direction, architectureState } of model.interfaces) {
    const source = running.get(sourceApplicationId);
    const target = running.get(targetApplicationId);
    if (!source || !target || !existsIn(architectureState, landscape)) continue;
    const depends = direction === "Bidirectional" ? { source: "yes", target: "yes" } : DEPENDENCE[integrationPattern];
    const step = { via: "interface" as const, id, name, integrationPattern };
    const between = running.get(viaApplicationId ?? "");
    for (const [end, other, dependence] of [[source, target, depends.source], [target, source, depends.target]] as const) {
      if (dependence === "no") continue;
      for (const from of between ? [other, between] : [other]) add(from, { ...step, certain: dependence === "yes", to: end });
    }
  }
  for (const { id, applicationId, technologyId, usage } of model.applicationTechnologies ?? []) {
    const to = running.get(applicationId);
    if (to) add({ type: "technology", id: technologyId }, { via: "usage", id, name: usage, integrationPattern: null, certain: true, to });
  }
  for (const { id, name, operatingSystemId } of assets.values()) {
    if (operatingSystemId) add({ type: "technology", id: operatingSystemId }, { via: "platform", id, name: null, integrationPattern: null, certain: true, to: { type: "asset", id, name } });
  }

  const places = (model.applicationAssets ?? [])
    .filter((link) => running.has(link.applicationId) && existsIn(link.architectureState, landscape))
    .map((link) => ({ ...link, inProduction: (link.environment ?? assets.get(link.assetId)?.environment) === "Prod", serves: servesOf(link, assets.get(link.assetId)) }));
  for (const { id, applicationId, assetId, role, inProduction } of places) {
    add({ type: "asset", id: assetId }, { via: "hosting", id, name: isFoundLink({ role }) ? null : role, integrationPattern: null, certain: inProduction, to: running.get(applicationId)! });
  }
  const production = new Map<string, typeof places>();
  for (const place of places) if (place.inProduction) production.set(place.applicationId, [...(production.get(place.applicationId) ?? []), place]);
  for (const { id, applicationId, entryApplicationId } of places) {
    const entry = running.get(entryApplicationId ?? "");
    /** Where calls from outside arrive. */
    const reached = callable(production.get(applicationId) ?? []);
    const certain = reached.length > 0 && reached.every((place) => place.entryApplicationId === entryApplicationId);
    if (entry) add(entry, { via: "entry", id, name: null, integrationPattern: null, certain, to: running.get(applicationId)! });
  }
  return steps;
}

/** Breadth first, so the first path to reach something is a shortest one, and cycles end. */
function shortestPaths(steps: Map<string, ImpactStep[]>, start: string) {
  const paths = new Map<string, ImpactStep[]>([[start, []]]);
  for (const [from, path] of paths) {
    for (const step of steps.get(from) ?? []) {
      if (!paths.has(keyOf(step.to))) paths.set(keyOf(step.to), [...path, step]);
    }
  }
  return paths;
}

const byUrgency = (a: AffectedApplication, b: AffectedApplication) =>
  a.distance - b.distance || a.criticality.localeCompare(b.criticality) || Number(b.certain) - Number(a.certain) || a.name.localeCompare(b.name);

/** Every application that is affected when `start` goes away, the nearest and most critical first. */
export function analyzeImpact(model: ImpactModel, start: ImpactStart, landscape: Landscape): AffectedApplication[] {
  const steps = dependencySteps(model, start, landscape);
  const certainSteps = new Map([...steps].map(([from, list]) => [from, list.filter((step) => step.certain)]));
  const paths = new Map([...shortestPaths(steps, keyOf(start)), ...shortestPaths(certainSteps, keyOf(start))]);
  return model.applications
    .flatMap(({ id, name, businessDomain, criticality, lifecycleStatus }) => {
      const path = paths.get(keyOf({ type: "application", id }));
      if (!path?.length) return [];
      return [{ id, name, businessDomain, criticality, lifecycleStatus, distance: path.length, certain: path.every((step) => step.certain), path }];
    })
    .sort(byUrgency);
}

const byCertainty = (a: AffectedFlow, b: AffectedFlow) => Number(b.certain) - Number(a.certain) || a.name.localeCompare(b.name);

/** Steps that take an application down altogether. Over an interface, or behind another application, it only loses a part of what it does. */
const TAKES_DOWN: ImpactStep["via"][] = ["usage", "platform", "hosting"];

/** The named flows that stop, then those that only need something in `affected`. */
export function analyzeFlows(model: ImpactModel, start: ImpactStart, landscape: Landscape, affected: AffectedApplication[]): AffectedFlow[] {
  const here = modelIn({ ...model, flowSteps: model.flowSteps ?? [] }, landscape === "To-Be" ? "to-be" : "as-is");
  const names = new Map(here.applications.map((a) => [a.id, a.name]));
  const needs = new Map(affected.map(({ id, certain, distance }) => [id, { down: false, certain, distance }]));
  if (start.type === "application") {
    if (names.has(start.id)) needs.set(start.id, { down: true, certain: true, distance: 0 });
  } else {
    const takesDown = [...dependencySteps(model, start, landscape)].map(([from, steps]) => [from, steps.filter((step) => step.certain && TAKES_DOWN.includes(step.via))] as const);
    for (const path of shortestPaths(new Map(takesDown), keyOf(start)).values()) {
      const to = path.at(-1)?.to;
      if (to?.type === "application") needs.set(to.id, { down: true, certain: true, distance: path.length });
    }
  }
  if (!needs.size) return [];
  return (model.flows ?? [])
    .flatMap(({ id, name }): AffectedFlow[] => {
      const [hit] = stagesOf(here, id)
        .stages.flat()
        .flatMap(({ step, number, from, via, to }) => [from, via, to].flatMap((needed) => (needed && needs.has(needed) ? [{ step, number, needed, ...needs.get(needed)! }] : [])))
        .sort((a, b) => Number(b.down) - Number(a.down) || Number(b.certain) - Number(a.certain) || a.distance - b.distance);
      if (!hit) return [];
      const { step, number, needed, down } = hit;
      return [{ id, name, certain: down, step: { id: step.id, number, name: step.name }, application: { id: needed, name: names.get(needed)! } }];
    })
    .sort(byCertainty);
}

/** What the current view shows. The delta view covers both landscapes and names the ones in which something is affected. */
function inView<T>(mode: ViewMode, analyze: (landscape: Landscape) => T[], idOf: (row: T) => string): (T & { state: ArchitectureState })[] {
  if (mode !== "delta") {
    const state = mode === "to-be" ? "To-Be" : "As-Is";
    return analyze(state).map((row) => ({ ...row, state }));
  }
  const target = new Map(analyze("To-Be").map((row) => [idOf(row), row]));
  const rows = analyze("As-Is").map((row) => ({ ...row, state: target.delete(idOf(row)) ? ("Both" as const) : ("As-Is" as const) }));
  return [...rows, ...[...target.values()].map((row) => ({ ...row, state: "To-Be" as const }))];
}

export type ImpactRow = AffectedApplication & { state: ArchitectureState };
export const impactInView = (mode: ViewMode, analyze: (landscape: Landscape) => AffectedApplication[]): ImpactRow[] => inView(mode, analyze, (row) => row.id).sort(byUrgency);
export type FlowRow = AffectedFlow & { state: ArchitectureState };
/** A flow that stops in one state and only may in the other is there twice. */
export const flowsInView = (mode: ViewMode, analyze: (landscape: Landscape) => AffectedFlow[]): FlowRow[] => inView(mode, analyze, (row) => `${row.id} ${row.certain}`).sort(byCertainty);

export interface Impact {
  affected: AffectedApplication[];
  flows: AffectedFlow[];
}

function impactIn(model: ImpactModel, start: ImpactStart, landscape: Landscape): Impact {
  const affected = analyzeImpact(model, start, landscape);
  return { affected, flows: analyzeFlows(model, start, landscape, affected) };
}

/** Both landscapes, for pages on which people switch between them. */
export const impactByLandscape = (model: ImpactModel, start: ImpactStart) =>
  Object.fromEntries(LANDSCAPES.map((landscape) => [landscape, impactIn(model, start, landscape)])) as Record<Landscape, Impact>;

/**
 * The analysis as the REST API and the MCP server return it. Without a landscape it
 * is the current one, or the target one for an application that exists only there.
 */
export function impactReport(model: LoadedModel, { type, id }: ImpactStart, landscape?: Landscape) {
  const application = type === "application" ? model.applications.find((a) => a.id === id) : undefined;
  const technology = type === "technology" ? model.technologies.find((t) => t.id === id) : undefined;
  const name = technology ? techLabel(technology) : (application ?? model.assets.find((a) => a.id === id))!.name;
  const state = landscape ?? (application?.architectureState === "To-Be" ? "To-Be" : "As-Is");
  const owners = new Map(model.applications.map((a) => [a.id, a.owner]));
  const { affected, flows } = impactIn(model, { type, id }, state);
  return {
    start: { type, id, name },
    state,
    inState: !application || existsIn(application.architectureState, state),
    flows,
    total: affected.length,
    affected: affected.map((row) => ({ ...row, owner: owners.get(row.id) ?? null })),
  };
}
