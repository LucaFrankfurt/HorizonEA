import { NextResponse, type NextRequest } from "next/server";
import { validBasicAuth } from "./lib/credentials";
import { isCrossSite } from "./lib/request-origin";

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Refuses writes that a browser sends on behalf of another website, and adds
 * optional HTTP Basic Auth for the whole app (UI and API).
 *
 * Enabled when BASIC_AUTH_PASSWORD is set (user: BASIC_AUTH_USER, default "admin").
 * The Coolify compose file sets the password from a generated secret, so a
 * public deployment is protected by default. /api/health stays open for
 * container health checks. /api/mcp authenticates in its route handler, because
 * it also accepts Bearer tokens (src/lib/mcp/auth.ts).
 */
export function proxy(request: NextRequest) {
  if (request.nextUrl.pathname === "/api/mcp") return NextResponse.next();
  if (!READS.has(request.method) && isCrossSite(request.headers)) {
    return NextResponse.json({ error: "Requests from other websites cannot change data" }, { status: 403 });
  }
  const password = process.env.BASIC_AUTH_PASSWORD;
  if (!password) return NextResponse.next();
  if (validBasicAuth(request.headers.get("authorization") ?? "", password)) return NextResponse.next();

  return new NextResponse("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="HorizonEA", charset="UTF-8"', "Cache-Control": "no-store" },
  });
}

export const config = {
  // Everything except the health probe and static build assets.
  matcher: ["/((?!api/health|_next/static|_next/image|robots\\.txt).*)"],
};
