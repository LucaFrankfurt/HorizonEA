import { errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { connectionDetails, decide } from "@/lib/connections/sync";
import { getDb } from "@/lib/db/client";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/connections/:id/items – what the last read found, and what applying it would change. */
export async function GET(req: Request, ctx: Ctx) {
  try {
    await authorize(req, "editor");
    return json(await connectionDetails(await getDb(), (await ctx.params).id));
  } catch (error) {
    return errorResponse(error);
  }
}

/** PUT /api/connections/:id/items {decisions} – links items to records, creates records for them or ignores them. */
export async function PUT(req: Request, ctx: Ctx) {
  try {
    const by = await authorize(req, "editor");
    return json(await decide(await getDb(), (await ctx.params).id, (await readJson(req)).decisions, by));
  } catch (error) {
    return errorResponse(error);
  }
}
