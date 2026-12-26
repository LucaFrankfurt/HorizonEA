import type { NextRequest } from "next/server";
import { signInWithIdentity } from "@/lib/auth/accounts";
import { oidcSettings } from "@/lib/auth/config";
import { sessionToken } from "@/lib/auth/cookies";
import { finishSignIn, signInError } from "@/lib/auth/oidc";
import { callbackUrl, FLOW_COOKIE, flowCookieOptions, readFlow, redirectTo, toLogin } from "@/lib/auth/oidc-flow";
import { startSession } from "@/lib/auth/sessions";
import { SignInError } from "@/lib/auth/sign-in-errors";
import { getDb } from "@/lib/db/client";
import { pathWithinApp } from "@/lib/public-url";

/** GET /api/auth/oidc/callback – the browser returns from the identity provider. */
export async function GET(req: NextRequest) {
  const oidc = oidcSettings();
  const flow = readFlow(req.cookies.get(FLOW_COOKIE)?.value);
  const next = pathWithinApp(flow?.next);
  if (!oidc) return toLogin(next);
  let response;
  try {
    if (!flow) throw new SignInError("expired");
    const url = callbackUrl(req);
    url.search = req.nextUrl.search;
    const identity = await finishSignIn(oidc, url, flow);
    const db = await getDb();
    const user = await signInWithIdentity(db, identity, oidc);
    response = redirectTo(next);
    await startSession(db, req, response, user, sessionToken(req.headers));
  } catch (error) {
    response = toLogin(next, signInError(error).code);
  }
  response.cookies.set(FLOW_COOKIE, "", { ...flowCookieOptions(req), maxAge: 0 });
  return response;
}
