import { capabilityPath } from "../capabilities";
import { carriedObjects } from "../data-flows";
import { techLabel } from "../risk";
import { pluralize } from "../utils";
import type { LoadedModel } from "./portfolio";

export type SearchType = "Applications" | "Technologies" | "IT assets" | "Interfaces" | "Data objects" | "Flows" | "Steps of flows" | "Initiatives" | "Capabilities";

export interface SearchHit {
  type: SearchType;
  id: string;
  name: string;
  detail: string;
  href: string;
}

export const MAX_HITS_PER_TYPE = 6;

/**
 * Finds records of every type. All words have to occur in the record; matches in
 * the name come first, those at its beginning before the others.
 */
export function searchRecords(model: LoadedModel, query: string): SearchHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const appName = new Map(model.applications.map((a) => [a.id, a.name]));
  const carried = carriedObjects(model);
  const flowName = new Map(model.flows.map((f) => [f.id, f.name]));

  const candidates: [SearchType, (SearchHit & { more?: unknown[] })[]][] = [
    ["Applications", model.applications.map((a) => ({ type: "Applications", id: a.id, name: a.name, detail: `${a.businessDomain} · ${a.lifecycleStatus}`, href: `/applications/${a.id}`, more: [a.owner, a.description] }))],
    ["Technologies", model.technologies.map((t) => ({ type: "Technologies", id: t.id, name: techLabel(t), detail: [t.category, t.vendor].filter(Boolean).join(" · "), href: `/technologies/${t.id}` }))],
    ["IT assets", model.assets.map((a) => ({ type: "IT assets", id: a.id, name: a.name, detail: [a.assetType, a.environment, a.location].filter(Boolean).join(" · "), href: `/assets/${a.id}`, more: [a.owner] }))],
    ["Interfaces", model.interfaces.map((i) => ({ type: "Interfaces", id: i.id, name: i.name, detail: `${appName.get(i.sourceApplicationId)} → ${appName.get(i.targetApplicationId)}`, href: `/interfaces/${i.id}`, more: [i.dataFlow, i.protocol, ...(carried.get(i.id) ?? []).map((o) => o.name)] }))],
    ["Data objects", model.dataObjects.map((o) => ({ type: "Data objects", id: o.id, name: o.name, detail: [o.classification, o.personalData && "personal data"].filter(Boolean).join(" · "), href: `/data-objects/${o.id}`, more: [o.owner, o.description] }))],
    ["Flows", model.flows.map((f) => ({ type: "Flows", id: f.id, name: f.name, detail: f.trigger ?? pluralize(model.flowSteps.filter((step) => step.flowId === f.id).length, "step"), href: `/flows/${f.id}`, more: [f.owner, f.description] }))],
    ["Steps of flows", model.flowSteps.map((step) => ({ type: "Steps of flows", id: step.id, name: step.name, detail: `In ${flowName.get(step.flowId)}`, href: `/flows/${step.flowId}#step-${step.id}`, more: [step.notes] }))],
    ["Initiatives", model.initiatives.map((i) => ({ type: "Initiatives", id: i.id, name: i.name, detail: `${i.strategy} · ${i.status}`, href: `/transformations/${i.id}`, more: [i.owner, i.description] }))],
    ["Capabilities", model.capabilities.map((c) => ({ type: "Capabilities", id: c.id, name: c.name, detail: capabilityPath(model.capabilities, c.id).slice(0, -1).map((p) => p.name).join(" › ") || "Top level", href: `/capabilities/${c.id}`, more: [c.description] }))],
  ];

  const text = words.join(" ");
  const rank = (hit: SearchHit) => {
    const name = hit.name.toLowerCase();
    return name.startsWith(text) ? 0 : words.every((word) => name.includes(word)) ? 1 : 2;
  };
  return candidates.flatMap(([, rows]) =>
    rows
      .filter((row) => {
        const haystack = [row.name, row.detail, ...(row.more ?? [])].filter(Boolean).join(" ").toLowerCase();
        return words.every((word) => haystack.includes(word));
      })
      .map(({ type, id, name, detail, href }) => ({ type, id, name, detail, href }))
      .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
      .slice(0, MAX_HITS_PER_TYPE),
  );
}
