/** Names shared with `src/proxy.ts`, which must stay free of database code. */
export const SESSION_COOKIE = "horizon_session";

/** Path and query of the page, set by the proxy so that people return to it after signing in. */
export const PATH_HEADER = "x-horizon-path";

export const API_TOKEN_PREFIX = "hea_";

export const bearerToken = (headers: Headers) => /^bearer\s+(.+)$/i.exec(headers.get("authorization")?.trim() ?? "")?.[1];

export const sessionToken = (headers: Headers) => new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([\\w-]+)`).exec(headers.get("cookie") ?? "")?.[1];
