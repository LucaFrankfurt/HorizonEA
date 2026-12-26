import { errorResponse, json } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";
import { runEolDigest } from "@/lib/notifications";

/** GET /api/jobs/eol-digest – what the next digest would report. Sends nothing. */
export async function GET(req: Request) {
  try {
    await authorize(req, "viewer");
    return json(await runEolDigest(await getDb(), { dryRun: true }));
  } catch (error) {
    return errorResponse(error);
  }
}

/** POST /api/jobs/eol-digest – sends the digest now instead of waiting for the daily run. */
export async function POST(req: Request) {
  try {
    await authorize(req, "editor");
    return json(await runEolDigest(await getDb()));
  } catch (error) {
    return errorResponse(error);
  }
}
