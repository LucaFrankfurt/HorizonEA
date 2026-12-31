"use client";

import { ArrowLeftRight, ArrowRight } from "lucide-react";
import Link from "next/link";
import { StateBadge } from "@/components/badges";
import { Notice } from "@/components/connections/notice";
import { useHasRole } from "@/components/layout/access";
import { useViewMode } from "@/components/layout/view-mode";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { checksOf, dataFlowsOf, holdersOf, type FlowCheck } from "@/lib/data-flows";
import type { Application, DataObject, Interface, InterfaceDataObject } from "@/lib/db/schema";
import { VIEW_MODES, visibleInMode } from "@/lib/delta";
import { pluralize } from "@/lib/utils";

type Named = Pick<Application, "id" | "name" | "hostingModel" | "businessDomain" | "architectureState">;
type Carrier = Pick<Interface, "id" | "name" | "sourceApplicationId" | "targetApplicationId" | "viaApplicationId" | "dataFlow" | "protocol" | "integrationPattern" | "architectureState">;

const AppLink = ({ app }: { app: Named }) => (
  <Link href={`/applications/${app.id}`} className="font-medium text-foreground hover:text-primary hover:underline">
    {app.name}
  </Link>
);

/** Who has a data object, where it goes and what to look at, in the landscape chosen in the header. */
export function DataObjectFlows({ object, interfaces: all, links, applications }: { object: DataObject; interfaces: Carrier[]; links: InterfaceDataObject[]; applications: Named[] }) {
  const { mode } = useViewMode();
  const canEdit = useHasRole("editor");
  const interfaces = all.filter((i) => visibleInMode(i.architectureState, mode));
  const model = { applications, interfaces, dataObjects: [object], interfaceDataObjects: links };
  const apps = new Map(applications.map((a) => [a.id, a]));
  const carriers = new Map(interfaces.map((i) => [i.id, i]));
  const flows = dataFlowsOf(model)
    .map((flow) => ({ ...flow, carrier: carriers.get(flow.interfaceId)!, notes: links.find((link) => link.id === flow.id)?.notes }))
    .sort((a, b) => apps.get(a.from)!.name.localeCompare(apps.get(b.from)!.name) || apps.get(a.to)!.name.localeCompare(apps.get(b.to)!.name));
  const checks = checksOf(model, object.id);
  const external = checks.filter((check) => check.kind === "external");
  const unencrypted = checks.find((check) => check.kind === "unencrypted");
  const landscape = VIEW_MODES.find((m) => m.value === mode)!.label;

  const moves = flows.flatMap(({ from, to, bothWays }) => [{ from, to }, ...(bothWays ? [{ from: to, to: from }] : [])]);
  const names = (ids: string[]) => [...new Set(ids)].map((id) => apps.get(id)!.name).join(", ");
  const here = applications.filter((a) => visibleInMode(a.architectureState, mode));
  const holders = holdersOf({ ...model, applications: here }, object.id).map((holder) => {
    const app = apps.get(holder.applicationId)!;
    const gets = names(moves.filter((move) => move.to === app.id).map((move) => move.from));
    const sends = names(moves.filter((move) => move.from === app.id).map((move) => move.to));
    return { ...holder, app, outside: app.hostingModel === "SaaS", gets, sends };
  });
  const leading = apps.get(object.leadingApplicationId ?? "");
  // First who gets it outside, because that is what people have to answer for.
  const groups = [
    { title: "Outside your own applications (SaaS)", rows: holders.filter((h) => h.outside).sort((a, b) => Number(b.receives) - Number(a.receives)) },
    { title: "Your own applications", rows: holders.filter((h) => !h.outside) },
  ];

  const interfaceLinks = ({ interfaceIds }: FlowCheck) =>
    interfaceIds.map((id, i) => (
      <span key={id}>
        {i > 0 && ", "}
        <Link href={`/interfaces/${id}`} className="text-foreground underline underline-offset-4 hover:text-primary">
          {carriers.get(id)!.name}
        </Link>
        {carriers.get(id)!.protocol && ` (${carriers.get(id)!.protocol})`}
      </span>
    ));
  const what = [object.personalData && "contains personal data", (object.classification === "Confidential" || object.classification === "Restricted") && `is classified as ${object.classification}`].filter(Boolean).join(" and ");

  return (
    <>
      {checks.length > 0 && (
        <Notice title={`Check this, because ${object.name} ${what}`}>
          <div className="mt-1 flex flex-col gap-2 text-muted-foreground">
            {external.length > 0 && (
              <div>
                <p>It goes to services outside (SaaS). Is each one covered by a contract{object.personalData && " on data processing"}, and does it need all of the data?</p>
                <ul className="list-disc pl-4">
                  {external.map((check) => (
                    <li key={check.applicationId}>
                      <AppLink app={apps.get(check.applicationId!)!} /> through {interfaceLinks(check)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {unencrypted && (
              <p>
                It goes over a protocol without encryption: {interfaceLinks(unencrypted)}. Is the line protected in another way, e.g. because it stays inside your own network? If not, use the encrypted variant.
              </p>
            )}
          </div>
        </Notice>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Who has it{holders.length > 0 && ` (${holders.length})`}</CardTitle>
          <CardDescription>The leading application and everyone who gets or sends it. {landscape}.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {holders.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Nobody yet in this architecture state.
              {canEdit && (
                <>
                  {" "}
                  {leading ? "Add" : "Set the leading application with “Edit”, or add"} {object.name} on the pages of the{" "}
                  <Link href="/interfaces" className="text-primary underline underline-offset-4">
                    interfaces
                  </Link>{" "}
                  that carry it.
                </>
              )}
            </p>
          )}
          {leading && !here.includes(leading) && (
            <p className="text-sm text-muted-foreground">
              The leading application, <AppLink app={leading} />, exists only in the other architecture state.
            </p>
          )}
          {groups.map(
            ({ title, rows }) =>
              rows.length > 0 && (
                <div key={title}>
                  <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</h4>
                  <ul className="divide-y rounded-lg border">
                    {rows.map(({ app, leading, gets, sends }) => (
                      <li key={app.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                        <span className="min-w-0 flex-[1_1_14rem] text-sm">
                          <AppLink app={app} />
                          <span className="block text-xs text-muted-foreground">{[gets && `gets it from ${gets}`, sends && `sends it to ${sends}`].filter(Boolean).join(" · ") || app.businessDomain}</span>
                        </span>
                        {leading && (
                          <Badge tone="violet" title="Holds the copy that counts when others differ">
                            Leading
                          </Badge>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ),
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>All flows{flows.length > 0 && ` (${flows.length})`}</CardTitle>
          <CardDescription>In the direction of the data, with the interface that carries it.</CardDescription>
        </CardHeader>
        <CardContent>
          {flows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {all.length ? `None in this architecture state. ${pluralize(all.length, "flow")} in the other one: use the switch at the top.` : `No interface carries it yet.${canEdit ? " Open an interface and add it there." : ""}`}
            </p>
          ) : (
            <ul className="flex flex-col divide-y">
              {flows.map(({ id, from, to, bothWays, carrier, notes }) => {
                const Arrow = bothWays ? ArrowLeftRight : ArrowRight;
                return (
                  <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm first:pt-0 last:pb-0">
                    <span className="min-w-0 flex-[1_1_16rem]">
                      <AppLink app={apps.get(from)!} />
                      <Arrow aria-label={bothWays ? "and back" : "to"} className="mx-1.5 inline size-3.5 text-muted-foreground" />
                      <AppLink app={apps.get(to)!} />
                      <span className="block text-xs text-muted-foreground">
                        <Link href={`/interfaces/${carrier.id}`} className="text-foreground underline underline-offset-4 hover:text-primary">
                          {carrier.name}
                        </Link>
                        {[carrier.protocol ?? carrier.integrationPattern, carrier.viaApplicationId && `passed on by ${apps.get(carrier.viaApplicationId)!.name}`, notes].filter(Boolean).map((text) => ` · ${text}`)}
                      </span>
                    </span>
                    <StateBadge value={carrier.architectureState} />
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </>
  );
}
