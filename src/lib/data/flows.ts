import { getDb, type Database } from "../db/client";
import { connectionFlows } from "../db/schema";
import { loadItems } from "../connections/store";
import { compareFlows, type FlowComparison } from "../observed";
import { deploymentsOf, type Deployment } from "../runtime";
import type { LoadedModel } from "./portfolio";

/**
 * What the connections know about the landscape: where applications run, and
 * which calls were seen. Both are worked out for a loaded model and are part of
 * what every signed-in person may see; tokens and variables never are.
 */
export const loadDeployments = async (model: LoadedModel, db?: Database): Promise<Deployment[]> => deploymentsOf(model, await loadItems(db ?? (await getDb())));

export async function loadComparison(model: LoadedModel, db?: Database): Promise<FlowComparison> {
  const from = db ?? (await getDb());
  return compareFlows(model, await loadItems(from), await from.select().from(connectionFlows));
}
