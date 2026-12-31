import type { CallToolResult } from "@modelcontextprotocol/server";
import { toApiError } from "../api/errors";
import type { Principal } from "../auth/principal";
import { loadDeployments } from "../data/flows";
import { loadModelFrom, type LoadedModel } from "../data/portfolio";
import { REFERENCES } from "../api/resources";
import type { Database } from "../db/client";

export type McpAccess = "read" | "write";

export interface McpContext {
  /** "read" registers no tool that changes data. */
  access: McpAccess;
  getDb: () => Promise<Database>;
  /** Recorded as the author of every change. */
  principal: Principal;
}

/**
 * Loads the portfolio. Converts failures here, because completion and list
 * callbacks have no error handling of their own and would send the raw
 * database message to the client without logging it.
 */
export async function loadContextModel(ctx: McpContext): Promise<LoadedModel> {
  try {
    return await loadModelFrom(await ctx.getDb());
  } catch (error) {
    throw toApiError(error);
  }
}

/** Where the applications run. Converts failures for the same reason. */
export async function loadContextDeployments(ctx: McpContext, model: LoadedModel) {
  try {
    return await loadDeployments(model, await ctx.getDb());
  } catch (error) {
    throw toApiError(error);
  }
}

/** JSON result: `structuredContent` for programs, the same JSON as text for models. */
export const result = (data: Record<string, unknown>, isError = false): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data) }],
  structuredContent: data,
  ...(isError ? { isError } : {}),
});

/** Id columns are called by the "name or id" field the tools offer, e.g. `sourceApplicationId` → `sourceApplication`. */
const LABELS = new Map(Object.values(REFERENCES).flatMap((references) => references.map((r) => [r.field, r.label] as const)));
export const toolFieldNames = <T>(byField: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(byField).map(([field, value]) => [LABELS.get(field) ?? field, value]));

/** Message of a failed operation, including the validation problem of every field. */
export function errorText(error: unknown): string {
  const { message, issues } = toApiError(error);
  const details = Object.entries(toolFieldNames(issues ?? {})).map(([field, issue]) => `${field}: ${issue}`);
  return details.length ? `${message}. ${details.join("; ")}` : message;
}

/** Turns failures into tool errors the model can read and correct. */
export function guarded<Args extends unknown[]>(handler: (...args: Args) => Promise<CallToolResult>) {
  return async (...args: Args): Promise<CallToolResult> => {
    try {
      return await handler(...args);
    } catch (error) {
      return { content: [{ type: "text", text: errorText(error) }], isError: true };
    }
  };
}
