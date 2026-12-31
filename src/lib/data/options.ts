import type { Option } from "@/components/forms/entity-form";
import { capabilityPath } from "../capabilities";
import type { Application, Asset, Capability, Interface, Technology } from "../db/schema";
import { techLabel } from "../risk";

export const applicationOptions = (apps: Application[]): Option[] =>
  apps.map((a) => ({ value: a.id, label: `${a.name}${a.architectureState !== "Both" ? ` (${a.architectureState})` : ""}`, group: a.businessDomain }))
    .sort((a, b) => (a.group ?? "").localeCompare(b.group ?? "") || a.label.localeCompare(b.label));

/** Interfaces with their ends, e.g. "Orders: Shop → Billing", below the application that calls or sends. */
export function interfaceOptions(interfaces: Interface[], apps: Application[]): Option[] {
  const nameOf = new Map(apps.map((a) => [a.id, a.name]));
  return interfaces
    .map((i) => {
      const source = nameOf.get(i.sourceApplicationId)!;
      return { value: i.id, label: `${i.name}: ${source} → ${nameOf.get(i.targetApplicationId)}${i.architectureState !== "Both" ? ` (${i.architectureState})` : ""}`, group: source };
    })
    .sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
}

export const technologyOptions = (techs: Technology[]): Option[] =>
  techs.map((t) => ({ value: t.id, label: `${techLabel(t)} · ${t.standardizationStatus}`, group: t.category }))
    .sort((a, b) => (a.group ?? "").localeCompare(b.group ?? "") || a.label.localeCompare(b.label));

export const platformOptions = (techs: Technology[]): Option[] =>
  technologyOptions(techs.filter((t) => t.category === "Operating System" || t.category === "Infrastructure"));

export const assetOptions = (assets: Asset[]): Option[] =>
  assets.map((a) => ({ value: a.id, label: `${a.name} (${a.environment})`, group: a.assetType }))
    .sort((a, b) => (a.group ?? "").localeCompare(b.group ?? "") || a.label.localeCompare(b.label));

/** Capabilities with their place in the tree, e.g. "Sales › Order Management". */
export const capabilityOptions = (capabilities: Capability[]): Option[] =>
  capabilities
    .map((c) => ({ value: c.id, label: capabilityPath(capabilities, c.id).map((p) => p.name).join(" › ") }))
    .sort((a, b) => a.label.localeCompare(b.label));
