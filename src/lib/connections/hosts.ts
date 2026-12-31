import type { ItemSnapshot, SourceItem } from "./types";

/** What a host name says about itself. No server code in here: the browser suggests names with it. */

const isAddress = (host: string) => /^[\d.]+$|:/.test(host);

/** What somebody has registered: "api.eu.example.com" → "example.com", "www.example.co.uk" → "example.co.uk". */
export function registeredDomain(host: string): string {
  if (isAddress(host)) return host;
  const labels = host.split(".");
  const isPair = /^[a-z]{2}$/.test(labels.at(-1)!) && /^(co|com|org|net|gov|ac|edu)$/.test(labels.at(-2) ?? "");
  return labels.slice(isPair ? -3 : -2).join(".");
}

/** A first idea for the name of what answers there: "gateway.example.com" → "Example". */
export function nameOfHost(host: string): string {
  if (isAddress(host) || !host.includes(".")) return host;
  const [label] = registeredDomain(host).split(".");
  return `${label[0].toUpperCase()}${label.slice(1)}`;
}

/** Id of the Coolify resource a generated name belongs to: "<id>", "postgresql-<id>", "<id>-<time>" or "<id>.192.0.2.7.sslip.io". */
export const coolifyIdIn = (host: string) => /^(?:.+-)?((?=[a-z]*\d)[a-z0-9]{24})(?:-\d+)?$/.exec(host.split(".")[0])?.[1];

/** The hosts under which an item is reached. A domain in Coolify can have a path. */
export const domainsOf = ({ facts }: Pick<ItemSnapshot, "facts">) => facts.Domains?.split(", ").map((domain) => domain.split("/")[0].toLowerCase()).filter(Boolean) ?? [];

/** Stable for the same address in every connection. */
export const hostItem = (name: string, facts: SourceItem["facts"]): SourceItem => ({ kind: "host", externalId: `host:${name}`, name, facts, components: [], runsOn: [] });

/** "A, B, C and 4 more" */
export const some = (names: Iterable<string>, limit = 5) => {
  const all = [...new Set(names)].sort();
  return all.slice(0, limit).join(", ") + (all.length > limit ? ` and ${all.length - limit} more` : "");
};
