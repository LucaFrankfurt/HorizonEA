/**
 * Whether a browser sent this request from another website. Browsers attach a
 * stored login by themselves, so such a request must not change anything.
 * Scripts send none of these headers and are not affected.
 */
export function isCrossSite(headers: Headers): boolean {
  const site = headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = headers.get("origin");
  if (!origin) return false;
  if (!URL.canParse(origin)) return true; // "null": sandboxed frame or local file
  // Behind a reverse proxy the public host name arrives in X-Forwarded-Host.
  const hosts = [headers.get("x-forwarded-host")?.split(",")[0].trim(), headers.get("host")].filter(Boolean);
  return !hosts.includes(new URL(origin).host);
}
