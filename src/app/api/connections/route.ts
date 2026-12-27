import { errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { createConnection, listConnections } from "@/lib/connections/store";
import { getDb } from "@/lib/db/client";

export async function GET(req: Request) {
  try {
    await authorize(req, "editor");
    return json(await listConnections(await getDb()));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: Request) {
  try {
    await authorize(req, "admin");
    return json(await createConnection(await getDb(), await readJson(req)), 201);
  } catch (error) {
    return errorResponse(error);
  }
}
