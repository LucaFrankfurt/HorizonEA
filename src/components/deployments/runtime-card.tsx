"use client";

import { ArrowLeft, ArrowLeftRight, ArrowRight } from "lucide-react";
import Link from "next/link";
import { EolBadge } from "@/components/badges";
import type { Option } from "@/components/forms/entity-form";
import { useViewMode } from "@/components/layout/view-mode";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { visibleInMode, type ViewMode } from "@/lib/delta";
import type { ApplicationAsset } from "@/lib/db/schema";
import type { EolStatus } from "@/lib/risk";
import { addressText } from "@/lib/place-addresses";
import type { OtherEnd, Place, RunsIn } from "@/lib/runtime-view";
import { AddDeployment, PlaceActions } from "./deployment-actions";
import { elsewhereText, EXTERNAL, PlaceRoute, PlaceState, placeSource, UNLINKED_SERVER } from "./place-facts";

/** What the page knows about an asset besides its name. */
export type AssetFacts = Record<string, { platform: string | null; eol: { status: EolStatus; label: string } | null }>;

const linkStyle = "font-medium hover:text-primary hover:underline";
const FLOW = {
  outbound: { Icon: ArrowRight, label: "Calls or sends to" },
  inbound: { Icon: ArrowLeft, label: "Called by or receives from" },
  both: { Icon: ArrowLeftRight, label: "Exchanges data with" },
};

function PlaceRow({ place, facts, children }: { place: Place; facts: AssetFacts[string] | undefined; children: React.ReactNode }) {
  const { asset, role } = place;
  const about = [asset?.assetType, asset?.location, facts?.platform, role, placeSource(place)].filter(Boolean);
  return (
    <li className="flex items-start gap-2 px-3 py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          {asset ? (
            <Link href={`/assets/${asset.id}`} className={linkStyle}>
              {asset.name}
            </Link>
          ) : (
            <span className="font-medium">On {UNLINKED_SERVER}</span>
          )}
          <PlaceState state={place.state} />
          {facts?.eol && <EolBadge {...facts.eol} />}
        </span>
        <PlaceRoute place={place} />
        <p className="text-xs text-muted-foreground">{about.join(" · ")}</p>
        {!asset && <p className="text-xs text-muted-foreground">To see where it runs, say under Settings → Connections which IT asset the server is.</p>}
      </div>
      {children}
    </li>
  );
}

/** Interfaces with the same partner that take the same way are one row. */
function groupRows(ends: OtherEnd[]) {
  const rows = new Map<string, OtherEnd & { names: string[] }>();
  for (const end of ends) {
    const key = JSON.stringify([end.flow, end.partner.id, end.via?.id, end.state, end.places.map((p) => p.asset?.id)]);
    const row = rows.get(key);
    if (row) row.names.push(end.name);
    else rows.set(key, { ...end, names: [end.name] });
  }
  return [...rows.values()].sort((a, b) => a.partner.name.localeCompare(b.partner.name));
}

function whereabouts({ places, answers, elsewhere, partner }: OtherEnd, here: Set<string | undefined>) {
  if (places.length) {
    const texts = places.map(({ asset, calledAt }) => {
      const at = calledAt.length ? ` at ${addressText(calledAt, 1)}` : "";
      if (!asset) return `${UNLINKED_SERVER}${at}`;
      return `${asset.name}${here.has(asset.id) ? " (same as above)" : asset.location ? `, ${asset.location}` : ""}${at}`;
    });
    return texts.join(answers ? " or " : " and ");
  }
  if (elsewhere.length) return elsewhereText(elsewhere);
  return partner.hostingModel === "SaaS" ? EXTERNAL : null;
}

function OtherEnds({ runsIn: { environment, places, otherEnds }, mode, open }: { runsIn: RunsIn; mode: ViewMode; open: boolean }) {
  const here = new Set(places.map((place) => place.asset?.id));
  const visible = otherEnds.filter((end) => visibleInMode(end.state, mode)).map((end) => ({ ...end, places: end.places.filter((place) => visibleInMode(place.state, mode)) }));
  const rows = groupRows(visible).map((row) => ({ ...row, where: whereabouts(row, here) }));
  const known = rows.filter((row) => row.where);
  const unknown = [...new Map(rows.filter((row) => !row.where).map((row) => [row.partner.id, row.partner])).values()];
  if (!known.length) return null;
  return (
    <details open={open} className="mt-2 rounded-lg border bg-muted/40">
      <summary className="cursor-pointer px-3 py-2 text-xs font-medium">
        {visible.length === 1 ? "Where the other end of 1 interface runs" : `Where the other ends of ${visible.length} interfaces run`} in {environment}
      </summary>
      <ul className="divide-y border-t">
        {known.map(({ interfaceId, flow, partner, names, via, where, state }) => {
          const { Icon, label } = FLOW[flow];
          return (
            <li key={interfaceId} className="flex flex-col gap-x-4 gap-y-0.5 px-3 py-2 sm:flex-row">
              <div className="flex min-w-0 gap-1.5 sm:w-2/5">
                <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" role="img" aria-label={label} />
                <div className="min-w-0">
                  <span className="flex flex-wrap items-center gap-x-2 text-sm">
                    <Link href={`/applications/${partner.id}`} className={linkStyle}>
                      {partner.name}
                    </Link>
                    {mode === "delta" && <PlaceState state={state} />}
                  </span>
                  <p className="text-xs text-muted-foreground">{names.join(", ")}</p>
                </div>
              </div>
              <div className="min-w-0 pl-5 text-xs leading-5 [overflow-wrap:anywhere] sm:flex-1 sm:pl-0">
                <p>{where}</p>
                {via && <p className="text-muted-foreground">Passed on by {via.name}</p>}
              </div>
            </li>
          );
        })}
      </ul>
      {unknown.length > 0 && (
        <p className="border-t px-3 py-2 text-xs text-muted-foreground">
          Not recorded where these run:{" "}
          {unknown.map((partner, i) => (
            <span key={partner.id}>
              {i > 0 && ", "}
              <Link href={`/applications/${partner.id}`} className="underline underline-offset-2 hover:text-foreground">
                {partner.name}
              </Link>
            </span>
          ))}
        </p>
      )}
    </details>
  );
}

/** The physical side of an application, one block for each environment. */
export function RuntimeCard({
  applicationId,
  runtime,
  links,
  facts,
  assets,
  applications,
}: {
  applicationId: string;
  runtime: RunsIn[];
  /** What somebody has entered, for the forms. */
  links: ApplicationAsset[];
  facts: AssetFacts;
  assets: Option[];
  applications: Option[];
}) {
  const { mode } = useViewMode();
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <CardTitle>How it runs</CardTitle>
          <CardDescription>Servers, addresses and what stands in front of them, for each environment.</CardDescription>
        </div>
        <AddDeployment applicationId={applicationId} assets={assets} applications={applications} />
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {runtime.map((runsIn, i) => (
          <section key={runsIn.environment} aria-label={runsIn.environment}>
            <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{runsIn.environment}</h4>
            <ul className="divide-y rounded-lg border">
              {runsIn.places.map((place) => (
                <PlaceRow key={place.asset?.id ?? "unknown"} place={place} facts={facts[place.asset?.id ?? ""]}>
                  <PlaceActions place={place} link={links.find((link) => link.id === place.linkId)} applications={applications} />
                </PlaceRow>
              ))}
            </ul>
            <OtherEnds runsIn={runsIn} mode={mode} open={i === 0} />
          </section>
        ))}
      </CardContent>
    </Card>
  );
}
