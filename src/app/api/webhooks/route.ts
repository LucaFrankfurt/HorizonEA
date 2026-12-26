import { errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";
import { createWebhook, listWebhooks } from "@/lib/webhook-admin";

export async function GET(req: Request) {
  try {
    await authorize(req, "admin");
    return json(await listWebhooks(await getDb()));
  } catch (error) {
    return errorResponse(error);
  }
}

/** The answer is the only one that contains the secret. */
export async function POST(req: Request) {
  try {
    await authorize(req, "admin");
    return json(await createWebhook(await getDb(), await readJson(req)), 201);
  } catch (error) {
    return errorResponse(error);
  }
}
