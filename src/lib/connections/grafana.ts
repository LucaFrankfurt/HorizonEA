import { z } from "zod";
import { ApiError } from "../api/errors";
import { formatDate, todayISO } from "../dates";
import { environmentOf } from "../runtime";
import { formatNumber, pluralize } from "../utils";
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
/** Longer ones do not fit into the index of the database. */
const MAX_NAME = 500;
/** The largest number the database takes. */
const MAX_CALLS = 2 ** 31 - 1;
/** Tempo 2.5 to 2.10 answer no longer range, unless somebody has allowed it. */
const PART_HOURS = 3;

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
        samples: z.array(z.object({ timestampMs: z.coerce.string().catch(""), value: z.coerce.number().min(0).catch(0) })).catch([]),
      }),
    )
    .nullish(),
  status: z.string().optional().catch(undefined),
});

type Get = (path: string) => Promise<unknown>;

/** Every signed-in account may see the settings of the web page, but not every one the list of data sources. */
async function dataSources(get: Get): Promise<unknown[]> {
  let listed: unknown;
  try {
    listed = await get("/api/datasources");
  } catch (error) {
    if (!(error instanceof SourceError && error.sourceStatus === 403)) throw error;
    const settings = z.object({ datasources: z.record(z.string(), z.object({}).loose()) }).safeParse(await get("/api/frontend/settings").catch(() => null));
    if (!settings.success) throw error;
    listed = Object.entries(settings.data.datasources).map(([name, entry]) => ({ name, ...entry }));
  }
  if (!Array.isArray(listed)) throw new SourceError("Unexpected answer. Check whether the address is that of a Grafana instance", 200);
  return listed;
}

/** People copy the address of the page they are looking at. A part that looks like a page can also be the path Grafana is served under. */
const PAGE = /\/(?:api$|(?:login|explore|dashboards|d)(?=\/|$))/g;

/**
 * What Grafana answers below its pages: that nothing is there, the way to the
 * login, or a page. Any other refusal comes from Grafana itself or from what
 * stands in front of it. It is the problem to report, and further up the token
 * would only go to something else.
 */
const isPage = (error: unknown) => error instanceof SourceError && (error.sourceStatus < 400 || error.sourceStatus === 404);

/** Finds Grafana at the address as it was entered, or else above the pages in it. */
async function findGrafana(url: string, token: string): Promise<{ get: Get; listed: unknown[] }> {
  const { origin, pathname } = new URL(url);
  const path = pathname.replace(/\/+$/, "");
  const above = [...path.matchAll(PAGE)].map(({ index }) => path.slice(0, index)).reverse();
  let problem: unknown;
  for (const folder of [path, ...above]) {
    const get: Get = (to) => getJson(origin + folder + to, { Authorization: `Bearer ${token}` });
    try {
      return { get, listed: await dataSources(get) };
    } catch (error) {
      // A sign-in in front of the pages refuses the token as well, and may leave the way to Grafana itself open.
      if (error instanceof SourceError && [401, 403].includes(error.sourceStatus) && above.length)
        throw new SourceError(`${error.message}. The address contains the path of a page: enter only that of Grafana itself, such as ${origin}`, error.sourceStatus);
      if (!isPage(error)) throw error;
      problem = error;
    }
  }
  throw problem;
}

/** The last 24 hours in parts, on whole hours like the steps. */
const partsOfDay = () => {
  const end = Math.ceil(Date.now() / 3_600_000);
  return Array.from({ length: 24 / PART_HOURS }, (_, i) => end - 24 + i * PART_HOURS).map((hour) => `start=${hour * 3600}&end=${(hour + PART_HOURS) * 3600}`);
};

interface Counted {
  rows: { values: string[]; calls: number }[];
  /** Tempo has left some out, because there were more than it is allowed to answer. */
  isPartial: boolean;
}

/** Calls within 24 hours, added up by the values of the attributes. */
async function count(get: Get, uid: string, filter: string, by: string[]): Promise<Counted> {
  const query = `{ ${filter ? `${filter} ` : ""}} | count_over_time() by (${by.join(", ")})`;
  const ask = async (range: string) => {
    const answer = answerSchema.safeParse(await get(`/api/datasources/proxy/uid/${encodeURIComponent(uid)}/api/metrics/query_range?q=${encodeURIComponent(query)}&${range}&step=1h`));
    if (!answer.success) throw new ApiError(502, "Unexpected answer");
    return answer.data;
  };
  const answers: z.infer<typeof answerSchema>[] = [];
  try {
    answers.push(await ask("since=24h"));
  } catch (error) {
    if (!(error instanceof SourceError && error.sourceStatus === 400)) throw error;
    for (const range of partsOfDay()) answers.push(await ask(range));
  }

  const rows = new Map<string, { values: string[]; hours: Map<string, number> }>();
  for (const { labels, samples } of answers.flatMap(({ series }) => series ?? [])) {
    const values = by.map((key) => labels.find((label) => label.key === key)?.value.stringValue ?? "");
    const key = JSON.stringify(values);
    const { hours } = rows.get(key) ?? { hours: new Map<string, number>() };
    rows.set(key, { values, hours });
    // Two parts tell of the hour between them, and one of the two may know only a piece of it.
    for (const { timestampMs, value } of samples) hours.set(timestampMs, Math.max(hours.get(timestampMs) ?? 0, value));
  }
  return {
    rows: [...rows.values()].map(({ values, hours }) => ({
      values: values.map((value) => value.trim()).map((value) => (value === "nil" ? "" : value)), // so Tempo writes that there is none
      calls: Math.round([...hours.values()].reduce((sum, value) => sum + value, 0)),
    })),
    isPartial: answers.some(({ status }) => status === "PARTIAL"),
  };
}

/** service → host → calls */
type Calls = Map<string, Map<string, number>>;

interface Traces {
  calls: Calls;
  isPartial: boolean;
  /** Number of services whose names cannot be stored. */
  unnamed: number;
}

async function readTempo(get: Get, uid: string): Promise<Traces> {
  const isName = (service: string) => service.length <= MAX_NAME && !/\p{Cc}/u.test(service);
  const [services, ...byAttribute] = await Promise.all([
    count(get, uid, "", [SERVICE]),
    ...ADDRESSES.map((attribute) => count(get, uid, `kind = client && ${attribute} != nil`, [SERVICE, attribute])),
  ]);
  const names = services.rows.flatMap(({ values: [service] }) => service || []);
  const calls: Calls = new Map(names.filter(isName).map((service) => [service, new Map()]));
  for (const { rows } of byAttribute) {
    const found: Calls = new Map();
    for (const { values: [service, address], calls: number } of rows) {
      const host = normalHost(address.replace(/^([^:]+):\d+$/, "$1")); // some libraries add the port
      if (!service || !isName(service) || !host || !number || isLoopback(host)) continue;
      const hosts = found.get(service) ?? new Map<string, number>();
      found.set(service, hosts.set(host, (hosts.get(host) ?? 0) + number));
    }
    for (const [service, hosts] of found) calls.set(service, new Map([...(calls.get(service) ?? []), ...hosts]));
  }
  return { calls, isPartial: [services, ...byAttribute].some(({ isPartial }) => isPartial), unnamed: names.filter((service) => !isName(service)).length };
}

/** What helps with a status that Tempo answers to every query. */
const HINTS: Record<number, string> = {
  400: `. Tempo must allow a range of ${PART_HOURS} hours or more: query_frontend.metrics.max_duration in its configuration`,
  404: ". Counting calls needs Tempo 2.4 or later",
};

export async function readGrafana({ url, token }: ReaderSettings): Promise<SourceSnapshot> {
  const { get, listed } = await findGrafana(url, token);
  const sources = listed.flatMap((entry) => source.safeParse(entry).data ?? []).filter(({ type }) => type === "tempo");
  if (!sources.length) throw new ApiError(502, "This Grafana has no data source of the type Tempo, or the token may not see it. Calls are read from traces, which are kept in Tempo");

  const problems: SourceSnapshot["problems"] = [];
  const calls: Calls = new Map();
  let failed = 0;
  await inParallel(sources, PARALLEL, async ({ uid, name }) => {
    const report = (message: string) => problems.push({ externalId: "", message });
    try {
      const traces = await readTempo(get, uid);
      if (traces.isPartial) report(`Tempo has delivered only a part of the calls in "${name}", because there are more than its limit max_response_series allows. Interfaces can therefore appear as not seen`);
      if (traces.unnamed) report(`${pluralize(traces.unnamed, "service")} in "${name}" ${traces.unnamed === 1 ? "was" : "were"} left out: the name is longer than ${MAX_NAME} characters or contains control characters`);
      for (const [service, hosts] of traces.calls) {
        const known = calls.get(service) ?? new Map<string, number>();
        for (const [host, number] of hosts) known.set(host, (known.get(host) ?? 0) + number);
        calls.set(service, known);
      }
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      failed++;
      report(`The traces in "${name}" cannot be read. ${error.message}${(error instanceof SourceError && HINTS[error.sourceStatus]) || ""}`);
    }
  });
  if (failed === sources.length) throw new ApiError(502, problems[0].message);
  if (!calls.size) throw new ApiError(502, "There are no traces from the last 24 hours. Check in Grafana under Explore whether your applications send any to Tempo");

  const callers = new Map<string, { calls: number; services: string[] }>();
  for (const [service, hosts] of calls) {
    for (const [host, number] of hosts) {
      const known = callers.get(host) ?? { calls: 0, services: [] };
      known.calls += number;
      known.services.push(service);
      callers.set(host, known);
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
      [...called].flatMap(([host, number]): SourceFlow[] => (hosts.has(host) ? [{ from: `service:${service}`, to: `host:${host}`, evidence: "traces", calls: Math.min(number, MAX_CALLS) }] : [])),
    ),
    problems,
  };
}
