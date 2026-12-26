import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import { z } from "zod";
import { ApiError } from "../api/errors";
import { isISODate, parseISO, todayISO } from "../dates";
import type { Database } from "../db/client";
import { apiTokens, type ApiToken } from "../db/schema";
import { ROLES } from "../domain";
import { zodIssues } from "../validation";
import { API_TOKEN_PREFIX } from "./cookies";
import type { Principal } from "./principal";
import { hashToken } from "./sessions";

const MINUTE = 60_000;
const DAY = 86_400_000;

const tokenSchema = z.strictObject({
  name: z.string({ error: "Required" }).trim().min(1, "Required").max(100),
  role: z.enum(ROLES, { error: () => `Must be one of: ${ROLES.join(", ")}` }).default("viewer"),
  /** Last day on which the token works (UTC). */
  expiresOn: z
    .string()
    .refine(isISODate, "Use the format YYYY-MM-DD")
    .refine((day) => day >= todayISO(), "Must not be in the past")
    .nullish(),
});

/** What admins see: everything but the hash. */
const visible = {
  id: apiTokens.id,
  name: apiTokens.name,
  prefix: apiTokens.prefix,
  role: apiTokens.role,
  createdBy: apiTokens.createdBy,
  expiresAt: apiTokens.expiresAt,
  lastUsedAt: apiTokens.lastUsedAt,
  createdAt: apiTokens.createdAt,
};
export type VisibleToken = Omit<ApiToken, "tokenHash">;

export const listTokens = (db: Database): Promise<VisibleToken[]> => db.select(visible).from(apiTokens).orderBy(desc(apiTokens.createdAt));

/** Creates a token. Its value is in the answer and nowhere else: only the hash is stored. */
export async function createToken(db: Database, input: unknown, by: Principal): Promise<VisibleToken & { token: string }> {
  const parsed = tokenSchema.safeParse(input);
  if (!parsed.success) throw new ApiError(422, "Validation failed", zodIssues(parsed.error));
  const { name, role, expiresOn } = parsed.data;
  const token = API_TOKEN_PREFIX + randomBytes(32).toString("base64url");
  const [row] = await db
    .insert(apiTokens)
    .values({
      name,
      role,
      tokenHash: hashToken(token),
      prefix: token.slice(0, API_TOKEN_PREFIX.length + 6),
      createdBy: by.name,
      expiresAt: expiresOn ? new Date(parseISO(expiresOn) + DAY) : null,
    })
    .returning(visible);
  return { ...row, token };
}

export async function revokeToken(db: Database, id: string) {
  const [row] = z.guid().safeParse(id).success ? await db.delete(apiTokens).where(eq(apiTokens.id, id)).returning({ id: apiTokens.id }) : [];
  if (!row) throw new ApiError(404, "Token not found");
}

/** The caller behind an API token. */
export async function tokenPrincipal(db: Database, value: string, source: Principal["source"]): Promise<Principal> {
  const [token] = await db.select(visible).from(apiTokens).where(eq(apiTokens.tokenHash, hashToken(value)));
  if (!token) throw new ApiError(401, "Unknown or revoked API token");
  const now = Date.now();
  if (token.expiresAt && token.expiresAt.getTime() <= now) throw new ApiError(401, "This API token has expired");
  const minuteAgo = new Date(now - MINUTE);
  if (!token.lastUsedAt || token.lastUsedAt < minuteAgo) {
    await db
      .update(apiTokens)
      .set({ lastUsedAt: new Date(now) })
      .where(and(eq(apiTokens.id, token.id), or(isNull(apiTokens.lastUsedAt), lt(apiTokens.lastUsedAt, minuteAgo))));
  }
  return { id: token.id, name: token.name, role: token.role, source };
}
