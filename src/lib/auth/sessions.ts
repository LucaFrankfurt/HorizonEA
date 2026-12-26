import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lte } from "drizzle-orm";
import type { NextResponse } from "next/server";
import type { Database } from "../db/client";
import { sessions, users, type User } from "../db/schema";
import { publicOrigin } from "../public-url";
import { SESSION_COOKIE } from "./cookies";

const HOUR = 3_600_000;
/** A session ends after a week without a visit, and after 30 days in any case. */
const IDLE_MS = 7 * 24 * HOUR;
const MAX_MS = 30 * 24 * HOUR;

/** Sessions and API tokens are long random values, so a plain hash is enough to store them safely. */
export const hashToken = (value: string) => createHash("sha256").update(value).digest("hex");

export async function createSession(db: Database, userId: string): Promise<string> {
  const now = Date.now();
  await db.delete(sessions).where(lte(sessions.expiresAt, new Date(now)));
  const value = randomBytes(32).toString("base64url");
  await db.insert(sessions).values({ tokenHash: hashToken(value), userId, createdAt: new Date(now), expiresAt: new Date(now + IDLE_MS) });
  return value;
}

/** The active user behind a session. Read on every request, so a new role or a deactivation counts at once. */
export async function sessionUser(db: Database, value: string): Promise<User | null> {
  const now = Date.now();
  const tokenHash = hashToken(value);
  const [row] = await db
    .select({ user: users, session: sessions })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date(now)), eq(users.active, true)));
  if (!row) return null;
  const expiresAt = Math.min(now + IDLE_MS, row.session.createdAt.getTime() + MAX_MS);
  // Written once per hour at most: pages and their data arrive in many small requests.
  if (expiresAt - row.session.expiresAt.getTime() > HOUR) await db.update(sessions).set({ expiresAt: new Date(expiresAt) }).where(eq(sessions.tokenHash, tokenHash));
  return row.user;
}

export const endSession = (db: Database, value: string) => db.delete(sessions).where(eq(sessions.tokenHash, hashToken(value)));

export const endSessionsOf = (db: Database, userId: string) => db.delete(sessions).where(eq(sessions.userId, userId));

/** For every cookie of the sign-in: out of reach for scripts and other websites, and HTTPS only where the app uses it. */
export const cookieOptions = (request: Request) => ({ httpOnly: true, sameSite: "lax", secure: publicOrigin(request).startsWith("https:") }) as const;

/** Signs the user in with a new session. The one the browser had before ends. */
export async function startSession(db: Database, request: Request, response: NextResponse, user: User, previous?: string) {
  if (previous) await endSession(db, previous);
  response.cookies.set(SESSION_COOKIE, await createSession(db, user.id), { ...cookieOptions(request), path: "/", maxAge: MAX_MS / 1000 });
}
