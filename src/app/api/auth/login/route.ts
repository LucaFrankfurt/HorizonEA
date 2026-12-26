import type { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, errorResponse, json, readJson } from "@/lib/api/crud";
import { signInWithPassword } from "@/lib/auth/accounts";
import { clientAddress } from "@/lib/auth/throttle";
import { authSettings } from "@/lib/auth/config";
import { sessionToken } from "@/lib/auth/cookies";
import { startSession } from "@/lib/auth/sessions";
import { getDb } from "@/lib/db/client";

const credentials = z.object({ email: z.string().min(1).max(254), password: z.string().min(1).max(1000) });

/** Anybody can call this route, so it reads next to nothing. */
const MAX_LOGIN_BYTES = 16 * 1024;

/** POST /api/auth/login – signs in with e-mail address and password. */
export async function POST(req: NextRequest) {
  try {
    if (authSettings().mode !== "accounts") throw new ApiError(404, "There are no user accounts on this instance");
    const input = credentials.safeParse(await readJson(req, MAX_LOGIN_BYTES));
    if (!input.success) throw new ApiError(400, "Enter your e-mail address and password");
    const db = await getDb();
    const user = await signInWithPassword(db, input.data.email, input.data.password, clientAddress(req.headers));
    const response = json({ name: user.name, role: user.role });
    await startSession(db, req, response, user, sessionToken(req.headers));
    return response;
  } catch (error) {
    const response = errorResponse(error);
    if (error instanceof ApiError && error.details?.retryAfter) response.headers.set("Retry-After", String(error.details.retryAfter));
    return response;
  }
}
