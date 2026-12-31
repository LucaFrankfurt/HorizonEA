import type { NextRequest } from "next/server";
import { errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { linkDataObjects } from "@/lib/data-objects";
import { getDb } from "@/lib/db/client";

/** POST /api/data-objects/link {dataObjects: [{name, classification, personalData, interfaces: [{id, direction, notes}]}]} – creates what does not exist yet and links it, all or nothing. */
export async function POST(req: NextRequest) {
  try {
    const by = await authorize(req, "editor");
    return json(await linkDataObjects(await getDb(), await readJson(req), by));
  } catch (error) {
    return errorResponse(error);
  }
}
