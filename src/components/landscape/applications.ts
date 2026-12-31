import { visibleInMode, type ViewMode } from "@/lib/delta";
import type { AffectedApplication } from "@/lib/impact";
import type { LandscapeData, MapApp, MapAsset, MapInterface, MapTech } from "./data";
import { layered, type Box, type Point, type Size } from "./layout";

/** The view "Applications": who depends on whom, one line per interface. */
export const APP_SIZE: Size = { width: 210, height: 64 };
export const SMALL_SIZE: Size = { width: 170, height: 34 };

export interface ApplicationFilters {
  mode: ViewMode;
  domain: string;
  criticality: string;
  /** "operational" = everything except retired, "all", or one status. */
  lifecycle: string;
  highRisk: boolean;
  technologies: boolean;
  assets: boolean;
}

export interface ApplicationGraph {
  apps: MapApp[];
  interfaces: MapInterface[];
  technologies: MapTech[];
  assets: MapAsset[];
  /** From an application to the technologies and assets shown: "tech:…" and "asset:…". */
  uses: { id: string; source: string; target: string; kind: "tech" | "asset" }[];
}

export function applicationGraph(data: LandscapeData, { mode, domain, criticality, lifecycle, highRisk, technologies, assets }: ApplicationFilters): ApplicationGraph {
  const apps = data.apps.filter(
    (a) =>
      visibleInMode(a.architectureState, mode) &&
      (!domain || a.businessDomain === domain) &&
      (!criticality || a.criticality === criticality) &&
      (lifecycle === "all" || (lifecycle === "operational" ? a.lifecycleStatus !== "Retired" : a.lifecycleStatus === lifecycle)) &&
      (!highRisk || a.riskLevel === "critical" || a.riskLevel === "high"),
  );
  const ids = new Set(apps.map((a) => a.id));
  // An asset on which an application runs in several environments is one line.
  const uses = new Map<string, ApplicationGraph["uses"][number]>();
  if (technologies) for (const { applicationId, technologyId } of data.applicationTechnologies) uses.set(`at:${applicationId}:${technologyId}`, { id: `at:${applicationId}:${technologyId}`, source: applicationId, target: `tech:${technologyId}`, kind: "tech" });
  if (assets) for (const { applicationId, assetId } of data.applicationAssets) uses.set(`aa:${applicationId}:${assetId}`, { id: `aa:${applicationId}:${assetId}`, source: applicationId, target: `asset:${assetId}`, kind: "asset" });
  const shown = [...uses.values()].filter((use) => ids.has(use.source));
  const used = new Set(shown.map((use) => use.target));
  return {
    apps,
    interfaces: data.interfaces.filter((i) => visibleInMode(i.architectureState, mode) && ids.has(i.sourceApplicationId) && ids.has(i.targetApplicationId)),
    technologies: data.technologies.filter((t) => used.has(`tech:${t.id}`)),
    assets: data.assets.filter((a) => used.has(`asset:${a.id}`)),
    uses: shown,
  };
}

/** Everything drawn as a box, in the order of drawing. */
const boxesOf = ({ apps, technologies, assets }: ApplicationGraph) => [
  ...apps.map((a) => ({ id: a.id, name: a.name, column: a.businessDomain, ...APP_SIZE })),
  ...technologies.map((t) => ({ id: `tech:${t.id}`, name: t.label, column: "~Technologies", ...SMALL_SIZE })),
  ...assets.map((a) => ({ id: `asset:${a.id}`, name: a.name, column: "~Assets", ...SMALL_SIZE })),
];

/** Along the interfaces, from left to right. */
export function dependencyLayout(graph: ApplicationGraph): Map<string, Point> {
  const links = new Map(
    [...graph.interfaces.map((i) => [i.sourceApplicationId, i.targetApplicationId]), ...graph.uses.map((use) => [use.source, use.target])].map(([source, target]) => [`${source} ${target}`, { id: `${source} ${target}`, source, target }]),
  );
  return layered(boxesOf(graph), [...links.values()]).boxes;
}

/** One column per business domain, technologies and assets on the right. */
export function laneLayout(graph: ApplicationGraph, domains: string[]): { positions: Map<string, Point>; lanes: ({ label: string } & Box)[] } {
  const columnWidth = APP_SIZE.width + 70;
  const rowHeight = APP_SIZE.height + 16;
  const boxes = boxesOf(graph).sort((a, b) => a.name.localeCompare(b.name));
  const columns = [...domains, "~Technologies", "~Assets"].filter((column) => boxes.some((box) => box.column === column));
  const positions = new Map<string, Point>();
  const lanes = columns.map((column, index) => {
    const inside = boxes.filter((box) => box.column === column);
    inside.forEach((box, row) => positions.set(box.id, { x: index * columnWidth + (APP_SIZE.width - box.width) / 2, y: row * rowHeight }));
    return { label: column.replace("~", ""), x: index * columnWidth - 14, y: -48, width: columnWidth - 42, height: inside.length * rowHeight + 64 };
  });
  return { positions, lanes };
}

export type ApplicationSelection = { type: "app" | "interface"; id: string } | null;

/** What stays bright while something is selected. `nodes` null = all of them. */
export interface Focus {
  nodes: Set<string> | null;
  edges: Set<string>;
}

/**
 * The surroundings of the selection, or, with `impact`, everything it affects.
 * Null when it is not on the map: that leaves the others as they are. The impact
 * of an application that only a filter hides (`exists`) is still of interest.
 */
export function focusOn({ apps, interfaces, uses }: ApplicationGraph, selection: ApplicationSelection, impact: Pick<AffectedApplication, "id" | "path">[] | null, exists: boolean): Focus | null {
  if (!selection) return null;
  const { type, id } = selection;
  if (type === "interface") return interfaces.some((i) => i.id === id) ? { nodes: null, edges: new Set([id]) } : null;
  if (!apps.some((a) => a.id === id) && !(exists && impact?.length)) return null;
  if (impact) return { nodes: new Set([id, ...impact.map((row) => row.id)]), edges: new Set(impact.flatMap((row) => row.path.map((step) => step.id))) };
  const own = interfaces.filter((i) => i.sourceApplicationId === id || i.targetApplicationId === id);
  return {
    nodes: new Set([id, ...own.flatMap((i) => [i.sourceApplicationId, i.targetApplicationId]), ...uses.filter((use) => use.source === id).map((use) => use.target)]),
    edges: new Set(own.map((i) => i.id)),
  };
}
