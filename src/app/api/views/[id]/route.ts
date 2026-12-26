import { eq } from "drizzle-orm";
import { z } from "zod";
import { ApiError, errorResponse } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";
import { savedViews } from "@/lib/db/schema";

/** DELETE /api/views/:id */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await authorize(req, "editor");
    const { id } = await ctx.params;
    const deleted = z.guid().safeParse(id).success ? await (await getDb()).delete(savedViews).where(eq(savedViews.id, id)).returning({ id: savedViews.id }) : [];
    if (!deleted.length) throw new ApiError(404, "View not found");
    return new Response(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
