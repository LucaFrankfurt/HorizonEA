import { hasRole, type Principal } from "../auth/principal";
import { getDb, type Database } from "../db/client";
import { connectionFlows } from "../db/schema";
import { loadItems } from "../connections/store";
import { compareFlows, type FlowComparison } from "../observed";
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
