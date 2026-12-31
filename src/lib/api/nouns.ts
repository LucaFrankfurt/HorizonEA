import type { ResourceKey } from "./resources";

const singular: Record<ResourceKey, string> = {
  application: "application",
  technology: "technology",
  asset: "asset",
  interface: "interface",
  applicationTechnology: "application-technology link",
  applicationAsset: "application-asset link",
  initiative: "initiative",
  initiativeItem: "initiative item",
  initiativePhase: "initiative phase",
  capability: "business capability",
  applicationCapability: "application-capability link",
  applicationCost: "run cost line",
  dataObject: "data object",
  interfaceDataObject: "interface-data object link",
  flow: "flow",
  flowStep: "step of a flow",
};

/** What one record of the collection is called in a sentence. */
export const nounOf = (key: ResourceKey) => singular[key];
