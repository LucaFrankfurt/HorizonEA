import { isIP } from "node:net";
import { z } from "zod";
import { ApiError } from "../api/errors";
import { pluralize } from "../utils";
import { addressesIn } from "./addresses";
import { coolifyIdIn, domainsOf, hostItem, some } from "./hosts";
import { inParallel, SourceError } from "./http";
import type { SourceFlow, SourceItem, SourceSnapshot } from "./types";

/**
 * Which addresses the applications in Coolify are really configured with, from
 * their environment variables. A value can be a password, so it is reduced to
 * scheme, host and port in the moment it is parsed, and never kept or repeated.
 */
const PARALLEL = 5;
const DEFAULT_PORTS: Record<string, string> = { http: "80", https: "443", postgres: "5432", postgresql: "5432", mysql: "3306", mongodb: "27017", redis: "6379", amqp: "5672" };

const secret = z.unknown().optional();
const flag = z.boolean().catch(false);
const textOf = (value: unknown) => (typeof value === "string" ? value : "");
const variable = z
  .object({ key: z.string().regex(/^[\w.-]{1,100}$/).catch("a variable"), value: secret, real_value: secret, is_preview: flag, is_shown_once: flag })
  .transform(({ key, value, real_value, is_preview, is_shown_once }) => {
    // Coolify leaves both out when nobody may see them (locked), or this token may not. An empty variable has them.
    const isMissing = value === undefined && real_value === undefined;
    return { name: key, preview: is_preview, locked: isMissing && is_shown_once, hidden: isMissing && !is_shown_once, addresses: addressesIn(textOf(real_value) || textOf(value)) };
  });
const variables = z.array(variable);

const HIDDEN =
  'The addresses in environment variables were left out: the token lacks the permission "read:sensitive". Create one that has it in Coolify under Keys & Tokens, or switch off "Also read addresses from environment variables"';

/** `wildcards` are the domains under which Coolify generates names of its own. */
export async function readAddresses(get: (path: string) => Promise<unknown>, resources: SourceItem[], wildcards: string[]): Promise<Required<SourceSnapshot>> {
  const byId = new Map(resources.map((item) => [item.externalId, item]));
  const byDomain = new Map<string, SourceItem[]>();
  for (const item of resources) for (const domain of domainsOf(item)) byDomain.set(domain, [...(byDomain.get(domain) ?? []), item]);
  const names = new Set(resources.map((item) => item.name.toLowerCase()));

  /** The resources in this Coolify that answer there. Its containers call each other by id. */
  const ownersOf = (host: string): SourceItem[] => {
    const id = coolifyIdIn(host) ?? (host.includes(".") ? undefined : host);
    return byDomain.get(host) ?? [id && byId.get(id)].flatMap((item) => item || []);
  };
  const isGenerated = (host: string) => !!coolifyIdIn(host) && (!host.includes(".") || ["sslip.io", ...wildcards].some((domain) => host.endsWith(`.${domain}`)));

  const hosts = new Map<string, { name: string; host: string; ports: Set<string>; variables: Set<string>; users: Set<string> }>();
  const calls = new Map<string, { from: string; to: string; protocols: Set<string>; variables: Set<string> }>();
  const unread: string[] = [];
  const locked: Record<string, string[]> = {};
  const failures = new Map<string, SourceItem[]>();
  let hidden = false;

  await inParallel(resources.filter(({ kind }) => kind !== "database"), PARALLEL, async (item) => {
    let found: z.infer<typeof variables>;
    try {
      const answer = variables.safeParse(await get(`/${item.kind}s/${encodeURIComponent(item.externalId)}/envs`));
      if (!answer.success) throw new ApiError(502, "Unexpected answer");
      found = answer.data.filter(({ preview }) => !preview); // copies for pull requests, not what runs
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      unread.push(item.externalId);
      if (error instanceof SourceError && error.sourceStatus === 403) hidden = true;
      else failures.set(error.message, [...(failures.get(error.message) ?? []), item]);
      return;
    }
    const open = found.filter((entry) => !entry.locked);
    if (open.length && open.every((entry) => entry.hidden)) {
      hidden = true;
      unread.push(item.externalId);
      return;
    }
    if (open.length < found.length) locked[item.externalId] = found.filter((entry) => entry.locked).map(({ name }) => name);
    for (const { name: variable, addresses } of found) {
      for (const { scheme, host, port } of addresses) {
        const owners = ownersOf(host);
        if (owners.includes(item)) continue;
        // Without a dot it is a container of the application itself, unless Coolify has something of this name.
        if (!owners.length && !host.includes(".") && !isGenerated(host) && (!names.has(host) || host === item.name.toLowerCase())) continue;
        let to = owners[0]?.externalId;
        if (owners.length !== 1) {
          // Several things can answer at one IP address.
          const answersAt = isIP(host) && (port ?? DEFAULT_PORTS[scheme]);
          const name = answersAt ? `${isIP(host) === 6 ? `[${host}]` : host}:${answersAt}` : host;
          to = `host:${name}`;
          const entry = hosts.get(to) ?? { name, host, ports: new Set(), variables: new Set(), users: new Set() };
          hosts.set(to, entry);
          if (port) entry.ports.add(port);
          entry.variables.add(variable);
          entry.users.add(item.name);
        }
        const key = `${item.externalId} ${to}`;
        const call = calls.get(key) ?? { from: item.externalId, to, protocols: new Set(), variables: new Set() };
        calls.set(key, call);
        call.protocols.add(scheme);
        call.variables.add(variable);
      }
    }
  });

  const lockedCount = Object.values(locked).flat().length;
  return {
    items: [...hosts.values()].map(({ name, host, ports, variables, users }) =>
      hostItem(name, {
        "Used by": some(users),
        ...(ports.size && { Port: some(ports) }),
        "Found in": some(variables),
        ...(isGenerated(host) && !ownersOf(host).length && { Note: "Coolify has no resource with this address any more" }),
      }),
    ),
    flows: [...calls.values()].map(({ from, to, protocols, variables }): SourceFlow => ({ from, to, evidence: "configuration", protocol: some(protocols), detail: some(variables) })),
    unread,
    locked,
    problems: [
      ...(hidden ? [{ externalId: "", message: HIDDEN }] : []),
      ...(lockedCount ? [{ externalId: "", message: `${pluralize(lockedCount, "environment variable is", "environment variables are")} locked in Coolify, which shows the value to nobody. Addresses in there are unknown` }] : []),
      ...[...failures].map(([reason, items]) => ({
        externalId: items[0].externalId,
        message: `The environment variables of "${items[0].name}"${items.length > 1 ? ` and ${items.length - 1} more` : ""} cannot be read. ${reason}`,
      })),
    ],
  };
}
