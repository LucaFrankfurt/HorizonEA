import Link from "next/link";
import { Fragment } from "react";
import { Badge } from "@/components/ui/badge";
import type { Environment } from "@/lib/domain";
import { addressText } from "@/lib/place-addresses";
import type { Place } from "@/lib/runtime-view";
import { listNames } from "@/lib/utils";

/** The words for places, the same on the pages of applications, IT assets and interfaces and on the map. */
export const UNLINKED_SERVER = "a server that is not linked to an IT asset yet";
export const EXTERNAL = "External service, run by its vendor (SaaS)";
export const placeSource = ({ found }: Pick<Place, "found">) => (found ? "Found by a connection" : "Entered by hand");

/** Of an application without a place in this environment. */
export const elsewhereText = (environments: Environment[]) => (environments.length ? `Only known in ${listNames(environments)}` : "Not recorded where it runs");

/** "Reached at shop.example.com through Edge CDN, then Traefik 3.8.3", or nothing when nobody knows. */
export function PlaceRoute({ place: { addresses, entry, proxy } }: { place: Place }) {
  if (!addresses.length && !entry) return null;
  const through = [
    entry && (
      <Link href={`/applications/${entry.id}`} className="font-medium text-foreground hover:text-primary hover:underline">
        {entry.name}
      </Link>
    ),
    // The proxy of the server only passes on what has a domain.
    addresses.length > 0 && proxy,
  ].filter(Boolean);
  return (
    <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
      Reached
      {addresses.length > 0 && (
        <>
          {" at "}
          <span className="font-medium text-foreground" title={addresses.join("\n")}>
            {addressText(addresses)}
          </span>
        </>
      )}
      {through.map((step, i) => (
        <Fragment key={i}>
          {i ? ", then " : " through "}
          {step}
        </Fragment>
      ))}
    </p>
  );
}

/** Only for a place that is not there in both landscapes. */
export function PlaceState({ state }: Pick<Place, "state">) {
  if (state === "Both") return null;
  return state === "To-Be" ? (
    <Badge tone="violet" title="Part of the target landscape only: it does not run there yet">
      Planned (To-Be)
    </Badge>
  ) : (
    <Badge tone="amber" title="Part of the current landscape only: it will not run there in future">
      Leaves (As-Is)
    </Badge>
  );
}
