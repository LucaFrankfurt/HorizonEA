import { errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { decideCalls, undocumentedCalls } from "@/lib/connections/call-decisions";
import { getDb } from "@/lib/db/client";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/connections/:id/flows – calls the connection has found and nobody has documented. */
export async function GET(req: Request, ctx: Ctx) {
  try {
    await authorize(req, "editor");
    return json(await undocumentedCalls(await getDb(), (await ctx.params).id));
  } catch (error) {
    return errorResponse(error);
  }
}

/** POST /api/connections/:id/flows {decisions} – adds an interface for a call, ignores it or brings it back. */
export async function POST(req: Request, ctx: Ctx) {
  try {
    const by = await authorize(req, "editor");
    return json(await decideCalls(await getDb(), (await readJson(req)).decisions, by, (await ctx.params).id));
  } catch (error) {
    return errorResponse(error);
  }
}
