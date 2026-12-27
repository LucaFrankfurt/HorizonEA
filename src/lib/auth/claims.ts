import { ROLES, type Role } from "../domain";
import type { Identity } from "./accounts";
import type { OidcSettings } from "./config";
import { googleIdentity } from "./google";

export type Claims = Record<string, unknown>;

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/** Reads a claim by its name ("https://example.com/roles") or by its path ("realm_access.roles"). */
export function claimAt(claims: Claims, name: string): unknown {
  if (name in claims) return claims[name];
  return name.split(".").reduce<unknown>((value, key) => (value && typeof value === "object" ? (value as Claims)[key] : undefined), claims);
}

/** The highest role the claim gives; undefined when no claim is configured or the token does not have it. */
export function roleFromClaims(claims: Claims, { roleClaim, roleValues, defaultRole }: OidcSettings): Role | undefined {
  const claim = roleClaim && claimAt(claims, roleClaim);
  if (claim === undefined || claim === null || claim === "") return undefined;
  const values = new Set((Array.isArray(claim) ? claim : [claim]).map(String));
  return ROLES.toReversed().find((role) => roleValues[role].some((value) => values.has(value))) ?? defaultRole;
}

export function identityFromClaims(claims: Claims, oidc: OidcSettings): Identity {
  const email = text(claims.email);
  const emailVerified = claims.email_verified === true || claims.email_verified === "true";
  return {
    issuer: String(claims.iss),
    subject: String(claims.sub),
    email,
    name: text(claims.name) ?? text(claims.preferred_username),
    role: roleFromClaims(claims, oidc),
    // OIDC_TRUST_EMAIL is not for Google, which says itself what it knows about an address.
    ...(oidc.google ? googleIdentity(claims, { email, emailVerified }, oidc.google) : { emailVerified: emailVerified || oidc.trustEmail, mayJoin: true }),
  };
}
