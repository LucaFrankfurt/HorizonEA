import type { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, errorResponse, expectedRevisions, json, readJson } from "@/lib/api/crud";
import { getRecord } from "@/lib/api/records";
import { authorize } from "@/lib/auth/request";
import { completeInitiative, planCompletion } from "@/lib/completion";
import { loadModelFrom } from "@/lib/data/portfolio";
import { getDb } from "@/lib/db/client";
import { zodIssues } from "@/lib/validation";

type Ctx = { params: Promise<{ id: string }> };
const schema = z.strictObject({ accept: z.array(z.string()).max(5000) });

/** GET /api/initiatives/:id/complete – what completing the initiative would change in the landscape. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    await authorize(req, "viewer");
    const db = await getDb();
    const { id, revision } = await getRecord(db, "initiative", (await ctx.params).id);
    return json({ revision, steps: planCompletion(await loadModelFrom(db), String(id)) });
  } catch (error) {
    return errorResponse(error);
  }
}

/** POST /api/initiatives/:id/complete {accept: [step ids]} – completes it and applies the accepted steps, all or none. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const by = await authorize(req, "editor");
    const parsed = schema.safeParse(await readJson(req));
    if (!parsed.success) throw new ApiError(422, "Validation failed", zodIssues(parsed.error));
    return json(await completeInitiative(await getDb(), (await ctx.params).id, parsed.data.accept, by, expectedRevisions(req)));
  } catch (error) {
    return errorResponse(error);
  }
}
