import { NextResponse, type NextRequest } from "next/server";
import { authorize } from "../auth/request";
import { getDb } from "../db/client";
import { readBytes } from "./body";
import { ApiError, createRecord, deleteRecord, getRecord, listPage, toApiError, updateRecord, type Page, type Row } from "./records";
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

/** Far more than any single record needs. Parsing a huge body would block the server for everybody. */
const MAX_JSON_BYTES = 1024 * 1024;

export async function readJson(req: Request, limit = MAX_JSON_BYTES): Promise<Row> {
  assertJson(req);
  const text = new TextDecoder().decode(await readBytes(req, limit, "The request body is too large"));
  try {
    const body = JSON.parse(text);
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

/**
 * The number of matching records, and links to the neighbouring pages (RFC 8288).
 * They are relative, because behind a proxy the server does not know its own address.
 */
function pageHeaders({ pathname, searchParams }: URL, { total, limit, offset }: Page): Record<string, string> {
  const link = (rel: string, to: number) => {
    const params = new URLSearchParams(searchParams);
    params.set("offset", String(to));
    return `<${pathname}?${params}>; rel="${rel}"`;
  };
  const links = [];
  if (limit !== undefined && offset > 0) links.push(link("first", 0), link("prev", Math.max(0, Math.min(offset, total) - limit)));
  if (limit !== undefined && offset + limit < total) links.push(link("next", offset + limit));
  return { "X-Total-Count": String(total), ...(links.length ? { Link: links.join(", ") } : {}) };
}

/** Builds `GET` (list with filters, sorting and paging) and `POST` handlers for a collection. */
export function collectionHandlers(key: ResourceKey) {
  async function GET(req: NextRequest) {
    try {
      await authorize(req, "viewer");
      const page = await listPage(await getDb(), key, req.nextUrl.searchParams);
      return json(page.rows, { headers: pageHeaders(req.nextUrl, page) });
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
