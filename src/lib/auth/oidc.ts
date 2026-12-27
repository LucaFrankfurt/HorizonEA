import * as client from "openid-client";
import type { Identity } from "./accounts";
import { claimAt, identityFromClaims, type Claims } from "./claims";
import type { OidcSettings } from "./config";
import { SignInError } from "./sign-in-errors";

let discovered: { key: string; provider: Promise<client.Configuration> } | undefined;

/** Uses the method the provider names; without one the standard says HTTP Basic. */
const clientAuthentication = (secret: string): client.ClientAuth => (as, ...rest) =>
  (as.token_endpoint_auth_methods_supported?.includes("client_secret_post") ? client.ClientSecretPost(secret) : client.ClientSecretBasic(secret))(as, ...rest);

/** The provider's endpoints and keys, from its discovery document. Asked once, and again after a failure. */
export function provider(oidc: OidcSettings): Promise<client.Configuration> {
  const key = JSON.stringify([oidc.issuer.href, oidc.clientId, oidc.clientSecret]);
  if (discovered?.key !== key) {
    const request = client.discovery(oidc.issuer, oidc.clientId, undefined, clientAuthentication(oidc.clientSecret), {
      timeout: 10,
      execute: [
        client.enableNonRepudiationChecks, // verifies the signature of the ID token
        ...(oidc.issuer.protocol === "http:" ? [client.allowInsecureRequests] : []), // localhost, see authSettings()
      ],
    });
    discovered = { key, provider: request };
    request.catch(() => {
      if (discovered?.provider === request) discovered = undefined;
    });
  }
  return discovered.provider;
}

/** What the browser has to bring back from the provider. Kept in a cookie until then. */
export interface SignInFlow {
  state: string;
  nonce: string;
  verifier: string;
}

export async function beginSignIn(oidc: OidcSettings, redirectUri: string): Promise<{ url: URL; flow: SignInFlow }> {
  const flow = { state: client.randomState(), nonce: client.randomNonce(), verifier: client.randomPKCECodeVerifier() };
  const url = client.buildAuthorizationUrl(await provider(oidc), {
    redirect_uri: redirectUri,
    scope: oidc.scopes,
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
    code_challenge_method: "S256",
    ...(oidc.google ? { prompt: "select_account" } : {}), // many people have a private account next to the one for work
  });
  return { url, flow };
}

/** Exchanges the code and returns who signed in. `callbackUrl` is the redirect URI with the provider's answer. */
export async function finishSignIn(oidc: OidcSettings, callbackUrl: URL, flow: SignInFlow): Promise<Identity> {
  if (callbackUrl.searchParams.get("state") !== flow.state) throw new SignInError("expired");
  const config = await provider(oidc);
  const tokens = await client.authorizationCodeGrant(config, callbackUrl, { expectedState: flow.state, expectedNonce: flow.nonce, pkceCodeVerifier: flow.verifier });
  const idToken = tokens.claims()!;
  let claims: Claims = idToken;
  // Some providers keep the ID token small and answer the rest on request.
  const incomplete = !claims.email || (oidc.roleClaim && claimAt(claims, oidc.roleClaim) === undefined);
  if (incomplete && config.serverMetadata().userinfo_endpoint) claims = { ...(await client.fetchUserInfo(config, tokens.access_token, idToken.sub)), ...claims };
  const identity = identityFromClaims(claims, oidc);
  // Somebody without the claim has lost their role, so an earlier one must not stay.
  return { ...identity, role: identity.role ?? (oidc.roleClaim ? oidc.defaultRole : undefined) };
}

/** Finds the message for the sign-in page. What the provider said goes to the log, not to the browser. */
export function signInError(error: unknown): SignInError {
  if (error instanceof SignInError) return error;
  if (error instanceof client.AuthorizationResponseError && error.error === "access_denied") return new SignInError("cancelled");
  // Only messages: the errors can carry tokens.
  const { message, code, cause, ...answer } = error as { message?: string; code?: string; cause?: { message?: string }; error?: string; error_description?: string };
  console.error(`[horizon-ea] Single sign-on failed: ${[message, cause?.message, answer.error, answer.error_description, code].filter(Boolean).join(" – ")}`);
  return new SignInError(error instanceof TypeError || code === "OAUTH_TIMEOUT" ? "unavailable" : "failed");
}
