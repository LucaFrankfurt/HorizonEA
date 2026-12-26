import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { ApiError } from "../api/errors";
import type { Database } from "../db/client";
import { users, type User } from "../db/schema";
import { ROLES } from "../domain";
import { zodIssues } from "../validation";
import { authSettings, MIN_PASSWORD_LENGTH } from "./config";
import { hashPassword } from "./passwords";
import { endSessionsOf } from "./sessions";

const text = (max: number) => z.string({ error: "Required" }).trim().min(1, "Required").max(max);

const userSchema = z.strictObject({
  email: text(254).pipe(z.email("Must be an e-mail address")),
  name: text(100),
  role: z.enum(ROLES, { error: () => `Must be one of: ${ROLES.join(", ")}` }),
  active: z.boolean(),
  password: z.string({ error: "Required" }).min(MIN_PASSWORD_LENGTH, `Needs at least ${MIN_PASSWORD_LENGTH} characters`).max(200),
});
/** Without a password somebody can only sign in through the identity provider, with the same verified e-mail address. */
const newUserSchema = userSchema.omit({ active: true }).extend({ role: userSchema.shape.role.default("viewer"), password: userSchema.shape.password.nullish() });

/** An account without its password hash and provider id. */
export interface VisibleUser extends Pick<User, "id" | "email" | "name" | "role" | "active" | "lastLoginAt" | "createdAt"> {
  hasPassword: boolean;
  hasSso: boolean;
}

export const visibleUser = ({ id, email, name, role, active, lastLoginAt, createdAt, passwordHash, oidcSubject }: User): VisibleUser => ({
  id,
  email,
  name,
  role,
  active,
  lastLoginAt,
  createdAt,
  hasPassword: !!passwordHash,
  hasSso: !!oidcSubject,
});

function validate<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ApiError(422, "Validation failed", zodIssues(parsed.error));
  return parsed.data;
}

const notFound = () => new ApiError(404, "User not found");

export const listUsers = async (db: Database) => (await db.select().from(users).orderBy(asc(users.name), asc(users.email))).map(visibleUser);

export async function createUser(db: Database, input: unknown): Promise<VisibleUser> {
  const settings = authSettings();
  if (settings.mode !== "accounts") throw new ApiError(409, "User accounts are switched off on this instance");
  const { password, ...data } = validate(newUserSchema, input);
  if (!password && !settings.oidc) throw new ApiError(422, "Validation failed", { password: "Required, because single sign-on is not set up" });
  const [user] = await db
    .insert(users)
    .values({ ...data, passwordHash: password ? await hashPassword(password) : null })
    .returning();
  return visibleUser(user);
}

/** Runs a change that must leave at least one active admin. Locks the admins, so that two of them cannot remove each other. */
async function keepingAnAdmin<T>(db: Database, id: string, work: (tx: Database, user: User) => Promise<T>): Promise<T> {
  if (!z.guid().safeParse(id).success) throw notFound();
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const activeAdmins = and(eq(users.role, "admin"), eq(users.active, true));
    await tx.select({ id: users.id }).from(users).where(activeAdmins).orderBy(asc(users.id)).for("update");
    const [user] = await tx.select().from(users).where(eq(users.id, id)).for("update");
    if (!user) throw notFound();
    const result = await work(tx, user);
    if (user.role === "admin" && user.active && !(await tx.select({ id: users.id }).from(users).where(activeAdmins).limit(1)).length) {
      throw new ApiError(409, "This is the last active admin. Make somebody else an admin first");
    }
    return result;
  });
}

/** Changes the fields that are in `input`. A new password and a deactivation end all sessions of the user. */
export async function updateUser(db: Database, id: string, input: unknown): Promise<VisibleUser> {
  const { password, ...data } = validate(userSchema.partial(), input);
  const passwordHash = password === undefined ? undefined : await hashPassword(password);
  return keepingAnAdmin(db, id, async (tx) => {
    if (passwordHash || data.active === false) await endSessionsOf(tx, id);
    const [user] = await tx
      .update(users)
      .set({ ...data, ...(passwordHash ? { passwordHash } : {}), updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    return visibleUser(user);
  });
}

/** Removes an account with its sessions. The change history keeps the name. */
export const deleteUser = (db: Database, id: string) => keepingAnAdmin(db, id, async (tx) => void (await tx.delete(users).where(eq(users.id, id))));

