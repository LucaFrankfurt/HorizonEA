import type { Issues } from "../validation";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public issues?: Issues,
    /** Extra fields for the response body, e.g. the current record of a conflict. */
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const LINKED_THERE = "This application is already linked to this IT asset in this environment. Change that entry, or choose another environment";
/** What a unique index means where its columns say nothing to people. */
const TAKEN: Record<string, string> = {
  application_assets_uq: LINKED_THERE,
  application_assets_environment_uq: LINKED_THERE,
  interface_data_objects_uq: "This interface already carries this data object. Change that entry instead, e.g. its direction",
};

/** Maps PostgreSQL constraint errors (also wrapped by drizzle) to API errors. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  const e = error as { code?: string; detail?: string; constraint?: string; cause?: { code?: string; detail?: string; constraint?: string } };
  const code = e?.code ?? e?.cause?.code;
  const detail = e?.detail ?? e?.cause?.detail;
  switch (code) {
    case "23505":
      return new ApiError(409, TAKEN[e?.constraint ?? e?.cause?.constraint ?? ""] ?? `A record with the same unique key already exists${detail ? ` (${detail})` : ""}`);
    case "23503":
      return new ApiError(422, `Referenced record does not exist or is still in use${detail ? ` (${detail})` : ""}`);
    case "23514":
      return new ApiError(422, "The record violates a data integrity rule");
    case "40001": // serialization failure
    case "40P01": // deadlock
      return new ApiError(409, "Someone else changed the same data at the same moment. Nothing was written, try again");
    case "22P02": // invalid text representation
    case "22021": // character the database cannot store
    case "22003": // number out of range
    case "22007": // invalid date format
    case "22008": // date out of range
    case "22009": // time zone out of range, or a year beyond 9999
      return new ApiError(400, "Invalid identifier or value format");
  }
  console.error(error);
  return new ApiError(500, "Unexpected server error");
}
