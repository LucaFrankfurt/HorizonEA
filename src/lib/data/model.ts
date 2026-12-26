import "server-only";
import { pagePrincipal } from "../auth/page";
import { getDb } from "../db/client";
import { loadModelFrom, type LoadedModel } from "./portfolio";

export type { LoadedModel } from "./portfolio";

/** The portfolio, for pages and route handlers. Refuses callers who are not signed in. */
export async function loadModel(): Promise<LoadedModel> {
  await pagePrincipal();
  return loadModelFrom(await getDb());
}

/** Serializable subset passed to client components. */
export function riskRecord(model: LoadedModel) {
  return Object.fromEntries(model.risks);
}
