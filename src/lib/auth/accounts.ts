import { and, eq, isNotNull, isNull, not, or, sql } from "drizzle-orm";
import { ApiError } from "../api/errors";
import type { Database } from "../db/client";
import { users, type User } from "../db/schema";
import type { Role } from "../domain";
import { authSettings, type OidcSettings } from "./config";
import { hashPassword, verifyPassword } from "./passwords";
import { SignInError } from "./sign-in-errors";
import { countAttempt, forgetAttempts } from "./throttle";

/**
 * Failed sign-ins allowed within 15 minutes. The strict limit counts an account
 * together with the network address: a stranger who knows an address of a user
 * could otherwise lock them out. Guessing from many addresses is limited by the
 * higher number per account.
 */
const MAX_PER_ACCOUNT_AND_ADDRESS = 5;
const MAX_PER_ADDRESS = 50;
const MAX_PER_ACCOUNT = 100;

export const hasEmail = (email: string) => eq(sql`lower(${users.email})`, email.trim().toLowerCase());

const FIRST_ADMIN = "Admin";

/**
 * Creates the admin from ADMIN_EMAIL, once: as soon as there is any account the
 * variables have no effect. The exception is the admin prepared here who has
 * never got in: a wrong address can be corrected while there is nobody else, and
 * without a password adding ADMIN_PASSWORD later opens the door.
 */
export async function ensureFirstAdmin(db: Database) {
  const settings = authSettings();
  if (settings.mode !== "accounts" || !settings.firstAdmin) return;
  const { email, password } = settings.firstAdmin;
  const accounts = await db.select({ id: users.id }).from(users).limit(2);
  if (accounts.length) {
    const unused = and(eq(users.role, "admin"), isNull(users.oidcSubject), isNull(users.lastLoginAt));
    // The account moves to the new address, so that the wrong one does not stay an invitation. A password follows from the variable below.
    if (accounts.length === 1) await db.update(users).set({ email, passwordHash: null }).where(and(eq(users.id, accounts[0].id), unused, eq(users.name, FIRST_ADMIN), not(hasEmail(email))));
    if (!password) return;
    const stranded = and(hasEmail(email), unused, isNull(users.passwordHash));
    if ((await db.select({ id: users.id }).from(users).where(stranded)).length) await db.update(users).set({ passwordHash: await hashPassword(password) }).where(stranded);
    return;
  }
  // Without a password the account waits for a single sign-on with this address.
  await db
    .insert(users)
    .values({ email, name: FIRST_ADMIN, role: "admin", passwordHash: password ? await hashPassword(password) : null })
    .onConflictDoNothing();
}

export async function signInWithPassword(db: Database, email: string, password: string, address: string): Promise<User> {
  const account = `account:${email.trim().toLowerCase()}`;
  const network = `address:${address}`;
  const both = `${account} ${network}`;
  // The widest one last, so that a blocked address cannot use up the attempts of others.
  countAttempt(network, MAX_PER_ADDRESS);
  countAttempt(both, MAX_PER_ACCOUNT_AND_ADDRESS);
  countAttempt(account, MAX_PER_ACCOUNT);
  await ensureFirstAdmin(db);
  const [user] = await db.select().from(users).where(hasEmail(email));
  if (!(await verifyPassword(password, user?.active ? user.passwordHash : null))) throw new ApiError(401, "E-mail address or password is wrong");
  for (const key of [account, network, both]) forgetAttempts(key);
  const [signedIn] = await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id)).returning();
  return signedIn;
}

/** Who the identity provider says somebody is. */
export interface Identity {
  issuer: string;
  subject: string;
  email?: string;
  emailVerified: boolean;
  /** Another form of the address that reaches the same mailbox. */
  otherEmail?: string;
  /** Whether the person gets an account without an admin having prepared one. */
  mayJoin: boolean;
  name?: string;
  /** Role according to the provider; undefined when it says nothing about it. */
  role?: Role;
}

const byIdentity = ({ issuer, subject }: Identity) => and(eq(users.oidcIssuer, issuer), eq(users.oidcSubject, subject));

export const findByIdentity = async (db: Database, identity: Identity): Promise<User | undefined> => (await db.select().from(users).where(byIdentity(identity)))[0];

/**
 * The account of somebody who signed in at the identity provider, created on the
 * first visit if the person may join. The provider's id decides who it is. An
 * address links to an account that an admin prepared, but only if the provider has
 * verified it: anyone could otherwise claim the address of somebody else.
 */
export async function signInWithIdentity(db: Database, identity: Identity, oidc: OidcSettings): Promise<User> {
  await ensureFirstAdmin(db);
  let user = await findByIdentity(db, identity);
  if (!user) {
    const { issuer: oidcIssuer, subject: oidcSubject, email, otherEmail } = identity;
    if (!email) throw new SignInError("email_missing");
    const addresses = otherEmail ? [email, otherEmail] : [email];
    for (const address of identity.emailVerified ? addresses : []) {
      [user] = await db.update(users).set({ oidcIssuer, oidcSubject }).where(and(hasEmail(address), isNull(users.oidcSubject))).returning();
      if (user) break;
    }
    if (!user && identity.mayJoin) {
      await db
        .insert(users)
        .values({ email, name: identity.name ?? email, role: identity.role ?? oidc.defaultRole, oidcIssuer, oidcSubject })
        .onConflictDoNothing();
    }
    user ??= await findByIdentity(db, identity); // also finds the account a parallel request has just linked or created
    if (!user) {
      const taken = await db.select({ id: users.id }).from(users).where(or(...addresses.map(hasEmail))).limit(1);
      throw new SignInError(taken.length ? "email_taken" : "not_invited");
    }
  }
  if (!user.active) throw new SignInError("inactive");
  const [signedIn] = await db
    .update(users)
    .set({ lastLoginAt: new Date(), name: identity.name ?? user.name, role: identity.role ?? user.role })
    .where(eq(users.id, user.id))
    .returning();
  return signedIn;
}

export const hasLocalAccounts = async (db: Database) => (await db.select({ id: users.id }).from(users).where(isNotNull(users.passwordHash)).limit(1)).length > 0;
