import { errorResponse, json } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { readConnection } from "@/lib/connections/sync";
import { getDb } from "@/lib/db/client";

/** POST /api/connections/:id/read – asks the source what exists. Changes no architecture record. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await authorize(req, "editor");
    return json(await readConnection(await getDb(), (await ctx.params).id));
  } catch (error) {
    return errorResponse(error);
  }
}
