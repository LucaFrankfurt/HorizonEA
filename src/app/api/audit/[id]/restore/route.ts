import { ApiError, errorResponse, json } from "@/lib/api/crud";
import { restoreRecord } from "@/lib/audit";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";

/** POST /api/audit/:id/restore – brings back the record whose deletion is recorded in this entry. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const by = await authorize(req, "editor");
    const { id } = await ctx.params;
    if (!/^\d{1,9}$/.test(id)) throw new ApiError(404, "There is no such entry in the history");
    return json(await restoreRecord(await getDb(), Number(id), by));
  } catch (error) {
    return errorResponse(error);
  }
}
