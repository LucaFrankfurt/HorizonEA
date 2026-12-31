import type { NextRequest } from "next/server";
import { errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";
import { orderSteps } from "@/lib/flow-steps";

/** POST /api/flows/{id}/order {steps: [["id"], ["id", "id"]]} – puts all steps of the flow in this order; those in one list happen at the same time. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const by = await authorize(req, "editor");
    return json(await orderSteps(await getDb(), (await params).id, await readJson(req), by));
  } catch (error) {
    return errorResponse(error);
  }
}
