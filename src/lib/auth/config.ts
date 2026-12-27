import { ROLES, type Role } from "../domain";
import { GOOGLE_ISSUER, isDomain, isGoogle, type GoogleSettings } from "./google";

export interface OidcSettings {
  issuer: URL;
  clientId: string;
  clientSecret: string;
  scopes: string;
  /** Claim that decides the role, e.g. "groups" or "realm_access.roles". Without it admins assign the roles. */
  roleClaim?: string;
  /** Claim values that stand for a role. */
  roleValues: Record<Role, string[]>;
  /** Role of new accounts, and of everyone the claim gives no role. */
  defaultRole: Role;
  /** Links accounts by e-mail address although the provider does not confirm the address, as Entra ID does. */
  trustEmail: boolean;
  /** Only when Google is the provider: it has rules of its own. */
  google?: GoogleSettings;
}

export type AuthSettings =
  /** Nothing is served until `problem` is solved. */
  | { mode: "setup"; problem: string }
  | { mode: "accounts"; oidc?: OidcSettings; firstAdmin?: { email: string; password?: string } }
  /** One shared login with all rights (HTTP Basic Auth). */
  | { mode: "basic" }
  | { mode: "open" };

export const MIN_PASSWORD_LENGTH = 8;

const NO_LOGIN =
  "This instance runs in production without a login, so it does not show any data. Set OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET for single sign-on, or GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and ADMIN_EMAIL to sign in with Google, or ADMIN_EMAIL and ADMIN_PASSWORD for a first local admin, or BASIC_AUTH_PASSWORD for one shared login, and restart the app. Set AUTH_DISABLED=true only if something in front of the app already controls who gets in.";

/** Empty variables count as unset: docker compose passes on optional ones that way. */
export const env = (name: string) => process.env[name]?.trim() || undefined;

export const isLoopback = (hostname: string) => ["localhost", "127.0.0.1", "[::1]"].includes(hostname);

/** The value as an address; null when it is none. */
const urlOf = (name: string) => (env(name) === undefined ? undefined : URL.canParse(env(name)!) ? new URL(env(name)!) : null);

const list = (name: string, fallback = "") => (env(name) ?? fallback).split(",").map((value) => value.trim()).filter(Boolean);

const GOOGLE_NAMES = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"];
const OIDC_NAMES = ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET"];

/**
 * Which login protects this instance. Read on every request, so nothing in here
 * may be slow. A login that is set up only halfway is a problem and not ignored:
 * the instance would otherwise be open, or keep a login someone meant to replace.
 */
export function authSettings(): AuthSettings {
  const setup = (problem: string): AuthSettings => ({ mode: "setup", problem });
  const appUrl = urlOf("APP_URL");
  if (appUrl !== undefined && !/^https?:$/.test(appUrl?.protocol ?? "")) return setup("APP_URL must be the public address of this app, e.g. https://ea.example.com");

  const withGoogle = [...GOOGLE_NAMES, "GOOGLE_ALLOWED_DOMAINS"].some(env);
  const withOidc = OIDC_NAMES.some(env);
  let oidc: OidcSettings | undefined;
  if (withGoogle && withOidc) {
    return setup(`Two kinds of single sign-on are set up. Use only one: ${GOOGLE_NAMES.join(" and ")} for Google, or ${OIDC_NAMES.join(", ")} for another provider`);
  }
  if (withGoogle || withOidc) {
    const missing = (withGoogle ? GOOGLE_NAMES : OIDC_NAMES).filter((name) => !env(name));
    if (missing.length) return setup(`${withGoogle ? "Sign-in with Google" : "Single sign-on"} is set up only in part. Missing: ${missing.join(", ")}`);
    const allowedDomains = list("GOOGLE_ALLOWED_DOMAINS").map((domain) => domain.toLowerCase());
    if (!allowedDomains.every(isDomain)) return setup("GOOGLE_ALLOWED_DOMAINS must be a list of domains separated by commas, e.g. example.com, example.org");
    const issuer = withGoogle ? GOOGLE_ISSUER : urlOf("OIDC_ISSUER");
    if (!issuer || !(issuer.protocol === "https:" || (issuer.protocol === "http:" && isLoopback(issuer.hostname)))) {
      return setup("OIDC_ISSUER must be an https:// address (http:// works for localhost only)");
    }
    const defaultRole = (env("OIDC_DEFAULT_ROLE") ?? "viewer") as Role;
    if (!ROLES.includes(defaultRole)) return setup(`OIDC_DEFAULT_ROLE must be one of: ${ROLES.join(", ")}`);
    oidc = {
      issuer,
      clientId: env(withGoogle ? "GOOGLE_CLIENT_ID" : "OIDC_CLIENT_ID")!,
      clientSecret: env(withGoogle ? "GOOGLE_CLIENT_SECRET" : "OIDC_CLIENT_SECRET")!,
      scopes: env("OIDC_SCOPES") ?? "openid profile email",
      roleClaim: env("OIDC_ROLE_CLAIM"),
      roleValues: { admin: list("OIDC_ADMIN_VALUES", "admin"), editor: list("OIDC_EDITOR_VALUES", "editor"), viewer: list("OIDC_VIEWER_VALUES", "viewer") },
      defaultRole,
      trustEmail: env("OIDC_TRUST_EMAIL")?.toLowerCase() === "true",
      google: isGoogle(issuer) ? { allowedDomains } : undefined,
    };
  }

  const email = env("ADMIN_EMAIL");
  const password = process.env.ADMIN_PASSWORD || undefined;
  if (password && !email) return setup("ADMIN_PASSWORD is set, but ADMIN_EMAIL is missing");
  if (email && !email.includes("@")) return setup("ADMIN_EMAIL must be an e-mail address");
  if (email && !password && !oidc) return setup("ADMIN_EMAIL is set, but ADMIN_PASSWORD is missing");
  if (password && password.length < MIN_PASSWORD_LENGTH) return setup(`ADMIN_PASSWORD needs at least ${MIN_PASSWORD_LENGTH} characters`);

  if (oidc || email) return { mode: "accounts", oidc, firstAdmin: email ? { email, password } : undefined };
  if (process.env.BASIC_AUTH_PASSWORD) return { mode: "basic" };
  return process.env.NODE_ENV === "production" && env("AUTH_DISABLED") !== "true" ? setup(NO_LOGIN) : { mode: "open" };
}

/** The identity provider, when single sign-on is set up. */
export function oidcSettings(): OidcSettings | undefined {
  const settings = authSettings();
  return settings.mode === "accounts" ? settings.oidc : undefined;
}
