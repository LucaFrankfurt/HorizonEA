import { NextResponse, type NextRequest } from "next/server";
import { authSettings } from "./lib/auth/config";
import { API_TOKEN_PREFIX, bearerToken, PATH_HEADER, SESSION_COOKIE } from "./lib/auth/cookies";
import { setupPage } from "./lib/auth/setup-page";
import { sharedLogin } from "./lib/credentials";
import { isCrossSite } from "./lib/request-origin";

const READS = new Set(["GET", "HEAD", "OPTIONS"]);
const NO_STORE = { "Cache-Control": "no-store" };

/** Reachable without a session when there are accounts: signing in itself. */
const isSignIn = (pathname: string) => pathname === "/login" || pathname === "/icon.svg" || pathname.startsWith("/api/auth/");

/**
 * Refuses writes that a browser sends on behalf of another website, and turns
 * away everybody who brings no login at all. Whether a session or an API token
 * is valid is checked behind this point, by `authenticate()` in every route
 * handler and page (src/lib/auth/request.ts).
 *
 * /api/health stays open for container health checks. /api/mcp authenticates in
 * its route handler, because it also accepts other tokens (src/lib/mcp/auth.ts),
 * and MCP clients read the documents under /.well-known before they sign in.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname === "/api/mcp" || pathname.startsWith("/.well-known/")) return NextResponse.next();
  const isApi = pathname.startsWith("/api/");
  const settings = authSettings();
  if (settings.mode === "setup") {
    if (isApi) return NextResponse.json({ error: settings.problem }, { status: 503, headers: NO_STORE });
    return new NextResponse(setupPage(settings.problem), { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", ...NO_STORE } });
  }
  if (!READS.has(request.method) && isCrossSite(request.headers)) {
    return NextResponse.json({ error: "Requests from other websites cannot change data" }, { status: 403 });
  }
  if (settings.mode === "open") return NextResponse.next();
  if (sharedLogin(request.headers, settings.mode === "accounts")) return NextResponse.next();
  if (isApi && bearerToken(request.headers)?.startsWith(API_TOKEN_PREFIX)) return NextResponse.next();

  if (settings.mode === "accounts") {
    if (isSignIn(pathname) || request.cookies.has(SESSION_COOKIE)) {
      const headers = new Headers(request.headers);
      headers.set(PATH_HEADER, pathname + search);
      return NextResponse.next({ request: { headers } });
    }
    // Never asks for Basic credentials: the browser would open its own dialog instead of the sign-in page.
    if (isApi) return NextResponse.json({ error: "Sign in to continue" }, { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="HorizonEA"', ...NO_STORE } });
    const login = new URL("/login", request.url);
    if (pathname !== "/") login.searchParams.set("next", pathname + search);
    return NextResponse.redirect(login);
  }

  return new NextResponse("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="HorizonEA", charset="UTF-8"', ...NO_STORE },
  });
}

export const config = {
  // Everything except the health probe and static build assets.
  matcher: ["/((?!api/health|_next/static|_next/image|robots\\.txt).*)"],
};
