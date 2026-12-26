import { createHash, timingSafeEqual } from "node:crypto";

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Constant-time comparison (hashing first makes both buffers the same length). */
export function safeEqual(a: string, b: string) {
  return timingSafeEqual(digest(a), digest(b));
}

/** Checks an `Authorization: Basic …` header against BASIC_AUTH_USER / BASIC_AUTH_PASSWORD. */
export function validBasicAuth(header: string, password: string): boolean {
  if (!header.toLowerCase().startsWith("basic ")) return false;
  const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  const userOk = safeEqual(decoded.slice(0, separator), process.env.BASIC_AUTH_USER || "admin");
  const passwordOk = safeEqual(decoded.slice(separator + 1), password);
  return userOk && passwordOk;
}

/**
 * Name of the shared login when the request carries it. Browsers repeat a login they
 * once asked for, so on an instance with accounts it counts for scripts only:
 * people would otherwise stay the shared admin and never sign in as themselves.
 */
export function sharedLogin(headers: Headers, accounts: boolean): string | undefined {
  const password = process.env.BASIC_AUTH_PASSWORD;
  if (!password || !validBasicAuth(headers.get("authorization") ?? "", password)) return undefined;
  return accounts && headers.has("sec-fetch-site") ? undefined : process.env.BASIC_AUTH_USER || "admin";
}
