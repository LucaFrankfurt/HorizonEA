import type { NextRequest } from "next/server";
import { errorResponse, json } from "@/lib/api/crud";
import { listHistory, parseHistoryQuery } from "@/lib/audit";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";

/** GET /api/audit – the change history, newest first, with filters and paging (see `parseHistoryQuery`). */
export async function GET(req: NextRequest) {
  try {
    await authorize(req, "viewer");
    return json(await listHistory(await getDb(), parseHistoryQuery(req.nextUrl.searchParams)));
  } catch (error) {
    return errorResponse(error);
  }
}
