import { errorResponse, json } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { applyConnection } from "@/lib/connections/sync";
import { getDb } from "@/lib/db/client";

/** POST /api/connections/:id/apply – brings the linked records in step with the last read. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const by = await authorize(req, "editor");
    return json(await applyConnection(await getDb(), (await ctx.params).id, by));
  } catch (error) {
    return errorResponse(error);
  }
}
