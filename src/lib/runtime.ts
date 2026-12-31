import type { LoadedItem } from "./connections/store";
import type { ConnectionItem, Interface } from "./db/schema";
import type { ArchitectureState, Environment } from "./domain";
import { bareAddress, isWebsite, schemeOf } from "./place-addresses";
import type { PortfolioModel } from "./risk";

/**
 * The physical side of the landscape: where applications run and which way an
 * interface takes there. Nothing of it is stored. It follows from what the
 * connections have found and from the assets people have linked, so an address
 * or a move is recorded once and counts for every interface. Pure functions,
 * also used in the browser.
 *
 * It says where something runs, not that data was seen there: `observed.ts`
 * compares with real calls.
 */

/** One application in one environment on one asset. */
export interface Deployment {
  applicationId: string;
  /** Null when a connection knows the application but not its server. */
  assetId: string | null;
  environment: Environment;
  state: ArchitectureState;
  role: string | null;
  /** Under which it is reached, e.g. "shop.example.com". */
  addresses: string[];
  /** Application in front of it, e.g. a CDN. */
  entryApplicationId: string | null;
  /** Reverse proxy of the server, e.g. "Traefik 3.8.3". */
  proxy: string | null;
  /** Found by a connection. Otherwise somebody has entered it. */
  found: boolean;
  /** The entry of an application on an asset that belongs to it, if there is one. */
  linkId?: string;
}

/** An interface in one environment. An end without a deployment there, such as a SaaS, is null. */
export interface RuntimePath {
  interfaceId: string;
  environment: Environment;
  from: Deployment | null;
  /** Application that passes the data on. */
  viaApplicationId: string | null;
  to: Deployment | null;
  /** The landscape in which the interface and both places exist. */
  state: ArchitectureState;
  /** False when nothing says which place answers: it runs in several there, or only in other environments. */
  certain: boolean;
}

export type RuntimeItem = Pick<LoadedItem, "connectionId" | "kind" | "externalId" | "name" | "snapshot" | "decision" | "recordId" | "missingSince">;

/**
 * "Shop / staging" or "db-dev-1"; everything that does not say so is taken for
 * production. Coolify calls the first environment of every project "production",
 * so the name of the item counts as well, but not that of the project: "Dev tools / production".
 */
export function environmentOf({ name, snapshot }: Pick<ConnectionItem, "name" | "snapshot">): Environment {
  for (const text of [snapshot.facts.Project?.split(" / ").at(-1) ?? "", name]) {
    const words = text.toLowerCase().split(/[^a-z]+/);
    if (words.some((word) => ["dev", "development"].includes(word))) return "Dev";
    if (words.some((word) => ["staging", "stage", "test", "testing"].includes(word))) return "Staging";
  }
  return "Prod";
}

const RUNS: ReadonlySet<string> = new Set(["application", "service", "database"]);
const listed = (text: string | undefined) => text?.split(", ").filter(Boolean) ?? [];
const unique = <T>(values: T[]) => [...new Set(values)];
/** "https://shop.example.com/" and "shop.example.com" are the same address; the first one is kept. */
const uniqueAddresses = (addresses: string[]) => addresses.filter((address, i) => addresses.findIndex((other) => bareAddress(other) === bareAddress(address)) === i);

/** Role of the links a connection adds. It says nothing about a place that the place itself does not. */
export const FOUND_ROLE = "Runs here";

/** An asset that only keeps data does not answer calls to the application, and does not make them. */
export const keepsData = ({ role }: { role: string | null }) => /data ?base|datenbank|storage|speicher|\bdb\b/i.test(role ?? "");

/** What the connections have found, completed by what people have entered. Each place appears once. */
export function deploymentsOf(model: Pick<PortfolioModel, "assets" | "applicationAssets">, items: RuntimeItem[]): Deployment[] {
  const present = items.filter((item) => item.decision === "linked" && item.recordId && !item.missingSince);
  const servers = new Map(present.filter((item) => item.kind === "server").map((item) => [`${item.connectionId} ${item.externalId}`, item]));
  const proxies = new Map([...servers.values()].flatMap(({ recordId, snapshot }) => (snapshot.facts.Proxy ? [[recordId!, snapshot.facts.Proxy] as const] : [])));

  /** The places of an application on an asset. */
  const places = new Map<string, Deployment[]>();
  const placesAt = (applicationId: string, assetId: string | null) => {
    const key = `${applicationId} ${assetId}`;
    if (!places.has(key)) places.set(key, []);
    return places.get(key)!;
  };
  const newPlace = (applicationId: string, assetId: string | null, environment: Environment, found: boolean): Deployment => {
    const place: Deployment = { applicationId, assetId, environment, state: "Both", role: null, addresses: [], entryApplicationId: null, proxy: proxies.get(assetId ?? "") ?? null, found };
    placesAt(applicationId, assetId).push(place);
    return place;
  };

  for (const item of present) {
    if (!RUNS.has(item.kind)) continue;
    const environment = environmentOf(item);
    for (const uuid of item.snapshot.runsOn.length ? item.snapshot.runsOn : [""]) {
      const assetId = servers.get(`${item.connectionId} ${uuid}`)?.recordId ?? null;
      const known = placesAt(item.recordId!, assetId).find((d) => d.environment === environment);
      const place = known ?? newPlace(item.recordId!, assetId, environment, true);
      // Next to its database the application itself may run there.
      place.role = item.kind === "database" && (!known || known.role) ? "Database" : null;
      place.addresses = uniqueAddresses([...place.addresses, ...listed(item.snapshot.facts.Domains)]);
    }
  }

  const assets = new Map(model.assets.map((asset) => [asset.id, asset]));
  // The entry that names its environment knows more about it than one that stands for the whole asset.
  const links = model.applicationAssets
    .map((link) => ({ ...link, entered: link.environment, environment: link.environment ?? assets.get(link.assetId)?.environment ?? "Prod" }))
    .sort((a, b) => Number(!a.entered) - Number(!b.entered));

  /** The connection knows the application, but not its server yet. The only entry that fits says which one it is. */
  const takeUnplaced = (link: (typeof links)[number]) => {
    const unplaced = placesAt(link.applicationId, null);
    const index = unplaced.findIndex((d) => d.environment === link.environment && keepsData(d) === keepsData(link));
    const fits = (other: typeof link) => other.applicationId === link.applicationId && other.environment === link.environment && other.architectureState !== "To-Be" && keepsData(other) === keepsData(link);
    if (index < 0 || links.filter(fits).length !== 1 || !fits(link)) return;
    const [place] = unplaced.splice(index, 1);
    placesAt(link.applicationId, link.assetId).push(Object.assign(place, { assetId: link.assetId, proxy: proxies.get(link.assetId) ?? null }));
    return place;
  };

  for (const link of links) {
    const { applicationId, assetId, environment, entered, role, architectureState } = link;
    const here = placesAt(applicationId, assetId);
    let described = here.filter((d) => d.environment === environment);
    // Without an environment of its own it stands for the application on that asset, in whatever environments the connection has found it.
    if (!described.length && !entered && here.some((d) => d.found)) described = here.filter((d) => d.found && !d.linkId);
    else if (!described.length) described = [takeUnplaced(link) ?? newPlace(applicationId, assetId, environment, false)];
    for (const place of described) {
      const first = !place.linkId;
      // What runs there already is more than planned, even if nobody has said so yet.
      if (first) place.state = place.found && architectureState === "To-Be" ? "Both" : architectureState;
      const said = place.found && role?.startsWith(FOUND_ROLE) ? null : role;
      // A role that does not say so must not hide that only the database was found there.
      if (said && (first || !place.role)) place.role = place.role && !keepsData(link) ? `${place.role}, ${said}` : said;
      place.entryApplicationId ??= link.entryApplicationId;
      place.addresses = uniqueAddresses([...(link.address ? [link.address] : []), ...place.addresses]);
      place.linkId ??= link.id;
    }
  }
  return [...places.values()].flat();
}

type Way = Pick<Interface, "integrationPattern" | "viaApplicationId">;

/** Whether others open the connection to the target. A broker keeps the data until the target fetches it, and a database is asked by its reader. */
export const callsTarget = ({ integrationPattern, viaApplicationId }: Way) =>
  integrationPattern !== "Database Integration" && !(viaApplicationId && (integrationPattern === "Asynchronous Messaging" || integrationPattern === "Event Streaming"));

/** The addresses at which the calls of an interface arrive on this way. The website of an application is not where its database answers. */
export function calledAt(iface: Way, { from, to }: { from: Pick<Deployment, "addresses" | "role"> | null; to: Pick<Deployment, "addresses"> | null }): string[] {
  if (iface.integrationPattern !== "Database Integration") return callsTarget(iface) ? (to?.addresses ?? []) : [];
  // Somebody who enters the place of a database means its own address, even if it looks like a website.
  return from?.addresses.filter((address) => !isWebsite(address) || (keepsData(from) && !schemeOf(address))) ?? [];
}

/**
 * Every interface as it runs, once for each environment in which one of its ends
 * does. The current and the target landscape are worked out on their own, so a
 * planned move never makes the present place uncertain.
 */
export function pathsOf(
  model: { interfaces: Pick<Interface, "id" | "sourceApplicationId" | "targetApplicationId" | "viaApplicationId" | "integrationPattern" | "architectureState">[] },
  deployments: Deployment[],
): RuntimePath[] {
  const byApplication = new Map<string, Deployment[]>();
  for (const deployment of deployments) {
    const known = byApplication.get(deployment.applicationId);
    if (known) known.push(deployment);
    else byApplication.set(deployment.applicationId, [deployment]);
  }
  const placesOf = (applicationId: string) => byApplication.get(applicationId) ?? [];

  return model.interfaces.flatMap(({ id: interfaceId, sourceApplicationId, targetApplicationId, viaApplicationId, integrationPattern, architectureState }) => {
    // The reader calls the database of the owner. Everywhere else the source calls or sends.
    const readsDatabase = integrationPattern === "Database Integration";
    const answering = readsDatabase ? sourceApplicationId : targetApplicationId;
    return unique([...placesOf(sourceApplicationId), ...placesOf(targetApplicationId)].map((d) => d.environment)).flatMap((environment) => {
      const paths = new Map<string, RuntimePath>();
      for (const landscape of ["As-Is", "To-Be"] as const) {
        const exists = (state: ArchitectureState) => state === "Both" || state === landscape;
        const ends = (applicationId: string, store: boolean): (Deployment | null)[] => {
          const there = placesOf(applicationId).filter((d) => d.environment === environment && exists(d.state));
          const fitting = there.filter((d) => keepsData(d) === store);
          return fitting.length ? fitting : there.length ? there : [null];
        };
        const from = ends(sourceApplicationId, readsDatabase);
        const to = ends(targetApplicationId, false);
        if (!exists(architectureState) || (!from[0] && !to[0])) continue;
        const [place, ...others] = readsDatabase ? from : to;
        const certain = !others.length && (!!place || !placesOf(answering).length);
        for (const a of from) {
          for (const b of to) {
            const key = [a, b].map((d) => (d ? `on ${d.assetId}` : "")).join(" ");
            const known = paths.get(key);
            paths.set(key, { interfaceId, environment, from: a, viaApplicationId, to: b, state: known ? "Both" : landscape, certain: certain && (known?.certain ?? true) });
          }
        }
      }
      return [...paths.values()];
    });
  });
}
