import "server-only";
import { getDb } from "../db/client";
import { loadModelFrom, type LoadedModel } from "./portfolio";

export type { LoadedModel } from "./portfolio";

/** The portfolio of the shared app database (server components and route handlers). */
export async function loadModel(): Promise<LoadedModel> {
  return loadModelFrom(await getDb());
}

/** Serializable subset passed to client components. */
export function riskRecord(model: LoadedModel) {
  return Object.fromEntries(model.risks);
}
