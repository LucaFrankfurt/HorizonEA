import type { Role } from "../domain";
import { assertRole, type Principal } from "./principal";

/** Browsers mark requests made by the app's own pages; scripts do not send the header. */
const sourceOf = (headers: Headers): Principal["source"] => (headers.get("sec-fetch-site") === "same-origin" ? "ui" : "api");

/**
 * Identifies the caller of a request that `src/proxy.ts` has let through.
 * There are no accounts yet: everyone has the rights of the shared login.
 */
export async function authenticate(headers: Headers): Promise<Principal> {
  const basic = /^basic\s+(.+)$/i.exec(headers.get("authorization") ?? "")?.[1];
  const user = process.env.BASIC_AUTH_PASSWORD && basic ? Buffer.from(basic, "base64").toString("utf8").split(":")[0] : "";
  return { id: null, name: user || "Anonymous", role: "admin", source: sourceOf(headers) };
}

/** Every route handler starts with this: identifies the caller and requires at least the given role. */
export async function authorize(request: Request, minimum: Role): Promise<Principal> {
  return assertRole(await authenticate(request.headers), minimum);
}
