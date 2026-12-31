import type { LoadedItem } from "./connections/store";
import type { ApplicationAsset, Asset, ConnectionItem, Interface } from "./db/schema";
import { ENVIRONMENTS, type ArchitectureState, type Environment } from "./domain";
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
  /** What the kind of asset says about the place, whatever its role: storage only keeps data, and a network device only passes calls on. */
  serves?: "data" | "network";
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
  /** More entries that turned out to be about the same place, e.g. since the asset has another environment. */
  furtherLinkIds?: string[];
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
  /** False when nothing says which place answers: it runs in several there, or none is known. */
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
export const isFoundLink = ({ role }: Pick<ApplicationAsset, "role">) => !!role?.startsWith(FOUND_ROLE);

/** What an entry says about which place it means. */
export type PlaceEntry = Pick<ApplicationAsset, "applicationId" | "assetId" | "role" | "environment">;
/** In which environment the connections have found an application on an asset. */
export type FoundIn = (link: Pick<PlaceEntry, "applicationId" | "assetId">) => Environment | null;

/** Of several environments the one that matters most counts: production before the others. */
export function foundIn(deployments: Deployment[]): FoundIn {
  const environments = new Map<string, Environment>();
  const spot = ({ applicationId, assetId }: Pick<Deployment, "applicationId" | "assetId">) => `${applicationId} ${assetId}`;
  for (const place of deployments) {
    const known = environments.get(spot(place));
    if (place.found && (!known || ENVIRONMENTS.indexOf(place.environment) < ENVIRONMENTS.indexOf(known))) environments.set(spot(place), place.environment);
  }
  return (link) => environments.get(spot(link)) ?? null;
}

/**
 * The environment an entry is about: its own, or else that of the asset. One that a
 * connection has added is about the environment in which the application was found
 * there; null when it is not found any more.
 */
export const environmentOfLink = (link: PlaceEntry, asset: Pick<Asset, "environment"> | undefined, found: FoundIn): Environment | null =>
  link.environment ?? (isFoundLink(link) ? found(link) : (asset?.environment ?? "Prod"));

/**
 * The environment to store with a changed entry that names none. The change must not
 * move it to another place: one that a connection has added becomes somebody's own
 * with another role, and would be about the environment of the asset from then on.
 */
export function keptEnvironment(before: PlaceEntry, after: PlaceEntry, meaning: (link: PlaceEntry) => Environment | null): Environment | null {
  if (before.environment || after.environment || before.applicationId !== after.applicationId || before.assetId !== after.assetId) return after.environment;
  const meant = meaning(before);
  return meant === meaning(after) ? null : meant;
}

/** What an entry on this asset is there for. A connection has seen the application itself, on whatever kind of asset. */
export const servesOf = (link: Pick<ApplicationAsset, "role">, asset: Partial<Pick<Asset, "assetType">> | undefined): Deployment["serves"] =>
  isFoundLink(link) ? undefined : asset?.assetType === "Storage" ? "data" : asset?.assetType === "Network Device" ? "network" : undefined;

const DATA = /data ?base|datenbank|storage|speicher|\bdb\b/i;
/** The last word says what something is: "Web server" and "Mobile app", but not "Web backups". "Web-" is left over from "Web- und Datenbankserver". */
const APPLICATION = /\b(?:(?:web|(?:web[\s-]?)?(?:app(?:lication)?|anwendung)(?:s|en)?)(?:[\s-]?(?:servers?|hosts?|nodes?|tier|containers?|services?))?|(?:web[\s-]?)?(?:front|back)[\s-]?end)-?$/i;
/** Whose data it is, or what for: "Database for web and mobile app", "Database (web/app)". "Server for application and database" says what runs there. */
const withoutExplanation = (role: string) => role.replace(/([^,;+(]*)(\([^)]*\)|\b(?:for|of|für)\b[^,;+]*)/gi, (whole, before: string) => (DATA.test(before) || !DATA.test(whole) ? before : whole));
/** "Application & database server" names the application next to the data; "Application database" and "Database, Orders" do not. */
const isDataRole = (role: string | null) =>
  DATA.test(role ?? "") && !withoutExplanation(role!).split(/[&+/,;()]|\b(?:and|und|for|of|für)\b/i).some((part) => APPLICATION.test(part.trim()) && !DATA.test(part));

type Purpose = Pick<Deployment, "role" | "serves">;
/** An asset that only keeps data does not answer calls to the application, and does not make them. */
export const keepsData = ({ role, serves }: Purpose) => (serves ? serves === "data" : isDataRole(role));
/** Whether the application itself runs there. */
export const runsApplication = (place: Purpose) => !keepsData(place) && !place.serves;

/** Those places of an application that calls lead to. One that only keeps data or passes calls on counts as long as nothing better is known. */
export function callable<T extends Purpose>(places: T[]): T[] {
  const best = places.filter(runsApplication);
  if (best.length) return best;
  const next = places.filter((place) => place.serves !== "network");
  return next.length ? next : places;
}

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
  const newPlace = (applicationId: string, assetId: string | null, environment: Environment, found: boolean, serves?: Deployment["serves"]): Deployment => {
    const place: Deployment = { applicationId, assetId, environment, state: "Both", role: null, addresses: [], entryApplicationId: null, proxy: proxies.get(assetId ?? "") ?? null, found, ...(serves && { serves }) };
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
  const found = foundIn([...places.values()].flat());
  // The entry that names its environment knows more about it than one that stands for the whole asset.
  const links = model.applicationAssets
    .map((link) => {
      const asset = assets.get(link.assetId);
      return { ...link, named: !!link.environment, environment: environmentOfLink(link, asset, found) ?? asset?.environment ?? "Prod", serves: servesOf(link, asset) };
    })
    .sort((a, b) => Number(b.named) - Number(a.named));

  /** The connection knows the application, but not its server yet. The only entry that fits says which one it is. */
  const takeUnplaced = (link: (typeof links)[number]) => {
    const unplaced = placesAt(link.applicationId, null);
    const index = unplaced.findIndex((d) => d.environment === link.environment && keepsData(d) === keepsData(link));
    const fits = (other: typeof link) =>
      other.applicationId === link.applicationId && other.environment === link.environment && other.architectureState !== "To-Be" && other.serves !== "network" && keepsData(other) === keepsData(link);
    if (index < 0 || links.filter(fits).length !== 1 || !fits(link)) return;
    const [place] = unplaced.splice(index, 1);
    placesAt(link.applicationId, link.assetId).push(Object.assign(place, { assetId: link.assetId, proxy: proxies.get(link.assetId) ?? null }));
    return place;
  };

  for (const link of links) {
    const { applicationId, assetId, environment, named, role, serves, architectureState } = link;
    const place = placesAt(applicationId, assetId).find((d) => d.environment === environment) ?? takeUnplaced(link) ?? newPlace(applicationId, assetId, environment, false, serves);
    const first = !place.linkId;
    // What runs there already is more than planned, even if nobody has said so yet.
    if (first) place.state = place.found && architectureState === "To-Be" ? "Both" : architectureState;
    // Two entries about one place: what is in use must not look planned. The link of a connection says nothing about that.
    else if (place.state !== architectureState && (named || !isFoundLink(link))) place.state = "Both";
    const said = place.found && isFoundLink(link) ? null : role;
    // A role that does not say so must not hide that only the database was found there.
    if (said && (first || !place.role)) place.role = place.role && !isDataRole(role) ? `${place.role}, ${said}` : said;
    place.entryApplicationId ??= link.entryApplicationId;
    place.addresses = uniqueAddresses([...(link.address ? [link.address] : []), ...place.addresses]);
    if (first) place.linkId = link.id;
    else place.furtherLinkIds = [...(place.furtherLinkIds ?? []), link.id];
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
 * planned move never makes the present place uncertain. Whoever passes only some
 * of the deployments says in `placed` which applications have a place at all.
 */
export function pathsOf(
  model: { interfaces: Pick<Interface, "id" | "sourceApplicationId" | "targetApplicationId" | "viaApplicationId" | "integrationPattern" | "architectureState">[] },
  deployments: Deployment[],
  placed: ReadonlySet<string> = new Set(deployments.map((d) => d.applicationId)),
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
          const stores = store ? there.filter(keepsData) : [];
          return stores.length ? stores : there.length ? callable(there) : [null];
        };
        const from = ends(sourceApplicationId, readsDatabase);
        const to = ends(targetApplicationId, false);
        if (!exists(architectureState) || (!from[0] && !to[0])) continue;
        const [place, ...others] = readsDatabase ? from : to;
        const certain = !others.length && (!!place || !placed.has(answering));
        for (const a of from) {
          for (const b of to) {
            // A second place that is only planned makes the way of today no less certain, so the two landscapes share a path only when they say the same.
            const key = [certain, ...[a, b].map((d) => (d ? `on ${d.assetId}` : ""))].join(" ");
            paths.set(key, { interfaceId, environment, from: a, viaApplicationId, to: b, state: paths.has(key) ? "Both" : landscape, certain });
          }
        }
      }
      return [...paths.values()];
    });
  });
}
