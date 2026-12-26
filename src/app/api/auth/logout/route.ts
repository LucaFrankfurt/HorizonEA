import type { NextRequest } from "next/server";
import { errorResponse, json } from "@/lib/api/crud";
import { SESSION_COOKIE, sessionToken } from "@/lib/auth/cookies";
import { cookieOptions, endSession } from "@/lib/auth/sessions";
import { getDb } from "@/lib/db/client";

/** POST /api/auth/logout – ends the session of this browser. */
export async function POST(req: NextRequest) {
  try {
    const session = sessionToken(req.headers);
    if (session) await endSession(await getDb(), session);
    const response = json({ signedOut: true });
    response.cookies.set(SESSION_COOKIE, "", { ...cookieOptions(req), path: "/", maxAge: 0 });
    return response;
  } catch (error) {
    return errorResponse(error);
  }
}
