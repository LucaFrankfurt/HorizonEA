import { errorResponse, json } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";
import { listDeliveries } from "@/lib/webhook-admin";

/** GET /api/webhooks/:id/deliveries – the 50 latest deliveries with their errors. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await authorize(req, "admin");
    return json(await listDeliveries(await getDb(), (await ctx.params).id));
  } catch (error) {
    return errorResponse(error);
  }
}
