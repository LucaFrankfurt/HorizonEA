import type { NextRequest } from "next/server";
import { errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";
import { flowFromWay } from "@/lib/flow-steps";

/** POST /api/data-objects/{id}/flow {name, …, state} – creates a flow with a step for every interface that carries the data object. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const by = await authorize(req, "editor");
    return json(await flowFromWay(await getDb(), (await params).id, await readJson(req), by), 201);
  } catch (error) {
    return errorResponse(error);
  }
}
