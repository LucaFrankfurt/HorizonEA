/**
 * Addresses of places as people enter them and connections find them, e.g.
 * "https://shop.example.com", "shop.example.com/admin" or "db.internal:5432".
 * One reading of them for every page and for the map. No server code in here.
 */
const SCHEME = /^([a-z][a-z0-9+.-]*):\/\//i;

export const schemeOf = (address: string) => SCHEME.exec(address)?.[1].toLowerCase() ?? null;

/** For comparing: "https://Shop.example.com/" and "shop.example.com" are the same address. */
export const bareAddress = (address: string) => address.replace(SCHEME, "").replace(/\/$/, "").toLowerCase();

/** An address as people say it. Only what is not encrypted keeps its scheme. */
export const shortAddress = (address: string) => address.replace(/^https:\/\//i, "").replace(/\/$/, "");

/** "shop.example.com, www.example.com and 2 more" */
export const addressText = (addresses: string[], limit = 3) =>
  addresses.slice(0, limit).map(shortAddress).join(", ") + (addresses.length > limit ? ` and ${addresses.length - limit} more` : "");

/** "https://shop.example.com/api" and "shop.example.com" are; "db.internal:5432", "billing.prod.svc" (Kubernetes), "10.0.0.5" and "db" are not. */
export function isPublic(address: string): boolean {
  const host = bareAddress(address).replace(/[/?#].*$/, "").replace(/:\d+$/, "");
  if (/^[\d.]+$/.test(host)) return !/^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(host);
  return /^[^\s[\]]+\.[a-z][a-z0-9-]+$/.test(host) && !/\.(internal|intern|local|localdomain|localhost|lan|loc|dmz|corp|home|private|priv|svc|cluster|test|arpa)$/.test(host);
}

/** Connections find domains without a scheme, and only websites have one there. */
export const isWebsite = (address: string) => (schemeOf(address) ? /^https?$/.test(schemeOf(address)!) : isPublic(address) && !/:\d+$/.test(address));
