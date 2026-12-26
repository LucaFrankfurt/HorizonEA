import { errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { createUser, listUsers } from "@/lib/auth/users";
import { getDb } from "@/lib/db/client";

/** GET /api/users – all accounts. */
export async function GET(req: Request) {
  try {
    await authorize(req, "admin");
    return json(await listUsers(await getDb()));
  } catch (error) {
    return errorResponse(error);
  }
}

/** POST /api/users – { email, name, role, password? } */
export async function POST(req: Request) {
  try {
    await authorize(req, "admin");
    return json(await createUser(await getDb(), await readJson(req)), 201);
  } catch (error) {
    return errorResponse(error);
  }
}
