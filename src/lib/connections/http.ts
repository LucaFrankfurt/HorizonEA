import http from "node:http";
import https from "node:https";
import { addressGuard, connectionProblem } from "../address-guard";
import { ApiError } from "../api/errors";
import { formatTimestamp } from "../dates";

/**
 * Reads from the systems an admin has connected. The answers never appear in
 * error messages, and neither do the headers, which carry the access token.
 */
const TIMEOUT_MS = 20_000;
const MAX_MB = 25;

const guard = addressGuard("CONNECTION_ALLOW_PRIVATE", "connections");

/** The source has answered, but with another status than 200, or not with the data that was asked for. */
export class SourceError extends ApiError {
  constructor(
    message: string,
    public sourceStatus: number,
  ) {
    super(502, message);
  }
}

/** When a used-up request limit ends, as GitHub and most others announce it. */
function limitEnd(headers: http.IncomingHttpHeaders): Date | undefined {
  if (Number(headers["retry-after"]) > 0) return new Date(Date.now() + Number(headers["retry-after"]) * 1000);
  if (headers["x-ratelimit-remaining"] === "0" && Number(headers["x-ratelimit-reset"]) > 0) return new Date(Number(headers["x-ratelimit-reset"]) * 1000);
}

function statusProblem(status: number, headers: http.IncomingHttpHeaders, url: URL): string {
  if (status === 401) return "The token was refused (HTTP 401). Check whether it is complete and still valid";
  const until = limitEnd(headers);
  if (status === 429 || (status === 403 && until)) return `Too many requests (HTTP ${status}). ${until ? `The limit ends at ${formatTimestamp(until)}` : "Try again later"}`;
  if (status === 403) return "The token lacks the permission for this, or the source does not accept requests from here (HTTP 403)";
  if (status === 404) return "Not found, or the token may not see it (HTTP 404)";
  if (status < 300 || status >= 400) return `The source answered with HTTP ${status}`;
  const { location = "" } = headers;
  if (!URL.canParse(location, url)) return `HTTP ${status}: redirects are not followed`;
  const { origin, pathname } = new URL(location, url); // the rest could contain access data
  return `HTTP ${status}: redirects are not followed, because the token would go with them. The source points to ${`${origin}${pathname}`.slice(0, 200)}`;
}

export async function getText(address: string, headers: Record<string, string> = {}): Promise<string> {
  const problem = guard.urlProblem(address);
  if (problem) throw new ApiError(502, problem);
  const url = new URL(address);
  try {
    return await new Promise<string>((resolve, reject) => {
      const request = (url.protocol === "https:" ? https : http).get(
        url,
        {
          agent: false, // no shared connections and no proxy: the address check has to see the source itself
          lookup: guard.lookup(),
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { "User-Agent": "HorizonEA", ...headers },
        },
        (response) => {
          const status = response.statusCode ?? 0;
          if (status !== 200) {
            request.destroy();
            return reject(new SourceError(statusProblem(status, response.headers, url), status));
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_MB * 1024 * 1024) response.destroy(new ApiError(502, `The answer is larger than ${MAX_MB} MB`));
            else chunks.push(chunk);
          });
          response.on("error", reject);
          response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        },
      );
      request.on("error", reject);
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const { code } = error as NodeJS.ErrnoException;
    throw new ApiError(502, code === "ERR_INVALID_CHAR" ? "The token contains characters that cannot be sent" : connectionProblem(error as Error, TIMEOUT_MS));
  }
}

export async function getJson(address: string, headers: Record<string, string> = {}): Promise<unknown> {
  const text = await getText(address, { Accept: "application/json", ...headers });
  try {
    return JSON.parse(text);
  } catch {
    throw new SourceError("The answer is not JSON. Check whether the address is right", 200);
  }
}

/** Like `Promise.all(items.map(work))`, but with at most `limit` at the same time. */
export async function inParallel<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  const queue = items.entries();
  await Promise.all(
    Array.from({ length: limit }, async () => {
      for (const [index, item] of queue) results[index] = await work(item);
    }),
  );
  return results;
}
