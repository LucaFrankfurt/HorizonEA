import { NextResponse, type NextRequest } from "next/server";
import { authorize } from "../auth/request";
import { getDb } from "../db/client";
import { ApiError, createRecord, deleteRecord, getRecord, listRecords, toApiError, updateRecord, type Row } from "./records";
import type { ResourceKey } from "./resources";

export { ApiError, toApiError } from "./records";

type Ctx = { params: Promise<{ id: string }> };

export function json(data: unknown, init?: number | ResponseInit) {
  return NextResponse.json(data, typeof init === "number" ? { status: init } : init);
}

export function errorResponse(error: unknown) {
  const apiError = toApiError(error);
  return json({ error: apiError.message, ...(apiError.issues ? { issues: apiError.issues } : {}), ...apiError.details }, apiError.status);
}

/** A form on another website can send text, but not JSON: that takes a preflight request, which nobody answers. */
export function assertJson(req: Request) {
  if (!/^application\/([\w.+-]+\+)?json\b/i.test(req.headers.get("content-type") ?? "")) {
    throw new ApiError(415, "Content-Type must be application/json");
  }
}

export async function readJson(req: Request): Promise<Row> {
  assertJson(req);
  try {
    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body as Row;
  } catch {
    throw new ApiError(400, "Request body must be a JSON object");
  }
}

/** The revision of the record, as an entity tag. */
const etag = (row: Row) => ({ ETag: `"${row.revision}"` });

/** Revisions named in `If-Match`; undefined when any version may be changed. */
export function expectedRevisions(req: NextRequest): number[] | undefined {
  const header = req.headers.get("if-match")?.trim();
  if (!header || header === "*") return undefined;
  return header.split(",").map((tag) => Number(/^(?:W\/)?"(\d+)"$/.exec(tag.trim())?.[1] ?? Number.NaN));
}

/** Builds `GET` (list with optional column filters) and `POST` handlers for a collection. */
export function collectionHandlers(key: ResourceKey) {
  async function GET(req: NextRequest) {
    try {
      await authorize(req, "viewer");
      return json(await listRecords(await getDb(), key, req.nextUrl.searchParams));
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function POST(req: NextRequest) {
    try {
      const by = await authorize(req, "editor");
      const row = await createRecord(await getDb(), key, await readJson(req), by);
      return json(row, { status: 201, headers: etag(row) });
    } catch (error) {
      return errorResponse(error);
    }
  }

  return { GET, POST };
}

/** Builds `GET`, `PATCH`/`PUT` and `DELETE` handlers for a single record. */
export function itemHandlers(key: ResourceKey) {
  async function GET(req: NextRequest, ctx: Ctx) {
    try {
      await authorize(req, "viewer");
      const row = await getRecord(await getDb(), key, (await ctx.params).id);
      return json(row, { headers: etag(row) });
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function PATCH(req: NextRequest, ctx: Ctx) {
    try {
      const by = await authorize(req, "editor");
      const { id } = await ctx.params;
      const row = await updateRecord(await getDb(), key, id, await readJson(req), by, { revisions: expectedRevisions(req) });
      return json(row, { headers: etag(row) });
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function DELETE(req: NextRequest, ctx: Ctx) {
    try {
      const by = await authorize(req, "editor");
      await deleteRecord(await getDb(), key, (await ctx.params).id, by, { revisions: expectedRevisions(req) });
      return new NextResponse(null, { status: 204 });
    } catch (error) {
      return errorResponse(error);
    }
  }

  return { GET, PATCH, PUT: PATCH, DELETE };
}
