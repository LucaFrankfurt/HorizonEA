import { lookup } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { envSwitch } from "./env";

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

/**
 * Keeps requests to addresses that an admin has entered out of the local
 * network, unless the environment variable `setting` is "true". `targets` says
 * in messages who is called there.
 */
export function addressGuard(setting: string, targets: string) {
  const privateAllowed = () => envSwitch(setting, false);
  const refusal = (address: string) => `${address} is not a public address. Set ${setting}=true to allow ${targets} in the local network`;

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

  return {
    /** The reason why this URL is never called, as far as the URL itself tells. Host names are checked when they are resolved. */
    urlProblem(url: string): string | undefined {
      const { protocol, hostname } = new URL(url);
      if (protocol !== "https:" && protocol !== "http:") return "The address must start with https:// or http://";
      const address = hostname.replace(/^\[|\]$/g, "");
      if (isIP(address) && isPrivateAddress(address) && !privateAllowed()) return refusal(address);
    },
    /** For the option of the same name in a request. */
    lookup: () => (privateAllowed() ? undefined : publicLookup),
  };
}

const PROBLEMS: Record<string, string> = {
  ECONNREFUSED: "Connection refused",
  ECONNRESET: "The other side closed the connection",
  ENOTFOUND: "Host name not found",
  EAI_AGAIN: "Host name not found (temporary DNS problem)",
  EHOSTUNREACH: "Host not reachable",
  ENETUNREACH: "Host not reachable",
};

/** For people: why there was no answer. */
export function connectionProblem(error: NodeJS.ErrnoException, timeoutMs: number): string {
  if (error.code === "ABORT_ERR") return `No answer within ${timeoutMs / 1000} seconds`;
  return PROBLEMS[error.code ?? ""] ?? (error.message.slice(0, 300) || "Connection failed");
}
