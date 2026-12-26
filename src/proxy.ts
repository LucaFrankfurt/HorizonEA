import { NextResponse, type NextRequest } from "next/server";
import { validBasicAuth } from "./lib/credentials";

/**
 * Optional HTTP Basic Auth for the whole app (UI and API).
 *
 * Enabled when BASIC_AUTH_PASSWORD is set (user: BASIC_AUTH_USER, default "admin").
 * The Coolify compose file sets the password from a generated secret, so a
 * public deployment is protected by default. /api/health stays open for
 * container health checks. /api/mcp authenticates in its route handler, because
 * it also accepts Bearer tokens (src/lib/mcp/auth.ts).
 */
export function proxy(request: NextRequest) {
  const password = process.env.BASIC_AUTH_PASSWORD;
  if (!password || request.nextUrl.pathname === "/api/mcp") return NextResponse.next();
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
