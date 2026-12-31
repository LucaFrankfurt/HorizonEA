import type { LoadedModel } from "@/lib/data/portfolio";
import type { ApplicationAsset, ApplicationTechnology, Asset, DataObject, Interface, InterfaceDataObject, Technology } from "@/lib/db/schema";
import type { DeltaStatus } from "@/lib/delta";
import type { ArchitectureState } from "@/lib/domain";
import { eolStatus, techLabel, type EolStatus, type RiskLevel } from "@/lib/risk";
import type { Deployment } from "@/lib/runtime";

/** What the browser gets to draw the map: only what one of the three views shows. */
export interface MapApp {
  id: string;
  name: string;
  businessDomain: string;
  criticality: string;
  lifecycleStatus: string;
  architectureState: ArchitectureState;
  hostingModel: string;
  riskLevel: RiskLevel;
  riskScore: number;
  delta: DeltaStatus;
  findings: { severity: RiskLevel; message: string }[];
}
export type MapInterface = Pick<
  Interface,
  "id" | "name" | "sourceApplicationId" | "targetApplicationId" | "viaApplicationId" | "protocol" | "integrationPattern" | "direction" | "architectureState" | "dataFlow"
>;
export interface MapTech extends Pick<Technology, "id" | "standardizationStatus"> {
  label: string;
  eol: EolStatus;
}
export type MapAsset = Pick<Asset, "id" | "name" | "assetType" | "environment" | "location">;
export type MapDataObject = Pick<DataObject, "id" | "name" | "classification" | "personalData">;

export interface LandscapeData {
  apps: MapApp[];
  interfaces: MapInterface[];
  technologies: MapTech[];
  assets: MapAsset[];
  applicationTechnologies: Pick<ApplicationTechnology, "applicationId" | "technologyId">[];
  /** The environment is that of the asset where the link has none. */
  applicationAssets: Pick<ApplicationAsset, "id" | "applicationId" | "assetId" | "role" | "environment" | "entryApplicationId" | "architectureState">[];
  dataObjects: MapDataObject[];
  interfaceDataObjects: Pick<InterfaceDataObject, "id" | "interfaceId" | "dataObjectId" | "direction">[];
  deployments: Deployment[];
  /** Ordered by size, which decides about their colours. */
  domains: string[];
}

const pick = <T, K extends keyof T>(rows: T[], ...keys: K[]) => rows.map((row) => Object.fromEntries(keys.map((key) => [key, row[key]])) as Pick<T, K>);

export function landscapeData(model: LoadedModel, deployments: Deployment[]): LandscapeData {
  const domainSizes = new Map<string, number>();
  for (const { businessDomain } of model.applications) domainSizes.set(businessDomain, (domainSizes.get(businessDomain) ?? 0) + 1);
  const environments = new Map(model.assets.map((asset) => [asset.id, asset.environment]));
  return {
    apps: pick(model.applications, "id", "name", "businessDomain", "criticality", "lifecycleStatus", "architectureState", "hostingModel").map((app) => {
      const { level, score, findings } = model.risks.get(app.id)!;
      return { ...app, riskLevel: level, riskScore: score, delta: model.deltas.get(app.id)!, findings: findings.slice(0, 4).map(({ severity, message }) => ({ severity, message })) };
    }),
    interfaces: pick(model.interfaces, "id", "name", "sourceApplicationId", "targetApplicationId", "viaApplicationId", "protocol", "integrationPattern", "direction", "architectureState", "dataFlow"),
    technologies: model.technologies.map((t) => ({ id: t.id, label: techLabel(t), standardizationStatus: t.standardizationStatus, eol: eolStatus(t.eolDate, model.today, t.extendedSupportEndDate) })),
    assets: pick(model.assets, "id", "name", "assetType", "environment", "location"),
    applicationTechnologies: pick(model.applicationTechnologies, "applicationId", "technologyId"),
    applicationAssets: pick(model.applicationAssets, "id", "applicationId", "assetId", "role", "environment", "entryApplicationId", "architectureState").map((link) => ({ ...link, environment: link.environment ?? environments.get(link.assetId)! })),
    dataObjects: pick(model.dataObjects, "id", "name", "classification", "personalData"),
    interfaceDataObjects: pick(model.interfaceDataObjects, "id", "interfaceId", "dataObjectId", "direction"),
    deployments,
    domains: [...domainSizes.keys()].sort((a, b) => domainSizes.get(b)! - domainSizes.get(a)! || a.localeCompare(b)),
  };
}
