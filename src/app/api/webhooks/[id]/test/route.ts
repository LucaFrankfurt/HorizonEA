import { errorResponse, json } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";
import { sendTestEvent } from "@/lib/webhook-admin";

/** POST /api/webhooks/:id/test – sends a test event and answers with the outcome. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const by = await authorize(req, "admin");
    return json(await sendTestEvent(await getDb(), (await ctx.params).id, by.name));
  } catch (error) {
    return errorResponse(error);
  }
}
