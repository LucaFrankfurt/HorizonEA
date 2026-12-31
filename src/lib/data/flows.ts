import { hasRole, type Principal } from "../auth/principal";
import { getDb, type Database } from "../db/client";
import { connectionFlows } from "../db/schema";
import { loadItems } from "../connections/store";
import { compareFlows, type FlowComparison, type InterfaceStatus } from "../observed";
import { deploymentsOf, foundIn, type Deployment, type FoundIn } from "../runtime";
import type { LoadedModel } from "./portfolio";

/**
 * What the connections know about the landscape: where applications run, and
 * which calls were seen. Both are worked out for a loaded model and are part of
 * what every signed-in person may see; tokens and values of variables never are.
 */
export const loadDeployments = async (model: LoadedModel, db?: Database): Promise<Deployment[]> => deploymentsOf(model, await loadItems(db ?? (await getDb())));

/** Only what the connections have found, whatever people have entered. */
export const loadFoundIn = async (db: Database): Promise<FoundIn> => foundIn(deploymentsOf({ assets: [], applicationAssets: [] }, await loadItems(db)));

/**
 * The names of the environment variables an address was found in are for editors
 * only, like the pages of the connections. They are left out here, so that no
 * page or tool has to think of it.
 */
export async function loadComparison(model: LoadedModel, viewer: Principal, db?: Database): Promise<FlowComparison> {
  const from = db ?? (await getDb());
  const flows = await from.select().from(connectionFlows);
  return compareFlows(model, await loadItems(from), hasRole(viewer, "editor") ? flows : flows.map((flow) => ({ ...flow, detail: null })));
}

/** What the connections say about some interfaces, by their id. */
export async function loadObserved(model: LoadedModel, viewer: Principal, interfaceIds: Set<string | null>): Promise<Record<string, InterfaceStatus>> {
  const { interfaces } = await loadComparison(model, viewer);
  return Object.fromEntries([...interfaces].filter(([id]) => interfaceIds.has(id)).map(([id, { status }]) => [id, status]));
}

/** The part of the model that the pages of flows need in the browser. */
export const flowLandscape = ({ applications, interfaces, dataObjects, interfaceDataObjects }: LoadedModel) => ({
  applications: applications.map(({ id, name, hostingModel, architectureState }) => ({ id, name, hostingModel, architectureState })),
  interfaces: interfaces.map(({ id, name, sourceApplicationId, targetApplicationId, viaApplicationId, protocol, architectureState }) => ({ id, name, sourceApplicationId, targetApplicationId, viaApplicationId, protocol, architectureState })),
  dataObjects: dataObjects.map(({ id, name, classification, personalData, leadingApplicationId }) => ({ id, name, classification, personalData, leadingApplicationId })),
  interfaceDataObjects: interfaceDataObjects.map(({ id, interfaceId, dataObjectId, direction }) => ({ id, interfaceId, dataObjectId, direction })),
});
