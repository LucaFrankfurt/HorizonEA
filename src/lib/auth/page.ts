import "server-only";
import { headers } from "next/headers";
import { cache } from "react";
import { ApiError } from "../api/errors";
import { authSettings } from "./config";
import { PATH_HEADER } from "./cookies";
import type { Principal } from "./principal";
import { authenticate } from "./request";

/** Once per request, although the layout, the page and its data all ask. */
const current = cache(async () => authenticate(await headers()));

/** The person looking at a page. `loadModel` calls it, so no page can read data without it. */
export async function pagePrincipal(): Promise<Principal> {
  try {
    return await current();
  } catch (error) {
    // The session has ended: the proxy sends everybody else to the sign-in page already.
    if (error instanceof ApiError && error.status === 401 && authSettings().mode === "accounts") {
      const { redirect } = await import("next/navigation"); // cannot be loaded by tests, which run route handlers outside of Next.js
      redirect(`/login?next=${encodeURIComponent((await headers()).get(PATH_HEADER) ?? "/")}`);
    }
    throw error;
  }
}

/** The same for the layout, which also surrounds the sign-in page and error pages: null when nobody is signed in. */
export const visitor = (): Promise<Principal | null> => current().catch(() => null);
