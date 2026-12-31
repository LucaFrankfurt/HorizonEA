"use client";

import Link from "next/link";
import { useMemo } from "react";
import { ClassificationBadge, DataObjectBadge, PersonalDataBadge } from "@/components/badges";
import { FilterSelect, SearchInput } from "@/components/data-table-tools";
import { EmptyState } from "@/components/layout/page-header";
import { useViewMode } from "@/components/layout/view-mode";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { setUrlParams, useUrlFlag, useUrlState } from "@/components/url-state";
import { DATA_CLASSIFICATIONS } from "@/lib/domain";
import { ChangeLegend } from "./change-legend";
import { WayDiagram } from "./way-diagram";
import { diagramNames, waysIn, type WaysModel } from "./ways";

export function WaysList({ model }: { model: WaysModel }) {
  const { mode } = useViewMode();
  const [q, setQ] = useUrlState("q");
  const [classification, setClassification] = useUrlState("classification");
  const [application, setApplication] = useUrlState("application");
  const [personal, setPersonal] = useUrlFlag("personal");
  const [outside, setOutside] = useUrlFlag("outside");

  const names = useMemo(() => diagramNames(model, mode), [model, mode]);
  const all = useMemo(() => waysIn(model, mode), [model, mode]);
  const applications = useMemo(() => [...new Set(all.flatMap(({ way }) => [...way.applicationIds, ...way.edges.flatMap((edge) => edge.via)]))].map((id) => names.applications[id].name).sort((a, b) => a.localeCompare(b)), [all, names]);
  const found = useMemo(() => waysIn(model, mode, { q, classification, application, personal, outside }), [model, mode, q, classification, application, personal, outside]);
  const ways = found.filter(({ way }) => way.edges.length);
  const still = found.filter(({ way }) => !way.edges.length);

  if (!all.length) {
    return (
      <EmptyState
        title="No data objects yet"
        description="A data object is information the business works with, such as Customer or Invoice. Once it is added to the interfaces that carry it, its way through the applications is drawn here by itself."
        action={
          <Button asChild variant="outline" size="sm">
            <Link href="/data-objects">Open data objects</Link>
          </Button>
        }
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SearchInput value={q} onChange={setQ} placeholder="Search data, applications, interfaces…" />
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:[&>select]:max-w-48">
          <FilterSelect label="Applications" value={application} onChange={setApplication} options={applications} />
          <FilterSelect label="Classifications" value={classification} onChange={setClassification} options={DATA_CLASSIFICATIONS} />
        </div>
        {(
          [
            ["Personal data only", personal, setPersonal],
            ["Only what goes outside (SaaS)", outside, setOutside],
          ] as const
        ).map(([label, value, set]) => (
          <label key={label} className="flex shrink-0 items-center gap-2 text-sm text-muted-foreground">
            <input type="checkbox" checked={value} onChange={(e) => set(e.target.checked)} className="size-4 accent-[var(--primary)]" />
            {label}
          </label>
        ))}
      </div>
      <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
        <p>
          Showing <span className="tabular font-medium text-foreground">{found.length}</span> of {all.length} data objects
          {mode !== "delta" && <> in the {mode === "as-is" ? "current (As-Is)" : "target (To-Be)"} state</>}. Each one shows where the data comes from, what it goes through and who gets it at the end.
        </p>
        {mode === "delta" && <ChangeLegend />}
      </div>

      {found.length === 0 && (
        <EmptyState
          title="No data object matches"
          description="Nothing with this data, or on this way, in the chosen architecture state."
          action={
            <Button variant="outline" size="sm" onClick={() => setUrlParams({ q: null, classification: null, application: null, personal: null, outside: null })}>
              Clear the filters
            </Button>
          }
        />
      )}
      {ways.map(({ object, way }) => (
        <Card key={object.id} className="break-inside-avoid">
          <CardHeader className="flex-row flex-wrap items-center gap-2">
            <CardTitle className="mr-1 text-base [overflow-wrap:anywhere]">
              <Link href={`/data-objects/${object.id}`} className="hover:text-primary hover:underline">
                {object.name}
              </Link>
            </CardTitle>
            <ClassificationBadge value={object.classification} />
            {object.personalData && <PersonalDataBadge />}
          </CardHeader>
          <CardContent>
            <WayDiagram way={way} object={object} {...names} />
          </CardContent>
        </Card>
      ))}
      {still.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Without a way ({still.length})</CardTitle>
            <CardDescription>No interface carries them in this architecture state. If one does, open it and add the data object there.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-1.5">
            {still.map(({ object }) => (
              <DataObjectBadge key={object.id} object={object} />
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
