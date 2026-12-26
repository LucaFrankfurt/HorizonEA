import { errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { createToken, listTokens } from "@/lib/auth/tokens";
import { getDb } from "@/lib/db/client";

/** GET /api/tokens – all API tokens, without their values. */
export async function GET(req: Request) {
  try {
    await authorize(req, "admin");
    return json(await listTokens(await getDb()));
  } catch (error) {
    return errorResponse(error);
  }
}

/** POST /api/tokens – { name, role, expiresOn? }; the answer is the only place that ever shows the token. */
export async function POST(req: Request) {
  try {
    const by = await authorize(req, "admin");
    return json(await createToken(await getDb(), await readJson(req), by), { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
