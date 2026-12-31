import { visibleInMode, type DeltaStatus, type ViewMode } from "@/lib/delta";
import { ENVIRONMENTS, type Environment } from "@/lib/domain";
import { keepsData, pathsOf, type Deployment } from "@/lib/runtime";
import { DELTA_SIGN } from "./colors";
import type { LandscapeData, MapApp, MapAsset, MapInterface } from "./data";
import { shorten } from "./layout";
import { commonDelta, namesOf } from "./logical";

/** The view "Physical": where the applications of one environment run, and which way the interfaces take there. */
export const INTERNET = "internet";

/** An application in one place. */
export interface Run {
  id: string;
  place: string;
  app: MapApp;
  /** Null when only an interface leads to it, e.g. a SaaS. */
  deployment: Deployment | null;
  /** Only its data is kept there; the application itself runs elsewhere. */
  stores: boolean;
  delta: DeltaStatus;
}

export interface Place {
  id: string;
  /** front = answers in front of others, e.g. a CDN; external = SaaS; unknown = nobody has said where. */
  kind: "asset" | "front" | "external" | "unknown";
  asset: MapAsset | null;
  proxy: string | null;
  runs: Run[];
}

/** One reason for a line. Each is a change of its own in the delta view. */
export type Reason = { delta: DeltaStatus; unencrypted: boolean; certain: boolean } & (
  | { kind: "interface"; interface: MapInterface; protocol: string | null; addresses: string[] }
  | { kind: "address"; applicationId: string; address: string }
  | { kind: "storage" }
);

export interface PhysicalEdge {
  /** source>target */
  id: string;
  /** A run, or the Internet. */
  source: string;
  /** A run, or, from the Internet, the place whose proxy passes it on. */
  target: string;
  reasons: Reason[];
  certain: boolean;
  unencrypted: boolean;
  delta: DeltaStatus;
}

export interface PhysicalGraph {
  places: Place[];
  edges: PhysicalEdge[];
  /** Applications, SaaS aside, of which nobody has said in any environment where they run. */
  unplaced: MapApp[];
}

/** Those in which something runs, production first. */
export const environmentsOf = (deployments: Deployment[]): Environment[] => ENVIRONMENTS.filter((environment) => deployments.some((d) => d.environment === environment));

/** "HTTP/REST" and "FTP" for sure; "HTTPS", "SFTP" and "HTTP over TLS" are not meant. */
export const isUnencrypted = (protocol: string | null) =>
  !!protocol && !/https|\(s\)|tls|ssl/i.test(protocol) && protocol.toLowerCase().split(/[^a-z]+/).some((word) => ["http", "ftp", "tftp", "telnet", "ws"].includes(word));

const schemeOf = (address: string) => /^([a-z][a-z0-9+.-]*):\/\//i.exec(address)?.[1] ?? null;

/** "https://shop.example.com/api" and "shop.example.com" are; "db.internal:5432", "10.0.0.5" and "db" are not. */
export function isPublic(address: string): boolean {
  const host = address.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").toLowerCase();
  if (/^[\d.]+$/.test(host)) return !/^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(host);
  return /^[^\s[\]]+\.[a-z][a-z0-9-]+$/.test(host) && !/\.(internal|intern|local|localdomain|localhost|lan|corp|home|private|test|arpa)$/.test(host);
}

type Unchanged<T> = T extends unknown ? Omit<T, "delta"> : never;
interface Part {
  runs: Map<string, Omit<Run, "delta">>;
  /** By what makes them the same reason in the current and the target landscape. */
  reasons: Map<string, { source: string; target: string; reason: Unchanged<Reason> }>;
}

/** One landscape of its own: a move is two places of which each exists in one of them only. */
function partOf(data: LandscapeData, mode: Exclude<ViewMode, "delta">, environment: Environment): Part {
  const apps = new Map(data.apps.filter((a) => a.lifecycleStatus !== "Retired" && visibleInMode(a.architectureState, mode)).map((a) => [a.id, a]));
  const deployments = data.deployments.filter((d) => d.environment === environment && visibleInMode(d.state, mode) && apps.has(d.applicationId));
  const interfaces = new Map(
    data.interfaces.filter((i) => visibleInMode(i.architectureState, mode) && apps.has(i.sourceApplicationId) && apps.has(i.targetApplicationId)).map((i) => [i.id, i]),
  );

  const runs: Part["runs"] = new Map();
  const runId = (d: Deployment) => `${d.applicationId}@${d.assetId ?? "unknown"}`;
  for (const d of deployments) {
    const known = runs.get(runId(d));
    // The same asset with and without an environment of its own is still one place.
    const deployment = known?.deployment
      ? { ...known.deployment, addresses: [...new Set([...known.deployment.addresses, ...d.addresses])], role: known.deployment.role ?? d.role, entryApplicationId: known.deployment.entryApplicationId ?? d.entryApplicationId }
      : d;
    runs.set(runId(d), { id: runId(d), place: d.assetId ?? "unknown", app: apps.get(d.applicationId)!, deployment, stores: false });
  }
  // Where nothing else of the application runs, "Database" says what it is and not where it keeps its data.
  const answering = new Set([...runs.values()].filter((run) => !keepsData(run.deployment!)).map((run) => run.app.id));
  for (const run of runs.values()) run.stores = keepsData(run.deployment!) && answering.has(run.app.id);
  const inFront = new Set(deployments.flatMap((d) => (d.entryApplicationId && apps.has(d.entryApplicationId) ? [d.entryApplicationId] : [])));
  /** Where an application answers. One without a known place still has to appear at the end of a line. */
  const runsOf = (applicationId: string): Omit<Run, "delta">[] => {
    const own = [...runs.values()].filter((run) => run.app.id === applicationId && run.deployment && !run.stores);
    if (own.length) return own;
    const app = apps.get(applicationId)!;
    const place = inFront.has(applicationId) ? "front" : app.hostingModel === "SaaS" ? "external" : "unknown";
    const run = { id: `${applicationId}@${place}`, place, app, deployment: null, stores: false };
    runs.set(run.id, run);
    return [run];
  };

  const reasons: Part["reasons"] = new Map();
  const add = (source: string, target: string, key: string, reason: Unchanged<Reason>) => source !== target && reasons.set(`${source}>${target} ${key}`, { source, target, reason });

  for (const { interfaceId, from, to, viaApplicationId, certain } of pathsOf({ interfaces: [...interfaces.values()] }, deployments)) {
    const carrier = interfaces.get(interfaceId)!;
    const [source] = from ? [runs.get(runId(from))!] : runsOf(carrier.sourceApplicationId);
    const [target] = to ? [runs.get(runId(to))!] : runsOf(carrier.targetApplicationId);
    const between = viaApplicationId && apps.has(viaApplicationId) ? runsOf(viaApplicationId) : [];
    const call = (a: typeof source, b: typeof source, sure: boolean) => {
      const addresses = b.deployment?.addresses ?? [];
      const protocol = carrier.protocol ?? (addresses.length === 1 ? schemeOf(addresses[0]) : null);
      add(a.id, b.id, carrier.id, { kind: "interface", interface: carrier, protocol, addresses, unencrypted: isUnencrypted(protocol), certain: sure });
    };
    if (!between.length) call(source, target, certain);
    for (const broker of between) {
      call(source, broker, between.length === 1);
      call(broker, target, certain && between.length === 1);
    }
  }

  for (const run of [...runs.values()].filter((r) => r.deployment)) {
    const { addresses, entryApplicationId } = run.deployment!;
    const entries = entryApplicationId && inFront.has(entryApplicationId) && entryApplicationId !== run.app.id ? runsOf(entryApplicationId) : [];
    for (const address of addresses) {
      const reason = { kind: "address" as const, applicationId: run.app.id, address, unencrypted: isUnencrypted(schemeOf(address)), certain: true };
      for (const entry of entries) add(entry.id, run.id, address, reason);
      if (isPublic(address)) for (const target of entries.length ? entries.map((entry) => entry.id) : [run.place]) add(INTERNET, target, `${run.app.id} ${address}`, reason);
    }
    if (run.stores) for (const user of runsOf(run.app.id)) add(user.id, run.id, "storage", { kind: "storage", unencrypted: false, certain: true });
  }
  return { runs, reasons };
}

export function physicalGraph(data: LandscapeData, { mode, environment }: { mode: ViewMode; environment: Environment }): PhysicalGraph {
  const [asIs, toBe] = (["as-is", "to-be"] as const).map((landscape) => (mode === "delta" || mode === landscape ? partOf(data, landscape, environment) : null));
  const deltaOf = (kind: keyof Part, key: string): DeltaStatus => (mode !== "delta" || (asIs![kind].has(key) && toBe![kind].has(key)) ? "unchanged" : asIs![kind].has(key) ? "removed" : "new");

  const runs = [...new Map([...(asIs?.runs ?? []), ...(toBe?.runs ?? [])]).entries()].map(([id, run]): Run => {
    const delta = deltaOf("runs", id);
    return { ...run, delta: mode === "delta" && delta === "unchanged" && run.app.delta === "modified" ? "modified" : delta };
  });
  const edges = new Map<string, PhysicalEdge>();
  for (const [key, { source, target, reason }] of new Map([...(asIs?.reasons ?? []), ...(toBe?.reasons ?? [])])) {
    const id = `${source}>${target}`;
    const reasons = [...(edges.get(id)?.reasons ?? []), { ...reason, delta: deltaOf("reasons", key) }];
    edges.set(id, { id, source, target, reasons, certain: reasons.some((r) => r.certain), unencrypted: reasons.some((r) => r.unencrypted), delta: commonDelta(reasons.map((r) => r.delta)) });
  }

  const assets = new Map(data.assets.map((asset) => [asset.id, asset]));
  const places = new Map<string, Place>();
  for (const run of runs.sort((a, b) => Number(a.stores) - Number(b.stores) || a.app.name.localeCompare(b.app.name))) {
    const asset = assets.get(run.place) ?? null;
    const place: Place = places.get(run.place) ?? { id: run.place, kind: asset ? "asset" : run.place === "front" || run.place === "external" ? run.place : "unknown", asset, proxy: null, runs: [] };
    place.proxy ??= run.deployment?.proxy ?? null;
    place.runs.push(run);
    places.set(run.place, place);
  }

  const settled = new Set(data.deployments.map((d) => d.applicationId));
  return {
    places: [...places.values()].sort((a, b) => titleOf(a).localeCompare(titleOf(b))),
    edges: [...edges.values()],
    unplaced: data.apps.filter((a) => a.lifecycleStatus !== "Retired" && a.hostingModel !== "SaaS" && visibleInMode(a.architectureState, mode) && !settled.has(a.id)),
  };
}

const PLACE_TITLES = { front: "In front", external: "External services", unknown: "Server not known" };
export const titleOf = ({ kind, asset }: Pick<Place, "kind" | "asset">) => (kind === "asset" ? asset!.name : PLACE_TITLES[kind]);
/** The second line of a place: where it is and what passes requests on there. */
export const subtitleOf = ({ kind, asset, proxy }: Place) =>
  kind === "asset" ? [asset!.location, proxy && `Proxy: ${proxy}`].filter(Boolean).join(" · ") || asset!.assetType : { front: "Requests arrive here first", external: "Run by somebody else (SaaS)", unknown: "None is known in this environment" }[kind];

/** An address as people say it. Only what is not encrypted keeps its scheme. */
export const shortAddress = (address: string) => address.replace(/^https:\/\//i, "");

/** What an edge says without being opened: protocols or the public address, and what to look at. */
export function edgeLabel({ source, reasons, certain, unencrypted, delta }: PhysicalEdge): string | null {
  const protocols = [...new Set(reasons.flatMap((r) => (r.kind === "interface" && r.protocol ? [r.protocol] : [])))];
  const addresses = [...new Set(reasons.flatMap((r) => (r.kind === "address" ? [r.address] : [])))];
  const text = source === INTERNET ? (addresses.length === 1 ? shortAddress(addresses[0]) : `${addresses.length} addresses`) : namesOf(protocols.map((name) => shorten(name, 24)));
  const note = [unencrypted && "not encrypted", !certain && "possible"].filter(Boolean).join(" · ");
  const words = [text, note].filter(Boolean).join(" · ");
  return words ? `${DELTA_SIGN[delta]}${words}` : null;
}
