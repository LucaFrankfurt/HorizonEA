import { ApiError } from "../api/errors";
import { sharedLogin } from "../credentials";
import { getDb } from "../db/client";
import type { Role } from "../domain";
import { authSettings } from "./config";
import { API_TOKEN_PREFIX, bearerToken, sessionToken } from "./cookies";
import { assertRole, type Principal } from "./principal";
import { sessionUser } from "./sessions";
import { tokenPrincipal } from "./tokens";

/** Browsers mark requests made by the app's own pages; scripts do not send the header. */
const sourceOf = (headers: Headers): Principal["source"] => (headers.get("sec-fetch-site") === "same-origin" ? "ui" : "api");

/**
 * Identifies the caller of a request, or throws. `src/proxy.ts` only looks at
 * whether there is a session or token at all; here it is verified.
 */
export async function authenticate(headers: Headers): Promise<Principal> {
  const settings = authSettings();
  if (settings.mode === "setup") throw new ApiError(503, settings.problem);
  const source = sourceOf(headers);

  const token = bearerToken(headers);
  if (token?.startsWith(API_TOKEN_PREFIX)) return tokenPrincipal(await getDb(), token, source);

  const session = settings.mode === "accounts" && sessionToken(headers);
  const user = session && (await sessionUser(await getDb(), session));
  if (user) return { id: user.id, name: user.name, role: user.role, source };

  const login = sharedLogin(headers, settings.mode === "accounts");
  if (login) return { id: null, name: login, role: "admin", source };
  if (settings.mode === "open") return { id: null, name: "Anonymous", role: "admin", source };
  throw new ApiError(401, settings.mode === "accounts" ? "Sign in to continue" : "Authentication required");
}

/** Every route handler starts with this: identifies the caller and requires at least the given role. */
export async function authorize(request: Request, minimum: Role): Promise<Principal> {
  return assertRole(await authenticate(request.headers), minimum);
}
