import type { LoadedItem } from "./connections/store";
import type { ConnectionItem, Interface } from "./db/schema";
import type { ArchitectureState, Environment } from "./domain";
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
}

/** An interface in one environment. An end without a deployment, such as a SaaS, is null. */
export interface RuntimePath {
  interfaceId: string;
  environment: Environment;
  from: Deployment | null;
  /** Application that passes the data on. */
  viaApplicationId: string | null;
  to: Deployment | null;
  /** False when the target runs in several places and nothing says which one answers. */
  certain: boolean;
}

export type RuntimeItem = Pick<LoadedItem, "connectionId" | "kind" | "externalId" | "name" | "snapshot" | "decision" | "recordId" | "missingSince">;

/** "Shop / staging" or "db-dev-1"; everything that does not say so is taken for production. */
export function environmentOf({ name, snapshot }: Pick<ConnectionItem, "name" | "snapshot">): Environment {
  const words = `${name} ${snapshot.facts.Project ?? ""}`.toLowerCase().split(/[^a-z]+/);
  if (words.some((word) => ["dev", "development"].includes(word))) return "Dev";
  return words.some((word) => ["staging", "stage", "test", "testing"].includes(word)) ? "Staging" : "Prod";
}

const RUNS: ReadonlySet<string> = new Set(["application", "service", "database"]);
const listed = (text: string | undefined) => text?.split(", ").filter(Boolean) ?? [];
const unique = (values: string[]) => [...new Set(values)];

/** What the connections have found, completed by what people have entered. */
export function deploymentsOf(model: Pick<PortfolioModel, "assets" | "applicationAssets">, items: RuntimeItem[]): Deployment[] {
  const present = items.filter((item) => item.decision === "linked" && item.recordId && !item.missingSince);
  const servers = new Map(present.filter((item) => item.kind === "server").map((item) => [`${item.connectionId} ${item.externalId}`, item]));

  const found = new Map<string, Deployment>();
  for (const item of present) {
    if (!RUNS.has(item.kind)) continue;
    const environment = environmentOf(item);
    for (const uuid of item.snapshot.runsOn.length ? item.snapshot.runsOn : [""]) {
      const server = servers.get(`${item.connectionId} ${uuid}`);
      const key = `${item.recordId} ${server?.recordId} ${environment}`;
      const known = found.get(key);
      found.set(key, {
        applicationId: item.recordId!,
        assetId: server?.recordId ?? null,
        environment,
        state: "Both",
        role: null,
        addresses: unique([...(known?.addresses ?? []), ...listed(item.snapshot.facts.Domains)]),
        entryApplicationId: null,
        proxy: server?.snapshot.facts.Proxy ?? null,
        found: true,
      });
    }
  }

  const assets = new Map(model.assets.map((asset) => [asset.id, asset]));
  const entered: Deployment[] = [];
  for (const { applicationId, assetId, environment, role, address, entryApplicationId, architectureState } of model.applicationAssets) {
    const same = [...found.values()].filter((d) => d.applicationId === applicationId && d.assetId === assetId && (!environment || d.environment === environment));
    // An entry about a place the connection knows as well only adds what the connection cannot know.
    for (const deployment of same) {
      deployment.role ??= role;
      deployment.entryApplicationId ??= entryApplicationId;
      deployment.state = architectureState;
      if (address) deployment.addresses = unique([address, ...deployment.addresses]);
    }
    if (same.length) continue;
    entered.push({ applicationId, assetId, environment: environment ?? assets.get(assetId)?.environment ?? "Prod", state: architectureState, role, addresses: address ? [address] : [], entryApplicationId, proxy: null, found: false });
  }
  return [...found.values(), ...entered];
}

/** An asset that only keeps data does not answer calls to the application, and does not make them. */
export const keepsData = ({ role }: Deployment) => /data ?base|datenbank|storage|speicher|\bdb\b/i.test(role ?? "");

/** Every interface as it runs, once for each environment in which one of its ends does. */
export function pathsOf(
  model: { interfaces: Pick<Interface, "id" | "sourceApplicationId" | "targetApplicationId" | "viaApplicationId" | "integrationPattern">[] },
  deployments: Deployment[],
): RuntimePath[] {
  const byApplication = new Map<string, Deployment[]>();
  for (const deployment of deployments) byApplication.set(deployment.applicationId, [...(byApplication.get(deployment.applicationId) ?? []), deployment]);

  const placesOf = (applicationId: string, environment: Environment, store: boolean) => {
    const there = (byApplication.get(applicationId) ?? []).filter((d) => d.environment === environment);
    const fitting = there.filter((d) => keepsData(d) === store);
    return fitting.length ? fitting : there;
  };
  return model.interfaces.flatMap(({ id: interfaceId, sourceApplicationId, targetApplicationId, viaApplicationId, integrationPattern }) => {
    const ends = [...(byApplication.get(sourceApplicationId) ?? []), ...(byApplication.get(targetApplicationId) ?? [])];
    return unique(ends.map((d) => d.environment)).flatMap((name) => {
      const environment = name as Environment;
      const from = placesOf(sourceApplicationId, environment, integrationPattern === "Database Integration");
      const to = placesOf(targetApplicationId, environment, false);
      return (from.length ? from : [null]).flatMap((a) =>
        (to.length ? to : [null]).map((b): RuntimePath => ({ interfaceId, environment, from: a, viaApplicationId, to: b, certain: to.length <= 1 })),
      );
    });
  });
}
