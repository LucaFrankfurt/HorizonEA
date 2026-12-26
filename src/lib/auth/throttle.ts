import { ApiError } from "../api/errors";
import { env } from "./config";

const WINDOW_MS = 15 * 60_000;
const MAX_KEYS = 10_000;

const attempts = new Map<string, { count: number; until: number }>();

/**
 * Counts an attempt and refuses it with 429 when there were too many. Call it
 * before the check, so that parallel guesses count as well, and
 * `forgetAttempts` after a success. Kept in memory: each replica counts for itself.
 */
export function countAttempt(key: string, limit: number) {
  const now = Date.now();
  const known = attempts.get(key);
  const entry = known && known.until > now ? known : { count: 0, until: now + WINDOW_MS };
  if (entry.count >= limit) {
    const seconds = Math.ceil((entry.until - now) / 1000);
    throw new ApiError(429, `Too many failed sign-ins. Try again in ${Math.ceil(seconds / 60)} minutes`, undefined, { retryAfter: seconds });
  }
  entry.count++;
  attempts.delete(key); // moves the key to the end, so that the oldest one goes first
  attempts.set(key, entry);
  if (attempts.size > MAX_KEYS) attempts.delete(attempts.keys().next().value!);
}

export const forgetAttempts = (key: string) => void attempts.delete(key);

/**
 * Network address of the caller. Every proxy adds the address it was called from
 * at the end of X-Forwarded-For, and clients can make up what stands before. With
 * several proxies in front, e.g. a CDN and Traefik, TRUSTED_PROXIES says how many:
 * the last entry would be the CDN for everybody.
 */
export function clientAddress(headers: Headers): string {
  const entries = (headers.get("x-forwarded-for") ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  const proxies = Math.max(1, Number.parseInt(env("TRUSTED_PROXIES") ?? "1", 10) || 1);
  return entries.at(-proxies) ?? entries[0] ?? "unknown";
}
