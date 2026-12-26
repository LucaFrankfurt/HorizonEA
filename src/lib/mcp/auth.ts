import { localhostAllowedOrigins, originValidationResponse } from "@modelcontextprotocol/server";
import { safeEqual, validBasicAuth } from "../credentials";
import type { Principal } from "../auth/principal";

const refuse = (status: number, message: string, headers: Record<string, string> = {}) =>
  Response.json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }, { status, headers: { "Cache-Control": "no-store", ...headers } });

/** Host names from MCP_ALLOWED_ORIGINS; accepts bare hosts and full origins. */
function allowedOrigins() {
  const configured = (process.env.MCP_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => (/^https?:\/\//i.test(entry) && URL.canParse(entry) ? new URL(entry).hostname : entry.toLowerCase()));
  return [...localhostAllowedOrigins(), ...configured];
}

/**
 * Decides what a request to the MCP endpoint may do.
 *
 * - `Authorization: Bearer <MCP_READ_TOKEN>` → read-only
 * - `Authorization: Bearer <MCP_TOKEN>`      → read and write
 * - `Authorization: Basic …` (the app login) → read and write, like the REST API
 * - no credential configured at all          → open, like the rest of the app
 *
 * The Origin check stops web pages from driving the endpoint (DNS rebinding,
 * cross-site requests). Bearer requests skip it: a browser never attaches such
 * a token by itself, while it does send Basic credentials automatically.
 */
export function authorizeMcp(request: Request): Principal | Response {
  const principal = (name: string, role: Principal["role"]): Principal => ({ id: null, name, role, source: "mcp" });
  const { BASIC_AUTH_PASSWORD: password, MCP_TOKEN: writeToken, MCP_READ_TOKEN: readToken } = process.env;
  const header = request.headers.get("authorization") ?? "";

  const bearer = /^bearer\s+(.+)$/i.exec(header.trim())?.[1];
  if (bearer) {
    // Read-only wins when both variables hold the same value.
    if (readToken && safeEqual(bearer, readToken)) return principal("MCP read token", "viewer");
    if (writeToken && safeEqual(bearer, writeToken)) return principal("MCP token", "editor");
  }

  const authenticated = !!password && validBasicAuth(header, password);
  const open = !password && !writeToken && !readToken;
  if (!authenticated && !open) {
    return refuse(401, "Authentication required: send an MCP token (Authorization: Bearer) or the app login (Authorization: Basic)", { "WWW-Authenticate": 'Bearer realm="HorizonEA MCP"' });
  }
  return originValidationResponse(request, allowedOrigins()) ?? principal(authenticated ? process.env.BASIC_AUTH_USER || "admin" : "Anonymous", "admin");
}
