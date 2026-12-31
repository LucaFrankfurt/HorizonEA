import type { ApplicationAsset, ApplicationTechnology, Asset, Interface } from "./db/schema";
import type { ViewMode } from "./delta";
import { ENVIRONMENTS, type ArchitectureState, type Environment, type IntegrationPattern } from "./domain";
import type { LoadedModel } from "./data/portfolio";
import { techLabel } from "./risk";
import { environmentOfLink, FOUND_ROLE, runsApplication, servesOf, type Deployment } from "./runtime";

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
 * |                             | calls on are left out: the application is not there.     |
 *
 * An asset depends on its platform. A link of the current or of the target
 * landscape only counts there.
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
}

export interface AffectedApplication extends Omit<ImpactApplication, "architectureState"> {
  /** Number of steps on the path. */
  distance: number;
  /** False when a step on the path only may be a dependency. */
  certain: boolean;
  /** Shortest path from the start; a certain one if there is any. */
  path: ImpactStep[];
}

/**
 * What a connection links has no environment of its own. This takes over the one
 * in which the application was found on that asset, production before the others,
 * so that the analysis says the same as the pages.
 */
export function withFoundEnvironments<M extends Required<Pick<ImpactModel, "applicationAssets">>>(model: M, deployments: Deployment[]): M {
  const found = new Map<string, Set<Environment>>();
  const spot = ({ applicationId, assetId }: Pick<Deployment, "applicationId" | "assetId">) => `${applicationId} ${assetId}`;
  for (const place of deployments) found.set(spot(place), (found.get(spot(place)) ?? new Set()).add(place.environment));
  return {
    ...model,
    applicationAssets: model.applicationAssets.map((link) => (environmentOfLink(link, undefined) ? link : { ...link, environment: ENVIRONMENTS.find((environment) => found.get(spot(link))?.has(environment)) ?? null })),
  };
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
    add({ type: "asset", id: assetId }, { via: "hosting", id, name: role?.startsWith(FOUND_ROLE) ? null : role, integrationPattern: null, certain: inProduction, to: running.get(applicationId)! });
  }
  /** Where calls from outside arrive in production, by application. */
  const reached = new Map<string, typeof places>();
  for (const place of places) if (place.inProduction && runsApplication(place)) reached.set(place.applicationId, [...(reached.get(place.applicationId) ?? []), place]);
  for (const { id, applicationId, entryApplicationId } of places) {
    const entry = running.get(entryApplicationId ?? "");
    const production = reached.get(applicationId) ?? [];
    const certain = production.length > 0 && production.every((place) => place.entryApplicationId === entryApplicationId);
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

export type ImpactRow = AffectedApplication & { state: ArchitectureState };

/** What the current view shows. The delta view covers both landscapes and names the ones in which something is affected. */
export function impactInView(mode: ViewMode, analyze: (landscape: Landscape) => AffectedApplication[]): ImpactRow[] {
  if (mode !== "delta") {
    const state = mode === "to-be" ? "To-Be" : "As-Is";
    return analyze(state).map((row) => ({ ...row, state }));
  }
  const target = new Map(analyze("To-Be").map((row) => [row.id, row]));
  const rows = analyze("As-Is").map((row): ImpactRow => ({ ...row, state: target.delete(row.id) ? "Both" : "As-Is" }));
  return [...rows, ...[...target.values()].map((row): ImpactRow => ({ ...row, state: "To-Be" }))].sort(byUrgency);
}

/** Both landscapes, for pages on which people switch between them. */
export const impactByLandscape = (model: ImpactModel, start: ImpactStart) =>
  Object.fromEntries(LANDSCAPES.map((landscape) => [landscape, analyzeImpact(model, start, landscape)])) as Record<Landscape, AffectedApplication[]>;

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
  const affected = analyzeImpact(model, { type, id }, state).map((row) => ({ ...row, owner: owners.get(row.id) ?? null }));
  return { start: { type, id, name }, state, inState: !application || existsIn(application.architectureState, state), total: affected.length, affected };
}
