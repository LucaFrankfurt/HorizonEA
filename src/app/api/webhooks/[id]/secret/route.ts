import { errorResponse, json } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";
import { renewSecret } from "@/lib/webhook-admin";

/** POST /api/webhooks/:id/secret – replaces the secret and shows the new one once. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await authorize(req, "admin");
    return json(await renewSecret(await getDb(), (await ctx.params).id));
  } catch (error) {
    return errorResponse(error);
  }
}
