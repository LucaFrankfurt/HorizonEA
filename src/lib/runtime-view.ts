import { ENVIRONMENTS, type ArchitectureState, type Environment } from "./domain";
import type { PortfolioModel } from "./risk";
import { calledAt, pathsOf, runsApplication, type Deployment } from "./runtime";

/**
 * Where things run, with names instead of ids: for the page of an application
 * or an asset and for the MCP server. Pure functions.
 */
interface Named {
  id: string;
  name: string;
}

/** An application in one environment on one asset. */
export interface Place extends Omit<Deployment, "applicationId" | "assetId" | "entryApplicationId" | "linkId"> {
  application: Named;
  /** Null when a connection knows the application but not its server. */
  asset: (Named & { assetType: string; environment: Environment; location: string | null }) | null;
  /** Application in front of it. */
  entry: Named | null;
  linkId: string | null;
}

/** An interface of the application, and where its other end runs in the same environment. */
export interface OtherEnd {
  interfaceId: string;
  name: string;
  flow: "outbound" | "inbound" | "both";
  /** Landscape in which the interface runs like this. */
  state: ArchitectureState;
  partner: Named & { hostingModel: string };
  via: Named | null;
  /** Empty when nothing is known, or when it runs elsewhere. `calledAt` are the addresses this interface uses there; whoever only calls has none. */
  places: (Place & { calledAt: string[] })[];
  /** The other end answers: of several places it is only one of them. */
  answers: boolean;
  /** Other environments in which it does run in the landscape of the interface, when nothing is known about this one. */
  elsewhere: Environment[];
}

export interface RunsIn {
  environment: Environment;
  places: Place[];
  otherEnds: OtherEnd[];
}

type Model = Pick<PortfolioModel, "applications" | "assets" | "interfaces">;

const joined = (states: ArchitectureState[]): ArchitectureState => (states.every((state) => state === states[0]) ? states[0] : "Both");

/** What answers calls comes first, then what is there today, then the name. */
const byImportance = (a: Place, b: Place) =>
  Number(runsApplication(b)) - Number(runsApplication(a)) || Number(a.state === "To-Be") - Number(b.state === "To-Be") || (a.asset?.name ?? "").localeCompare(b.asset?.name ?? "");

function placeReader({ applications, assets }: Model) {
  const appById = new Map(applications.map((a) => [a.id, a]));
  const assetById = new Map(assets.map((a) => [a.id, a]));
  const application = (id: string | null) => {
    const found = appById.get(id ?? "");
    return found ? { id: found.id, name: found.name, hostingModel: found.hostingModel as string } : null;
  };
  const place = ({ applicationId, assetId, entryApplicationId, linkId, ...rest }: Deployment): Place => {
    const asset = assetById.get(assetId ?? "");
    const [app, entry] = [application(applicationId)!, application(entryApplicationId)];
    return {
      ...rest,
      application: { id: app.id, name: app.name },
      asset: asset ? { id: asset.id, name: asset.name, assetType: asset.assetType, environment: asset.environment, location: asset.location } : null,
      entry: entry && { id: entry.id, name: entry.name },
      linkId: linkId ?? null,
    };
  };
  return { application, place };
}

/** How an application runs, one entry for each environment, production first. */
export function runtimeOf(model: Model, deployments: Deployment[], applicationId: string): RunsIn[] {
  const { application, place } = placeReader(model);
  const own = deployments.filter((d) => d.applicationId === applicationId);
  const interfaces = model.interfaces.filter((i) => i.sourceApplicationId === applicationId || i.targetApplicationId === applicationId);
  const paths = pathsOf({ interfaces }, deployments);

  return ENVIRONMENTS.filter((environment) => own.some((d) => d.environment === environment)).map((environment) => ({
    environment,
    places: own.filter((d) => d.environment === environment).map(place).sort(byImportance),
    otherEnds: interfaces.flatMap((iface): OtherEnd[] => {
      const outbound = iface.sourceApplicationId === applicationId;
      const partner = application(outbound ? iface.targetApplicationId : iface.sourceApplicationId)!;
      const taken = paths.filter((path) => path.interfaceId === iface.id && path.environment === environment && (outbound ? path.from : path.to));
      if (!taken.length) return [];
      const inLandscape = (state: ArchitectureState) => [state, iface.architectureState].includes("Both") || state === iface.architectureState;
      // Seen from one end it does not matter which of its own places the path starts at.
      const places = new Map<Deployment, ArchitectureState[]>();
      for (const path of taken) {
        const there = outbound ? path.to : path.from;
        if (there) places.set(there, [...(places.get(there) ?? []), path.state]);
      }
      return [
        {
          interfaceId: iface.id,
          name: iface.name,
          flow: iface.direction === "Bidirectional" ? "both" : outbound ? "outbound" : "inbound",
          state: joined(taken.map((path) => path.state)),
          partner,
          via: application(iface.viaApplicationId),
          places: [...places].map(([there, states]) => ({ ...place(there), state: joined(states), calledAt: calledAt(iface, { from: outbound ? null : there, to: outbound ? there : null }) })).sort(byImportance),
          answers: outbound !== (iface.integrationPattern === "Database Integration"),
          elsewhere: places.size ? [] : ENVIRONMENTS.filter((e) => e !== environment && deployments.some((d) => d.applicationId === partner.id && d.environment === e && inLandscape(d.state))),
        },
      ];
    }),
  }));
}

/** What runs on an asset, production first. */
export function placesOn(model: Model, deployments: Deployment[], assetId: string): Place[] {
  const { place } = placeReader(model);
  return deployments
    .filter((d) => d.assetId === assetId)
    .map(place)
    .sort((a, b) => ENVIRONMENTS.indexOf(a.environment) - ENVIRONMENTS.indexOf(b.environment) || a.application.name.localeCompare(b.application.name));
}

/** Ids of the applications on an asset. A connection may have found some that nobody has linked yet. */
export const applicationsOn = (deployments: Deployment[], assetId: string) => new Set(deployments.filter((d) => d.assetId === assetId).map((d) => d.applicationId));
