import { NextResponse, type NextRequest } from "next/server";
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
  return json({ error: apiError.message, ...(apiError.issues ? { issues: apiError.issues } : {}) }, apiError.status);
}

async function readJson(req: NextRequest): Promise<Row> {
  try {
    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body as Row;
  } catch {
    throw new ApiError(400, "Request body must be a JSON object");
  }
}

/** Builds `GET` (list with optional column filters) and `POST` handlers for a collection. */
export function collectionHandlers(key: ResourceKey) {
  async function GET(req: NextRequest) {
    try {
      return json(await listRecords(await getDb(), key, req.nextUrl.searchParams));
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function POST(req: NextRequest) {
    try {
      const input = await readJson(req);
      return json(await createRecord(await getDb(), key, input), 201);
    } catch (error) {
      return errorResponse(error);
    }
  }

  return { GET, POST };
}

/** Builds `GET`, `PATCH`/`PUT` and `DELETE` handlers for a single record. */
export function itemHandlers(key: ResourceKey) {
  async function GET(_req: NextRequest, ctx: Ctx) {
    try {
      const { id } = await ctx.params;
      return json(await getRecord(await getDb(), key, id));
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function PATCH(req: NextRequest, ctx: Ctx) {
    try {
      const { id } = await ctx.params;
      const input = await readJson(req);
      return json(await updateRecord(await getDb(), key, id, input));
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function DELETE(_req: NextRequest, ctx: Ctx) {
    try {
      const { id } = await ctx.params;
      await deleteRecord(await getDb(), key, id);
      return new NextResponse(null, { status: 204 });
    } catch (error) {
      return errorResponse(error);
    }
  }

  return { GET, PATCH, PUT: PATCH, DELETE };
}
