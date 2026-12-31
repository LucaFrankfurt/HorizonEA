"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { elsewhereText, EXTERNAL, PlaceState, UNLINKED_SERVER } from "@/components/deployments/place-facts";
import { useViewMode } from "@/components/layout/view-mode";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { Interface } from "@/lib/db/schema";
import { visibleInMode, type ViewMode } from "@/lib/delta";
import { ENVIRONMENTS } from "@/lib/domain";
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
  const landscape = landscapeOf(iface, mode);
  const paths = pathsOf({ interfaces: [iface] }, deployments).filter((path) => visibleInMode(path.state, landscape));
  const environments = ENVIRONMENTS.filter((environment) => paths.some((path) => path.environment === environment));
  const ends = [iface.sourceApplicationId, iface.targetApplicationId].map((id) => ({ id, ...applications[id] }));
  const [source, target] = ends;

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
  const end = ({ id, external }: (typeof ends)[number], places: Deployment[], here: string): Step => {
    const elsewhere = ENVIRONMENTS.filter((environment) => environment !== here && deployments.some((d) => d.applicationId === id && d.environment === environment && visibleInMode(d.state, landscape)));
    return { title: link(id), lines: places.length ? places.map(place) : [external && !elsewhere.length ? EXTERNAL : elsewhereText(elsewhere)] };
  };

  function chains(environment: (typeof ENVIRONMENTS)[number]) {
    const here = paths.filter((path) => path.environment === environment);
    // Every place of the source goes to every place of the target, so the sources need saying only once.
    const sources = [...new Set(here.flatMap(({ from }) => from ?? []))];
    return [...new Set(here.map(({ to }) => to))].map((to) => {
      const certain = here.every((path) => path.to !== to || path.certain);
      const steps: Step[] = [end(source, sources, environment)];
      const addresses = [...new Set(here.filter((path) => path.to === to).flatMap((path) => calledAt(iface, path)))];
      if (iface.viaApplicationId) steps.push({ title: link(iface.viaApplicationId), lines: ["Passes it on"] });
      if (to?.entryApplicationId && callsTarget(iface)) steps.push({ title: link(to.entryApplicationId), lines: [`Stands in front of ${target.name}`] });
      // The proxy of the server only passes on calls to an application, not those to its database.
      if (addresses.length) steps.push({ title: <span title={addresses.join("\n")}>{addressText(addresses)}</span>, lines: [callsTarget(iface) && to?.proxy ? `Reached through ${to.proxy}` : "Address"] });
      const last = end(target, to ? [to] : [], environment);
      if (!certain) {
        last.title = (
          <span className="flex flex-wrap items-center gap-1.5">
            {last.title}
            <Badge dot={false}>Possible</Badge>
          </span>
        );
      }
      return { certain, steps: [...steps, last] };
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>How it runs</CardTitle>
        <CardDescription>Follows from the connections and from the IT assets linked to the two applications. Nothing of it is entered here.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {environments.map((environment) => {
          const routes = chains(environment);
          const possible = routes.filter((route) => !route.certain).length;
          return (
            <section key={environment} aria-label={environment} className="flex flex-col gap-4 sm:gap-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{environment}</h4>
              {routes.map(({ steps }, route) => (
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
              {possible > 0 && (
                <p className="text-xs text-muted-foreground">
                  {target.name} runs in {possible} places here. Nothing says which one answers, so each way is only possible.
                </p>
              )}
            </section>
          );
        })}
        {!environments.length &&
          (source.external && target.external ? (
            <p className="text-sm text-muted-foreground">Both ends are external services (SaaS). Nothing of this runs on servers of your own.</p>
          ) : (
            <p className="text-sm text-muted-foreground">
              Nobody has said yet where{" "}
              {listNames(ends.filter((e) => !e.external).map((e) => e.name))}{" "}
              run{ends.filter((e) => !e.external).length === 1 && "s"}. Link an IT asset on the page of the application, or connect Coolify under{" "}
              <Link href="/settings/connections" className="text-primary underline underline-offset-4">
                Settings → Connections
              </Link>
              , which finds servers and addresses by itself.
            </p>
          ))}
      </CardContent>
    </Card>
  );
}
