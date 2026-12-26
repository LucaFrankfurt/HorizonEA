import { env } from "./auth/config";

const first = (header: string | null) => header?.split(",")[0].trim() || undefined;

/**
 * Address under which people reach the app, without a path. Set APP_URL when you
 * can: behind a reverse proxy the forwarded headers are only as reliable as the proxy.
 */
export function publicOrigin(request: Request): string {
  const configured = env("APP_URL");
  if (configured) return new URL(configured).origin;
  const { headers } = request;
  const url = new URL(request.url);
  const protocol = first(headers.get("x-forwarded-proto")) ?? url.protocol.slice(0, -1);
  const host = first(headers.get("x-forwarded-host")) ?? headers.get("host") ?? url.host;
  const origin = `${protocol}://${host}`;
  return /^https?$/.test(protocol) && URL.canParse(origin) ? new URL(origin).origin : url.origin;
}

/**
 * A path within the app, for links that arrive from outside. Everything that
 * would leave the app or lead back to the sign-in page becomes the start page.
 */
export function pathWithinApp(target: unknown): string {
  const base = "http://app.invalid";
  if (typeof target !== "string" || !target.startsWith("/") || !URL.canParse(target, base)) return "/";
  const url = new URL(target, base);
  const path = url.pathname + url.search + url.hash;
  // "//host" and, after normalising, "/.//host" name another website.
  return url.origin !== base || path.startsWith("//") || url.pathname === "/login" ? "/" : path;
}
