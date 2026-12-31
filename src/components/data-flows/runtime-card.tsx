"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { StateBadge } from "@/components/badges";
import { useViewMode } from "@/components/layout/view-mode";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { Interface } from "@/lib/db/schema";
import { visibleInMode, type ViewMode } from "@/lib/delta";
import { ENVIRONMENTS } from "@/lib/domain";
import { pathsOf, type Deployment } from "@/lib/runtime";

interface Step {
  title: React.ReactNode;
  lines: React.ReactNode[];
}

/** An interface that exists in one landscape only is shown as it runs there, whatever the switch in the header says. */
const landscapeOf = ({ architectureState }: Interface, mode: ViewMode): ViewMode => (architectureState === "As-Is" ? "as-is" : architectureState === "To-Be" ? "to-be" : mode);

/** Whether others open the connection to the target. A broker keeps the data until the target fetches it, and a database is asked by its reader. */
const callsTarget = ({ integrationPattern, viaApplicationId }: Interface) =>
  integrationPattern !== "Database Integration" && !(viaApplicationId && (integrationPattern === "Asynchronous Messaging" || integrationPattern === "Event Streaming"));

const withoutScheme = (address: string) => address.replace(/^https?:\/\//, "");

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
  // Each landscape on its own: an application that moves does not run in two places.
  const paths = (landscape === "delta" ? (["as-is", "to-be"] as const) : [landscape]).flatMap((one) => pathsOf({ interfaces: [iface] }, deployments.filter((d) => visibleInMode(d.state, one))));
  const environments = ENVIRONMENTS.filter((environment) => paths.some((path) => path.environment === environment));
  const ends = [iface.sourceApplicationId, iface.targetApplicationId].map((id) => ({ id, ...applications[id] }));
  const [source, target] = ends;
  const isDatabase = iface.integrationPattern === "Database Integration";

  const link = (id: string) => (
    <Link href={`/applications/${id}`} className="hover:text-primary hover:underline">
      {applications[id].name}
    </Link>
  );
  const place = ({ assetId, state }: Deployment) => {
    if (!assetId) return "on a server that is not linked to an IT asset yet";
    const { name, location } = assets[assetId];
    return (
      <>
        on{" "}
        <Link href={`/assets/${assetId}`} className="text-foreground underline underline-offset-2 hover:text-primary">
          {name}
        </Link>
        {location && `, ${location}`}
        {landscape === "delta" && state !== "Both" && (
          <span className="ml-1.5">
            <StateBadge value={state} />
          </span>
        )}
      </>
    );
  };
  const end = ({ id, external }: (typeof ends)[number], places: Deployment[], environment: string): Step => ({
    title: link(id),
    lines: places.length ? places.map(place) : [external ? "external service (SaaS)" : `not known to run in ${environment}`],
  });

  function chains(environment: (typeof ENVIRONMENTS)[number]) {
    const here = paths.filter((path) => path.environment === environment);
    // Every place of the source goes to every place of the target, so the sources need saying only once.
    const sources = [...new Set(here.flatMap(({ from }) => from ?? []))];
    return [...new Set(here.map(({ to }) => to))].map((to) => {
      const certain = here.every((path) => path.to !== to || path.certain);
      const steps: Step[] = [end(source, sources, environment)];
      // The website of an application is not where its database answers.
      const addresses = isDatabase ? [...new Set(sources.flatMap((from) => from.addresses))].filter((address) => !/^https?:/.test(address)) : callsTarget(iface) ? (to?.addresses ?? []) : [];
      if (iface.viaApplicationId) steps.push({ title: link(iface.viaApplicationId), lines: ["passes it on"] });
      if (to?.entryApplicationId && callsTarget(iface)) steps.push({ title: link(to.entryApplicationId), lines: [`stands in front of ${target.name}`] });
      if (addresses.length) {
        steps.push({
          title: addresses.slice(0, 2).map(withoutScheme).join(", "),
          lines: [addresses.length > 2 && `and ${addresses.length - 2} more`, isDatabase || !to?.proxy ? "address" : `address, answered by ${to.proxy}`].filter(Boolean),
        });
      }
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
              {ends
                .filter((e) => !e.external)
                .map((e) => e.name)
                .join(" and ")}{" "}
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
