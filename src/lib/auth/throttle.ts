import { ApiError } from "../api/errors";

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
