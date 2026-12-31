"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { elsewhereText, EXTERNAL, PlaceState, UNLINKED_SERVER } from "@/components/deployments/place-facts";
import { useHasRole } from "@/components/layout/access";
import { useViewMode } from "@/components/layout/view-mode";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { Interface } from "@/lib/db/schema";
import { visibleInMode, type ViewMode } from "@/lib/delta";
import { ENVIRONMENTS, type Environment } from "@/lib/domain";
import { addressText } from "@/lib/place-addresses";
import { calledAt, callsTarget, pathsOf, type Deployment } from "@/lib/runtime";
import { listNames } from "@/lib/utils";

interface Step {
  title: React.ReactNode;
  lines: React.ReactNode[];
}

/** An interface that exists in one landscape only is shown as it runs there, whatever the switch in the header says. */
const landscapeOf = ({ architectureState }: Interface, mode: ViewMode): ViewMode => (architectureState === "As-Is" ? "as-is" : architectureState === "To-Be" ? "to-be" : mode);

/** The way an interface takes in every environment: place, what is in between, place. Worked out, not entered. */
export function RuntimeCard({
  iface,
  applications,
  assets,
  deployments,
}: {
  iface: Interface;
  /** The two ends and whatever stands between them. */
  applications: Record<string, { name: string; external: boolean }>;
  assets: Record<string, { name: string; location: string | null }>;
  /** Of the two ends. */
  deployments: Deployment[];
}) {
  const { mode } = useViewMode();
  const canEdit = useHasRole("editor");
  const landscape = landscapeOf(iface, mode);
  const paths = pathsOf({ interfaces: [iface] }, deployments).filter((path) => visibleInMode(path.state, landscape));
  const environments = ENVIRONMENTS.filter((environment) => paths.some((path) => path.environment === environment));
  const ends = [iface.sourceApplicationId, iface.targetApplicationId].map((id) => ({ id, ...applications[id] }));
  type End = (typeof ends)[number];
  const [source, target] = ends;
  // A database is asked by its reader. Everywhere else the target answers.
  const readsDatabase = iface.integrationPattern === "Database Integration";
  const answering = readsDatabase ? source : target;
  const placesOf = (id: string) => deployments.filter((d) => d.applicationId === id);

  const link = (id: string) => (
    <Link href={`/applications/${id}`} className="hover:text-primary hover:underline">
      {applications[id].name}
    </Link>
  );
  const place = ({ assetId, state }: Deployment) => {
    if (!assetId) return `On ${UNLINKED_SERVER}`;
    const { name, location } = assets[assetId];
    return (
      <>
        On{" "}
        <Link href={`/assets/${assetId}`} className="text-foreground underline underline-offset-2 hover:text-primary">
          {name}
        </Link>
        {location && `, ${location}`}
        {landscape === "delta" && (
          <span className="ml-1.5">
            <PlaceState state={state} />
          </span>
        )}
      </>
    );
  };
  /** Of an end without a place in this environment. */
  const whereabouts = ({ id, external }: End, here: Environment) => {
    const elsewhere = ENVIRONMENTS.filter((environment) => environment !== here && placesOf(id).some((d) => d.environment === environment && visibleInMode(d.state, landscape)));
    if (!elsewhere.length && placesOf(id).length) return "Only recorded for the other architecture state";
    return external && !elsewhere.length ? EXTERNAL : elsewhereText(elsewhere);
  };
  const end = (which: End, places: Deployment[], here: Environment, isOpen: boolean): Step => ({
    title:
      isOpen && which === answering ? (
        <span className="flex flex-wrap items-center gap-1.5">
          {link(which.id)}
          <Badge dot={false}>Possible</Badge>
        </span>
      ) : (
        link(which.id)
      ),
    lines: places.length ? places.map(place) : [whereabouts(which, here)],
  });

  /** Why nobody can say what answers in an environment; null when it is clear. */
  function doubt(environment: Environment) {
    const open = paths.filter((path) => path.environment === environment && !path.certain);
    const places = new Set(open.flatMap(({ from, to }) => (readsDatabase ? from : to) ?? []));
    // With a single place the others belong to the architecture state that is not shown.
    if (!open.length || places.size === 1) return null;
    if (places.size) return `${answering.name} runs in ${places.size} places here. Nothing says which one answers, so each way is only possible.`;
    const inOther = placesOf(answering.id).some((d) => d.environment === environment);
    return `${answering.name} is not known to run in ${environment}${inOther ? ` in the ${open[0].state} state` : ""}, so nobody can say what answers there.`;
  }

  function chains(environment: Environment, isOpen: boolean) {
    const here = paths.filter((path) => path.environment === environment);
    // Every place of the source goes to every place of the target, so the sources need saying only once.
    const sources = [...new Set(here.flatMap(({ from }) => from ?? []))];
    return [...new Set(here.map(({ to }) => to))].map((to) => {
      const isPossible = isOpen && here.some((path) => path.to === to && !path.certain);
      const steps: Step[] = [end(source, sources, environment, isPossible)];
      const addresses = [...new Set(here.filter((path) => path.to === to).flatMap((path) => calledAt(iface, path)))];
      if (iface.viaApplicationId) steps.push({ title: link(iface.viaApplicationId), lines: ["Passes it on"] });
      if (to?.entryApplicationId && callsTarget(iface)) steps.push({ title: link(to.entryApplicationId), lines: [`Stands in front of ${target.name}`] });
      // The proxy of the server only passes on calls to an application, not those to its database.
      if (addresses.length) steps.push({ title: <span title={addresses.join("\n")}>{addressText(addresses)}</span>, lines: [callsTarget(iface) && to?.proxy ? `Reached through ${to.proxy}` : "Address"] });
      return [...steps, end(target, to ? [to] : [], environment, isPossible)];
    });
  }

  function nothingToShow() {
    const who = (some: End[]) => `${listNames(some.map((e) => e.name))} run${some.length === 1 ? "s" : ""}`;
    const recorded = ends.filter((e) => placesOf(e.id).length);
    if (recorded.length) {
      const { architectureState: state } = iface;
      return (
        <>
          Where {who(recorded)} is recorded for the other architecture state only.{" "}
          {state === "Both" ? "Use the switch at the top to see it." : `This interface is part of the ${state} state.${canEdit ? " On the page of the application you can add where it runs there." : ""}`}
        </>
      );
    }
    const own = ends.filter((e) => !e.external);
    if (!own.length) return "Both ends are external services (SaaS). Nothing of this runs on servers of your own.";
    return (
      <>
        Nobody has said yet where {who(own)}.
        {canEdit && (
          <>
            {" "}
            Link an IT asset on the page of the application, or connect Coolify under{" "}
            <Link href="/settings/connections" className="text-primary underline underline-offset-4">
              Settings → Connections
            </Link>
            , which finds servers and addresses by itself.
          </>
        )}
      </>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>How it runs</CardTitle>
        <CardDescription>Follows from the connections and from the IT assets linked to the two applications. Nothing of it is entered here.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {environments.map((environment) => {
          const open = doubt(environment);
          return (
            <section key={environment} aria-label={environment} className="flex flex-col gap-4 sm:gap-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{environment}</h4>
              {chains(environment, !!open).map((steps, route) => (
                <ol key={route} className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap">
                  {steps.map(({ title, lines }, i) => (
                    <li key={i} className="flex min-w-0 max-w-full flex-col gap-1.5 sm:flex-row">
                      {i > 0 && <ArrowRight aria-hidden className="size-4 shrink-0 text-muted-foreground max-sm:ml-4 max-sm:rotate-90 sm:self-center" />}
                      <div className="min-w-0 rounded-lg border bg-muted/40 px-3 py-2 max-sm:w-fit sm:max-w-72">
                        <div className="text-sm font-medium">{title}</div>
                        {lines.map((line, n) => (
                          <p key={n} className="text-xs text-muted-foreground">
                            {line}
                          </p>
                        ))}
                      </div>
                    </li>
                  ))}
                </ol>
              ))}
              {open && <p className="text-xs text-muted-foreground">{open}</p>}
            </section>
          );
        })}
        {!environments.length && <p className="text-sm text-muted-foreground">{nothingToShow()}</p>}
      </CardContent>
    </Card>
  );
}
