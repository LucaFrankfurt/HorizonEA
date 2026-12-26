import { NextResponse, type NextRequest } from "next/server";
import { oidcSettings } from "@/lib/auth/config";
import { beginSignIn, signInError } from "@/lib/auth/oidc";
import { callbackUrl, FLOW_COOKIE, flowCookieOptions, toLogin } from "@/lib/auth/oidc-flow";
import { pathWithinApp } from "@/lib/public-url";

/** GET /api/auth/oidc?next=/path – sends the browser to the identity provider. */
export async function GET(req: NextRequest) {
  const oidc = oidcSettings();
  const next = pathWithinApp(req.nextUrl.searchParams.get("next"));
  if (!oidc) return toLogin(next);
  try {
    const { url, flow } = await beginSignIn(oidc, callbackUrl(req).href);
    const response = new NextResponse(null, { status: 303, headers: { Location: url.href, "Cache-Control": "no-store" } });
    response.cookies.set(FLOW_COOKIE, Buffer.from(JSON.stringify({ ...flow, next })).toString("base64url"), flowCookieOptions(req));
    return response;
  } catch (error) {
    return toLogin(next, signInError(error).code);
  }
}
