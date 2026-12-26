import { NextResponse } from "next/server";
import { publicOrigin } from "../public-url";
import type { SignInFlow } from "./oidc";
import { cookieOptions } from "./sessions";
import type { SignInErrorCode } from "./sign-in-errors";

/** HTTP side of the sign-in at the identity provider: its address here and the cookie that carries the flow. */
export const FLOW_COOKIE = "horizon_sign_in";
const CALLBACK_PATH = "/api/auth/oidc/callback";

export const callbackUrl = (request: Request) => new URL(CALLBACK_PATH, publicOrigin(request));

export const flowCookieOptions = (request: Request) => ({ ...cookieOptions(request), path: "/api/auth/oidc", maxAge: 600 });

export function readFlow(cookie: string | undefined): (SignInFlow & { next: string }) | undefined {
  try {
    return cookie ? JSON.parse(Buffer.from(cookie, "base64url").toString("utf8")) : undefined;
  } catch {
    return undefined;
  }
}

/** Relative on purpose: the app does not always know its public address, the browser does. */
export const redirectTo = (path: string) => new NextResponse(null, { status: 303, headers: { Location: path, "Cache-Control": "no-store" } });

export const toLogin = (next: string, error?: SignInErrorCode) => redirectTo(`/login?${new URLSearchParams({ next, ...(error ? { error } : {}) })}`);
