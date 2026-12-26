import "server-only";
import { headers } from "next/headers";
import type { Principal } from "./principal";
import { authenticate } from "./request";

/** The person looking at a page. `loadModel` calls it, so no page can read data without it. */
export async function pagePrincipal(): Promise<Principal> {
  return authenticate(await headers());
}
