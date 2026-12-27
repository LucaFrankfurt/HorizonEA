import { getOAuthProtectedResourceMetadataUrl, oauthMetadataResponse, type OAuthMetadata } from "@modelcontextprotocol/server";
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from "jose";
import { ApiError } from "../api/errors";
import { findByIdentity, signInWithIdentity } from "../auth/accounts";
import { identityFromClaims } from "../auth/claims";
import { env, isLoopback, oidcSettings, type OidcSettings } from "../auth/config";
import { provider, signInError } from "../auth/oidc";
import type { Database } from "../db/client";
import type { User } from "../db/schema";
import { publicOrigin } from "../public-url";

/** Public address of the endpoint: the name of the resource that clients ask a token for. */
export const endpointUrl = (request: Request) => new URL("/api/mcp", publicOrigin(request));
export const metadataUrl = (request: Request) => getOAuthProtectedResourceMetadataUrl(endpointUrl(request));

/** Scopes a client should ask for. Some providers issue tokens for an API only with a scope of that API. */
export const mcpScopes = (oidc: OidcSettings) => env("MCP_OAUTH_SCOPES") ?? oidc.scopes;

/**
 * The provider that MCP clients sign in at. Google cannot be one: it registers
 * no clients by itself, and nobody else can check its access tokens. The endpoint
 * then works like without single sign-on.
 */
export function mcpProvider(): OidcSettings | undefined {
  const oidc = oidcSettings();
  return oidc?.google ? undefined : oidc;
}

/** Answers the protected resource metadata, for pages of any website: it is public and needs no login. */
export async function handleMetadataRequest(request: Request): Promise<Response> {
  const fail = (status: number, error: string) => Response.json({ error }, { status, headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" } });
  const oidc = mcpProvider();
  if (!oidc || process.env.MCP_ENABLED === "false") return fail(404, "MCP clients cannot sign in on this instance; they need a token");
  try {
    const response = oauthMetadataResponse(request, {
      oauthMetadata: (await provider(oidc)).serverMetadata() as OAuthMetadata,
      resourceServerUrl: endpointUrl(request),
      scopesSupported: mcpScopes(oidc).split(/\s+/),
      resourceName: "HorizonEA",
    });
    return response ?? fail(404, "Not found");
  } catch (error) {
    return fail(503, signInError(error).message);
  }
}

/**
 * The audience a token must carry. It is never taken from the Host header of a
 * public request: whoever holds a token made for another service could then name
 * that service in the header and use the token here.
 */
function expectedAudience(request: Request): string {
  const configured = env("MCP_OAUTH_AUDIENCE");
  if (configured) return configured;
  const url = endpointUrl(request);
  if (env("APP_URL") || isLoopback(url.hostname)) return url.href;
  console.error("[horizon-ea] MCP sign-in refused: set APP_URL to the public address of this app (or MCP_OAUTH_AUDIENCE), so that access tokens can be checked.");
  throw new ApiError(503, "Sign-in for MCP clients is not set up completely: an admin has to set APP_URL");
}

let keys: { uri: string; set: ReturnType<typeof createRemoteJWKSet> } | undefined;

const ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA", "Ed25519"];

/** Checks signature, issuer, audience and expiry of an access token. */
async function verify(token: string, audience: string, oidc: OidcSettings): Promise<JWTPayload> {
  try {
    const { issuer, jwks_uri: uri } = (await provider(oidc)).serverMetadata();
    if (!uri) throw new Error("The provider publishes no keys (jwks_uri)");
    if (keys?.uri !== uri) keys = { uri, set: createRemoteJWKSet(new URL(uri)) };
    const { payload } = await jwtVerify(token, keys.set, { issuer, audience, algorithms: ALGORITHMS, requiredClaims: ["sub", "exp"], clockTolerance: 30 });
    return payload;
  } catch (error) {
    // These codes mean that the provider's keys could not be loaded; every other one is about the token.
    const noKeys = ["ERR_JOSE_GENERIC", "ERR_JWKS_TIMEOUT", "ERR_JWKS_INVALID"];
    if (error instanceof errors.JOSEError && !noKeys.includes(error.code)) throw new ApiError(401, `The access token was refused: ${error.message}`);
    console.error(`[horizon-ea] MCP sign-in: identity provider unavailable: ${error instanceof Error ? error.message : error}`);
    throw new ApiError(503, "The identity provider does not answer, so the access token cannot be checked");
  }
}

/**
 * The account behind an access token, the same one the person has in the browser.
 * A token issued after the last sign-in counts as a new sign-in: it creates the
 * account when needed and takes over the role the provider names.
 */
export async function accountFromAccessToken(db: Database, token: string, request: Request, oidc: OidcSettings): Promise<User> {
  const claims = await verify(token, expectedAudience(request), oidc);
  const identity = identityFromClaims(claims, oidc);
  const known = await findByIdentity(db, identity);
  if (known && (known.lastLoginAt?.getTime() ?? 0) >= (claims.iat ?? 0) * 1000) {
    if (!known.active) throw new ApiError(403, "This account is deactivated");
    return known;
  }
  return signInWithIdentity(db, identity, oidc);
}
