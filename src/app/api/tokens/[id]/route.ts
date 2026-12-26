import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { revokeToken } from "@/lib/auth/tokens";
import { getDb } from "@/lib/db/client";

/** DELETE /api/tokens/:id – revokes a token at once. */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await authorize(req, "admin");
    await revokeToken(await getDb(), (await ctx.params).id);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
