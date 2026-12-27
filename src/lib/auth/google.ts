import type { Identity } from "./accounts";
import type { Claims } from "./claims";

/**
 * Google as the identity provider. Everybody can have a Google account, so
 * signing in there says who somebody is, but not that they belong here.
 */
export const GOOGLE_ISSUER = new URL("https://accounts.google.com");

export interface GoogleSettings {
  /** Workspace domains whose people get an account at the first sign-in. Everybody else needs a prepared one. */
  allowedDomains: string[];
}

/** By host, so that the address of Google's discovery document counts as well. */
export const isGoogle = (issuer: URL) => issuer.host === GOOGLE_ISSUER.host;

export const isDomain = (value: string) => /^([a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(value);

const GMAIL = /@(gmail|googlemail)\.com$/i;

/**
 * What Google's claims say about an address that belongs to them.
 *
 * Google vouches for addresses of its own only: Gmail, and those of a Workspace,
 * which it names in `hd`. Any other address was confirmed once, when the account
 * was made, and may belong to somebody else today.
 * https://developers.google.com/identity/gsi/web/guides/verify-google-id-token
 */
export function googleIdentity(claims: Claims, { email = "", emailVerified }: Pick<Identity, "email" | "emailVerified">, { allowedDomains }: GoogleSettings) {
  const workspace = typeof claims.hd === "string" ? claims.hd.toLowerCase() : "";
  const isGmail = GMAIL.test(email);
  return {
    emailVerified: emailVerified && (isGmail || workspace !== ""),
    // Older German accounts have both forms of the address.
    otherEmail: isGmail ? email.replace(GMAIL, (_, name: string) => (name.toLowerCase() === "gmail" ? "@googlemail.com" : "@gmail.com")) : undefined,
    mayJoin: allowedDomains.includes(workspace),
  };
}
