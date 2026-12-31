import { z } from "zod";
import { ApiError } from "../api/errors";
import { formatDate, todayISO } from "../dates";
import { environmentOf } from "../runtime";
import { formatNumber } from "../utils";
import { isLoopback, normalHost } from "./addresses";
import { hostItem, some } from "./hosts";
import { getJson, inParallel, SourceError } from "./http";
import type { ReaderSettings, SourceFlow, SourceItem, SourceSnapshot } from "./types";

/**
 * Reads from the traces in Grafana which services exist and whom they have
 * called within the last 24 hours. Only names and numbers: Tempo adds the calls
 * up itself, so no single trace is ever loaded.
 */
const PARALLEL = 3;
const MAX_HOSTS = 200;

const SERVICE = "resource.service.name";
/** The older name of the attribute first: a call that carries both counts as the newer one says. */
const ADDRESSES = ["span.net.peer.name", "span.server.address"];

const source = z.object({ uid: z.string().min(1), type: z.string(), name: z.string().catch("Tempo") });
const answerSchema = z.object({
  series: z
    .array(
      z.object({
        labels: z.array(z.object({ key: z.string(), value: z.object({ stringValue: z.string().catch("") }).catch({ stringValue: "" }) })).catch([]),
        // The value of an hour without calls is missing.
        samples: z.array(z.object({ value: z.coerce.number().catch(0) })).catch([]),
      }),
    )
    .nullish(),
});

type Get = (path: string) => Promise<unknown>;

/** Every signed-in account may see the settings of the web page, but not every one the list of data sources. */
async function tempoSources(get: Get): Promise<z.infer<typeof source>[]> {
  let listed: unknown;
  try {
    listed = await get("/api/datasources");
  } catch (error) {
    if (!(error instanceof SourceError && error.sourceStatus === 403)) throw error;
    const settings = z.object({ datasources: z.record(z.string(), z.object({}).loose()) }).safeParse(await get("/api/frontend/settings"));
    listed = settings.success ? Object.entries(settings.data.datasources).map(([name, entry]) => ({ name, ...entry })) : null;
  }
  if (!Array.isArray(listed)) throw new ApiError(502, "Unexpected answer. Check whether the address is that of a Grafana instance");
  const found = listed.flatMap((entry) => source.safeParse(entry).data ?? []).filter(({ type }) => type === "tempo");
  if (!found.length) throw new ApiError(502, "This Grafana has no data source of the type Tempo, or the token may not see it. Calls are read from traces, which are kept in Tempo");
  return found;
}

/** Calls within 24 hours, added up by the values of the attributes. */
async function count(get: Get, uid: string, filter: string, by: string[]): Promise<{ values: string[]; calls: number }[]> {
  const query = `{ ${filter ? `${filter} ` : ""}} | count_over_time() by (${by.join(", ")})`;
  const answer = answerSchema.safeParse(await get(`/api/datasources/proxy/uid/${encodeURIComponent(uid)}/api/metrics/query_range?q=${encodeURIComponent(query)}&since=24h&step=1h`));
  if (!answer.success) throw new ApiError(502, "Unexpected answer");
  return (answer.data.series ?? []).map(({ labels, samples }) => ({
    values: by.map((key) => labels.find((label) => label.key === key)?.value.stringValue.trim() ?? "").map((value) => (value === "nil" ? "" : value)), // so Tempo writes that there is none
    calls: samples.reduce((sum, sample) => sum + sample.value, 0),
  }));
}

/** service → host → calls */
type Calls = Map<string, Map<string, number>>;

async function readTempo(get: Get, uid: string): Promise<Calls> {
  const [services, ...byAttribute] = await Promise.all([
    count(get, uid, "", [SERVICE]),
    ...ADDRESSES.map((attribute) => count(get, uid, `kind = client && ${attribute} != nil`, [SERVICE, attribute])),
  ]);
  const calls: Calls = new Map(services.flatMap(({ values: [service] }) => (service ? [[service, new Map()]] : [])));
  for (const rows of byAttribute) {
    const found: Calls = new Map();
    for (const { values: [service, address], calls: number } of rows) {
      const host = normalHost(address.replace(/^([^:]+):\d+$/, "$1")); // some libraries add the port
      if (!service || !host || !number || isLoopback(host)) continue;
      const hosts = found.get(service) ?? new Map<string, number>();
      found.set(service, hosts.set(host, (hosts.get(host) ?? 0) + number));
    }
    for (const [service, hosts] of found) calls.set(service, new Map([...(calls.get(service) ?? []), ...hosts]));
  }
  return calls;
}

export async function readGrafana({ url, token }: ReaderSettings): Promise<SourceSnapshot> {
  // People copy the address of the page they are looking at.
  const base = url.replace(/\/(api|login|explore|dashboards|d)(\/.*)?$/, "").replace(/\/+$/, "");
  const get: Get = (path) => getJson(base + path, { Authorization: `Bearer ${token}` });

  const problems: SourceSnapshot["problems"] = [];
  const calls: Calls = new Map();
  const sources = await tempoSources(get);
  await inParallel(sources, PARALLEL, async ({ uid, name }) => {
    try {
      for (const [service, hosts] of await readTempo(get, uid)) {
        const known = calls.get(service) ?? new Map<string, number>();
        for (const [host, number] of hosts) known.set(host, (known.get(host) ?? 0) + number);
        calls.set(service, known);
      }
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const old = error instanceof SourceError && [400, 404].includes(error.sourceStatus) ? ". Counting calls needs Tempo 2.4 or later" : "";
      problems.push({ externalId: "", message: `The traces in "${name}" cannot be read. ${error.message}${old}` });
    }
  });
  if (problems.length === sources.length) throw new ApiError(502, problems[0].message);
  if (!calls.size) throw new ApiError(502, "There are no traces from the last 24 hours. Check in Grafana under Explore whether your applications send any to Tempo");

  const callers = new Map<string, { calls: number; services: string[] }>();
  for (const [service, hosts] of calls) {
    for (const [host, number] of hosts) {
      const known = callers.get(host) ?? { calls: 0, services: [] };
      callers.set(host, { calls: known.calls + number, services: [...known.services, service] });
    }
  }
  const hosts = new Map([...callers].sort(([a, x], [b, y]) => y.calls - x.calls || (a < b ? -1 : 1)).slice(0, MAX_HOSTS));
  if (hosts.size < callers.size) problems.push({ externalId: "", message: `Only the ${MAX_HOSTS} most called of ${callers.size} addresses were taken` });

  // The items stay for a while when there are no more calls, so the numbers need a date.
  const amount = (number: number) => `${number ? formatNumber(number) : "None"} within 24 hours (${formatDate(todayISO())})`;
  const serviceItem = (name: string, called: Map<string, number>): SourceItem => {
    const environment = environmentOf({ name, snapshot: { facts: {}, technologies: [], unresolved: [], runsOn: [] } });
    return {
      kind: "telemetry",
      externalId: `service:${name}`,
      name,
      facts: { "Calls to others": amount([...called.values()].reduce((sum, number) => sum + number, 0)), ...(environment !== "Prod" && { Environment: environment }) },
      components: [],
      runsOn: [],
    };
  };
  return {
    items: [
      ...[...calls].map(([name, called]) => serviceItem(name, called)),
      ...[...hosts].map(([name, { calls: number, services }]) => hostItem(name, { Calls: amount(number), "Called by": some(services) })),
    ],
    flows: [...calls].flatMap(([service, called]) =>
      [...called].flatMap(([host, number]): SourceFlow[] => (hosts.has(host) ? [{ from: `service:${service}`, to: `host:${host}`, evidence: "traces", calls: number }] : [])),
    ),
    problems,
  };
}
