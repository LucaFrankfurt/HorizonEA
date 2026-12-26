import { localhostAllowedOrigins, originValidationResponse } from "@modelcontextprotocol/server";
import { toApiError } from "../api/errors";
import { authSettings } from "../auth/config";
import { API_TOKEN_PREFIX, bearerToken } from "../auth/cookies";
import type { Principal } from "../auth/principal";
import { tokenPrincipal } from "../auth/tokens";
import { safeEqual, sharedLogin } from "../credentials";
import { getDb } from "../db/client";
import { accountFromAccessToken, mcpScopes, metadataUrl } from "./oauth";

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
 * - `Authorization: Bearer hea_…`            → role of the API token
 * - `Authorization: Bearer <access token>`   → role of the account, when single sign-on is set up
 * - `Authorization: Basic …` (shared login)  → read and write, like the REST API
 * - no credential configured at all          → open, like the rest of the app
 *
 * The Origin check stops web pages from driving the endpoint (DNS rebinding,
 * cross-site requests). Bearer requests skip it: a browser never attaches such
 * a token by itself, while it does send Basic credentials automatically.
 * For the same reason the session cookie of the browser does not count here.
 */
export async function authorizeMcp(request: Request): Promise<Principal | Response> {
  const principal = (name: string, role: Principal["role"]): Principal => ({ id: null, name, role, source: "mcp" });
  const { MCP_TOKEN: writeToken, MCP_READ_TOKEN: readToken } = process.env;
  const settings = authSettings();
  const oidc = settings.mode === "accounts" ? settings.oidc : undefined;

  /** Where to sign in, for clients that can do it themselves (RFC 9728). */
  const challenge = (error?: string) => ({
    "WWW-Authenticate": [
      'Bearer realm="HorizonEA MCP"',
      ...(error ? [`error="${error}"`] : []),
      ...(oidc ? [`resource_metadata="${metadataUrl(request)}"`, `scope="${mcpScopes(oidc)}"`] : []),
    ].join(", "),
  });

  const bearer = bearerToken(request.headers);
  // Read-only wins when both variables hold the same value.
  if (bearer && readToken && safeEqual(bearer, readToken)) return principal("MCP read token", "viewer");
  if (bearer && writeToken && safeEqual(bearer, writeToken)) return principal("MCP token", "editor");
  if (settings.mode === "setup") return refuse(503, settings.problem);
  try {
    if (bearer?.startsWith(API_TOKEN_PREFIX)) return await tokenPrincipal(await getDb(), bearer, "mcp");
    if (bearer && oidc) {
      const user = await accountFromAccessToken(await getDb(), bearer, request, oidc);
      return { id: user.id, name: user.name, role: user.role, source: "mcp" };
    }
  } catch (error) {
    const { status, message } = toApiError(error);
    return refuse(status, message, status === 401 ? challenge("invalid_token") : {});
  }

  const login = sharedLogin(request.headers, false);
  if (!login && (settings.mode !== "open" || writeToken || readToken)) {
    const ways = `${oidc ? "sign in, or " : ""}send an MCP or API token (Authorization: Bearer) or the shared login (Authorization: Basic)`;
    return refuse(401, `Authentication required: ${ways}`, challenge(bearer && "invalid_token"));
  }
  return originValidationResponse(request, allowedOrigins()) ?? principal(login ?? "Anonymous", "admin");
}
