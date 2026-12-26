import type { Capability } from "./db/schema";
import type { LoadedModel } from "./data/portfolio";
import { visibleInMode, type ViewMode } from "./delta";
import type { SupportLevel } from "./domain";
import { SEVERITY_ORDER, type RiskLevel } from "./risk";

/** An application that supports a capability, in the selected architecture state. */
export interface CapabilitySupport {
  linkId: string;
  id: string;
  name: string;
  supportLevel: SupportLevel;
  risk: RiskLevel;
}

export interface CapabilityNode extends Pick<Capability, "id" | "name" | "description" | "parentId" | "sortOrder" | "revision"> {
  children: CapabilityNode[];
  /** Applications linked to this capability itself. */
  applications: CapabilitySupport[];
  /** Distinct applications here and in everything below. */
  applicationCount: number;
  worstRisk: RiskLevel;
  /** gap = nothing supports it, overlap = several applications do the same job. */
  coverage: "gap" | "single" | "overlap";
}

export type CapabilityInput = Pick<LoadedModel, "capabilities" | "applicationCapabilities" | "applications" | "risks">;

/** The capability tree with its applications. Retired applications no longer support anything. */
export function capabilityTree(model: CapabilityInput, mode: ViewMode): CapabilityNode[] {
  const applications = new Map(model.applications.filter((a) => a.lifecycleStatus !== "Retired" && visibleInMode(a.architectureState, mode)).map((a) => [a.id, a]));
  const support = new Map<string, CapabilitySupport[]>();
  for (const link of model.applicationCapabilities) {
    const app = applications.get(link.applicationId);
    if (!app) continue;
    const entry = { linkId: link.id, id: app.id, name: app.name, supportLevel: link.supportLevel, risk: model.risks.get(app.id)?.level ?? ("none" as const) };
    support.set(link.capabilityId, [...(support.get(link.capabilityId) ?? []), entry]);
  }

  const known = new Set(model.capabilities.map((c) => c.id));
  const children = new Map<string | null, Capability[]>();
  for (const capability of model.capabilities) {
    const parent = capability.parentId && known.has(capability.parentId) ? capability.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), capability]);
  }

  const build = (parent: string | null): { node: CapabilityNode; all: Map<string, CapabilitySupport> }[] =>
    (children.get(parent) ?? [])
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
      .map(({ id, name, description, parentId, sortOrder, revision }) => {
        const own = (support.get(id) ?? []).sort((a, b) => a.name.localeCompare(b.name));
        const below = build(id);
        const all = new Map([...own, ...below.flatMap((c) => [...c.all.values()])].map((a) => [a.id, a]));
        const worstRisk = [...all.values()].reduce<RiskLevel>((worst, a) => (SEVERITY_ORDER[a.risk] > SEVERITY_ORDER[worst] ? a.risk : worst), "none");
        const coverage = all.size === 0 ? "gap" : own.length > 1 ? "overlap" : "single";
        return { node: { id, name, description, parentId, sortOrder, revision, children: below.map((c) => c.node), applications: own, applicationCount: all.size, worstRisk, coverage }, all };
      });
  return build(null).map(({ node }) => node);
}

export const flatten = (nodes: CapabilityNode[]): CapabilityNode[] => nodes.flatMap((node) => [node, ...flatten(node.children)]);

/** Keeps nodes that match, together with their ancestors. */
export function filterTree(nodes: CapabilityNode[], matches: (node: CapabilityNode) => boolean): CapabilityNode[] {
  return nodes.flatMap((node) => {
    const children = filterTree(node.children, matches);
    return children.length || matches(node) ? [{ ...node, children }] : [];
  });
}

/** From the top level down to the capability itself. Stops at a repeated entry, should the data ever contain a cycle. */
export function capabilityPath(capabilities: Pick<Capability, "id" | "name" | "parentId">[], id: string) {
  const byId = new Map(capabilities.map((c) => [c.id, c]));
  const path: Pick<Capability, "id" | "name" | "parentId">[] = [];
  for (let current = byId.get(id); current && !path.includes(current); current = current.parentId ? byId.get(current.parentId) : undefined) path.unshift(current);
  return path;
}

/** Whether `parentId` is the capability itself or lies below it, so that using it as parent would close a circle. */
export function wouldCycle(capabilities: Pick<Capability, "id" | "name" | "parentId">[], id: string, parentId: string): boolean {
  return capabilityPath(capabilities, parentId).some((c) => c.id === id);
}
