"use client";

import { ArrowLeftRight, ArrowRight, Plus, UserRound } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import { DataObjectBadge, DeltaBadge, OBSERVED_META, ObservedBadge, StateBadge } from "@/components/badges";
import { CsvButton, FilterSelect, SearchInput, SortableTH, useSort } from "@/components/data-table-tools";
import { EntityFormDialog, type Option } from "@/components/forms/entity-form";
import { interfaceFields } from "@/components/forms/fields";
import { useHasRole } from "@/components/layout/access";
import { EmptyState } from "@/components/layout/page-header";
import { useViewMode } from "@/components/layout/view-mode";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { useUrlFlag, useUrlState } from "@/components/url-state";
import { highestClass, type CarriedObject } from "@/lib/data-flows";
import type { Interface } from "@/lib/db/schema";
import { interfaceDelta, visibleInMode } from "@/lib/delta";
import { DATA_CLASSIFICATIONS, type ArchitectureState } from "@/lib/domain";
import type { InterfaceStatus } from "@/lib/observed";

export interface InterfaceTableRow extends Interface {
  sourceName: string;
  targetName: string;
  /** Architecture states of source and target. */
  endStates: ArchitectureState[];
  objects: CarriedObject[];
  status: InterfaceStatus;
  /** Within 24 hours, as of the last read. */
  calls: number | null;
}

const STATUSES = Object.keys(OBSERVED_META) as InterfaceStatus[];

const csvRow = (r: InterfaceTableRow) => ({
  id: r.id,
  name: r.name,
  sourceApplication: r.sourceName,
  targetApplication: r.targetName,
  dataObjects: r.objects.map((o) => o.name).join(", "),
  classification: highestClass(r.objects.map((o) => o.classification)) ?? "",
  personalData: r.objects.length ? (r.objects.some((o) => o.personalData) ? "yes" : "no") : "",
  dataFlow: r.dataFlow,
  protocol: r.protocol,
  integrationPattern: r.integrationPattern,
  architectureState: r.architectureState,
  observed: OBSERVED_META[r.status].label,
  callsPerDay: r.calls,
});

export function InterfacesTable({ rows, applications, dataObjects }: { rows: InterfaceTableRow[]; applications: Option[]; dataObjects: string[] }) {
  const { mode } = useViewMode();
  const canEdit = useHasRole("editor");
  const [q, setQ] = useUrlState("q");
  const [application, setApplication] = useUrlState("application");
  const [object, setObject] = useUrlState("data");
  const [classification, setClassification] = useUrlState("classification");
  const [status, setStatus] = useUrlState("status");
  const [personal, setPersonal] = useUrlFlag("personal");

  const connected = useMemo(() => [...new Set(rows.flatMap((r) => [r.sourceName, r.targetName]))].sort((a, b) => a.localeCompare(b)), [rows]);
  // Without one of its ends it does not exist yet, or no longer, whatever its own state says.
  const inMode = useMemo(() => rows.filter((r) => [r.architectureState, ...r.endStates].every((state) => visibleInMode(state, mode))), [rows, mode]);
  const filtered = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return inMode.filter((r) => {
      const text = [r.name, r.sourceName, r.targetName, r.dataFlow, r.protocol, r.description, ...r.objects.map((o) => o.name)].join(" ").toLowerCase();
      return (
        words.every((word) => text.includes(word)) &&
        (!application || r.sourceName === application || r.targetName === application) &&
        (!object || r.objects.some((o) => o.name === object)) &&
        (!classification || r.objects.some((o) => o.classification === classification)) &&
        (!personal || r.objects.some((o) => o.personalData)) &&
        (!status || OBSERVED_META[r.status].label === status)
      );
    });
  }, [inMode, q, application, object, classification, personal, status]);

  const { sorted, sort, toggle } = useSort(filtered, { key: "name", dir: "asc" }, {
    name: (r) => r.name.toLowerCase(),
    route: (r) => `${r.sourceName} ${r.targetName}`.toLowerCase(),
    // The most confidential first, then what nobody has classified.
    data: (r) => (r.objects.length ? -DATA_CLASSIFICATIONS.indexOf(highestClass(r.objects.map((o) => o.classification))!) : null),
    protocol: (r) => r.protocol?.toLowerCase() ?? null,
    observed: (r) => STATUSES.indexOf(r.status) - (r.calls ?? 0) / 1e9,
  });

  const newInterface = (
    <EntityFormDialog
      trigger={
        <Button>
          <Plus /> New interface
        </Button>
      }
      title="New interface"
      description="An interface is a connection between two applications. Which data it carries is added on its page afterwards."
      fields={interfaceFields(applications)}
      endpoint="/api/interfaces"
      initial={{ architectureState: mode === "to-be" ? "To-Be" : "Both" }}
      wide
    />
  );
  if (!rows.length) {
    return (
      <EmptyState
        title="No interfaces yet"
        description={applications.length < 2 ? "An interface connects two applications, so add at least two applications first." : "Add the first one: who calls or sends to whom, and by which protocol. A list from a spreadsheet can be loaded under Import / Export."}
        action={applications.length < 2 ? undefined : newInterface}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SearchInput value={q} onChange={setQ} placeholder="Search interfaces…" />
        <label className="flex shrink-0 items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={personal} onChange={(e) => setPersonal(e.target.checked)} className="size-4 accent-[var(--primary)]" />
          Personal data only
        </label>
        <div className="ml-auto flex gap-2">
          <CsvButton name="interfaces" rows={sorted.map(csvRow)} />
          {newInterface}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        <FilterSelect label="Applications" value={application} onChange={setApplication} options={connected} />
        <FilterSelect label="Data objects" value={object} onChange={setObject} options={dataObjects} />
        <FilterSelect label="Classifications" value={classification} onChange={setClassification} options={DATA_CLASSIFICATIONS} />
        <FilterSelect label="Observations" value={status} onChange={setStatus} options={STATUSES.map((s) => OBSERVED_META[s].label)} />
      </div>

      <p className="text-xs text-muted-foreground">
        Showing <span className="tabular font-medium text-foreground">{sorted.length}</span> of {rows.length} interfaces
        {mode !== "delta" && <> in the {mode === "as-is" ? "current (As-Is)" : "target (To-Be)"} state</>}
      </p>

      {sorted.length === 0 ? (
        <EmptyState title="No interfaces match" description="Adjust the filters or the architecture state switcher." />
      ) : (
        <Card className="overflow-hidden">
          <Table>
            <THead>
              <TR className="hover:bg-transparent">
                <SortableTH label="Interface" sortKey="name" sort={sort} onSort={toggle} />
                <SortableTH label="From → to" sortKey="route" sort={sort} onSort={toggle} />
                <SortableTH label="Data" sortKey="data" sort={sort} onSort={toggle} />
                <SortableTH label="Protocol" sortKey="protocol" sort={sort} onSort={toggle} />
                <SortableTH label="Observed" sortKey="observed" sort={sort} onSort={toggle} />
                <TH className="hidden xl:table-cell">{mode === "delta" ? "Delta" : "State"}</TH>
              </TR>
            </THead>
            <TBody>
              {sorted.map((r) => {
                const Arrow = r.direction === "Bidirectional" ? ArrowLeftRight : ArrowRight;
                return (
                  <TR key={r.id}>
                    <TD className="min-w-44 max-w-72">
                      <Link href={`/interfaces/${r.id}`} className="font-medium hover:text-primary hover:underline">
                        {r.name}
                      </Link>
                    </TD>
                    <TD className="min-w-52">
                      <Link href={`/applications/${r.sourceApplicationId}`} className="hover:text-primary hover:underline">
                        {r.sourceName}
                      </Link>
                      <Arrow aria-label={r.direction === "Bidirectional" ? "and back" : "to"} className="mx-1.5 inline size-3.5 text-muted-foreground" />
                      <Link href={`/applications/${r.targetApplicationId}`} className="hover:text-primary hover:underline">
                        {r.targetName}
                      </Link>
                    </TD>
                    <TD className="min-w-48 max-w-80">
                      {r.objects.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {r.objects.map((o) => (
                            <DataObjectBadge key={o.linkId} object={o} />
                          ))}
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">{r.dataFlow ?? "Not recorded"}</span>
                      )}
                    </TD>
                    <TD className="min-w-32">
                      {r.protocol ?? <span className="text-muted-foreground">—</span>}
                      <p className="text-xs text-muted-foreground">{r.integrationPattern}</p>
                    </TD>
                    <TD>{r.status === "not checked" ? <span className="whitespace-nowrap text-xs text-muted-foreground">Not checked</span> : <ObservedBadge status={r.status} calls={r.calls} />}</TD>
                    <TD className="hidden xl:table-cell">{mode === "delta" ? <DeltaBadge status={interfaceDelta(r)} /> : <StateBadge value={r.architectureState} />}</TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </Card>
      )}

      <div className="flex max-w-4xl flex-col gap-1.5 text-xs text-muted-foreground">
        <p>
          <span className="font-medium text-foreground">From → to</span> names who calls or sends first. Which way each data object goes is on the page of the interface.
        </p>
        <p>
          <span className="font-medium text-foreground">Data</span> shows the data objects and how confidential they are. <UserRound className="inline size-3" aria-hidden /> <span className="sr-only">The person</span> marks personal data. Grey text is
          a description that nobody has turned into data objects yet.
        </p>
        <p>
          <span className="font-medium text-foreground">Observed</span> compares with what the{" "}
          {canEdit ? (
            <Link href="/settings/connections" className="text-primary underline underline-offset-4">
              connections
            </Link>
          ) : (
            "connections"
          )}{" "}
          have found:
        </p>
        <ul className="-mt-1 list-disc pl-4">
          {STATUSES.map((s) => (
            <li key={s}>
              {OBSERVED_META[s].label}: {OBSERVED_META[s].description}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
