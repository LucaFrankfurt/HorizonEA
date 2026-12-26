import { createHmac } from "node:crypto";
import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

const TIMEOUT_MS = 10_000;

const blockList = (type: "ipv4" | "ipv6", ranges: string) => {
  const list = new BlockList();
  for (const range of ranges.split(" ")) list.addSubnet(range.split("/")[0], Number(range.split("/")[1]), type);
  return list;
};

// Everything that is not a public address: this host, local networks, cloud metadata services and reserved ranges.
// Two lists, because an IPv6 range also matches the IPv4 addresses that can be written in it.
const reservedV4 = blockList(
  "ipv4",
  "0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/3",
);
/** Public addresses are in 2000::/3, except for documentation and for ranges that wrap IPv4 addresses. */
const reservedV6 = blockList("ipv6", "::/3 4000::/2 8000::/1 2001::/23 2001:db8::/32 2002::/16");

export const isPrivateAddress = (address: string) => (isIP(address) === 6 ? reservedV6.check(address, "ipv6") : reservedV4.check(address, "ipv4"));

export const privateAddressesAllowed = () => process.env.WEBHOOK_ALLOW_PRIVATE === "true";

const refusal = (address: string) => `${address} is not a public address. Set WEBHOOK_ALLOW_PRIVATE=true to allow receivers in the local network`;

/** The reason why this URL is never called, as far as the URL itself tells. Host names are checked when they are resolved. */
export function urlProblem(url: string): string | undefined {
  const { protocol, hostname } = new URL(url);
  if (protocol !== "https:" && protocol !== "http:") return "The address must start with https:// or http://";
  const address = hostname.replace(/^\[|\]$/g, "");
  if (isIP(address) && isPrivateAddress(address) && !privateAddressesAllowed()) return refusal(address);
}

/**
 * Checks the address the connection really goes to. Resolving the name
 * separately would leave a gap: the second answer could be a different one.
 */
const publicLookup: LookupFunction = (hostname, options, callback) =>
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    const blocked = addresses?.find(({ address }) => isPrivateAddress(address));
    if (error || blocked) return callback(error ?? new Error(`${hostname} points to ${refusal(blocked!.address)}`), "", 0);
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });

/** HMAC-SHA256 over timestamp and body, so that neither can be changed and an old request cannot be replayed as a new one. */
export const signature = (secret: string, timestamp: number, body: string) =>
  `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;

const PROBLEMS: Record<string, string> = {
  ABORT_ERR: `No answer within ${TIMEOUT_MS / 1000} seconds`,
  ECONNREFUSED: "Connection refused",
  ECONNRESET: "The receiver closed the connection",
  ENOTFOUND: "Host name not found",
  EAI_AGAIN: "Host name not found (temporary DNS problem)",
  EHOSTUNREACH: "Host not reachable",
  ENETUNREACH: "Host not reachable",
};

/** Posts a signed event. Resolves when the receiver answers with 2xx, otherwise rejects with a message for the admin. */
export async function postEvent(target: { url: string; secret: string; id: string; event: string; body: string }): Promise<void> {
  const problem = urlProblem(target.url);
  if (problem) throw new Error(problem);
  const url = new URL(target.url);
  const timestamp = Math.floor(Date.now() / 1000);
  await new Promise<void>((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).request(
      url,
      {
        method: "POST",
        agent: false, // no shared connections and no proxy: the address check has to see the receiver itself
        lookup: privateAddressesAllowed() ? undefined : publicLookup,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(target.body),
          "User-Agent": "HorizonEA-Webhook",
          "X-Horizon-Event": target.event,
          "X-Horizon-Delivery": target.id,
          "X-Horizon-Timestamp": timestamp,
          "X-Horizon-Signature": signature(target.secret, timestamp, target.body),
        },
      },
      (response) => {
        response.on("error", () => {}).resume(); // the body does not matter
        const status = response.statusCode ?? 0;
        if (status >= 200 && status < 300) return resolve();
        const location = status >= 300 && status < 400 ? response.headers.location : undefined;
        reject(new Error(location ? `HTTP ${status}: redirects are not followed. The receiver points to ${location.slice(0, 200)}` : `HTTP ${status}`));
      },
    );
    request.on("error", (error: NodeJS.ErrnoException) => reject(new Error(PROBLEMS[error.code ?? ""] ?? (error.message.slice(0, 300) || "Connection failed"))));
    request.end(target.body);
  });
}
