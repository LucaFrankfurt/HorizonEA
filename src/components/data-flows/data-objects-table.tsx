"use client";

import { UserRound } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import { ClassificationBadge } from "@/components/badges";
import { CsvButton, FilterSelect, SearchInput, SortableTH, useSort } from "@/components/data-table-tools";
import type { Option } from "@/components/forms/entity-form";
import { useHasRole } from "@/components/layout/access";
import { EmptyState } from "@/components/layout/page-header";
import { useViewMode } from "@/components/layout/view-mode";
import { Card } from "@/components/ui/card";
import { Table, TBody, TD, THead, TR } from "@/components/ui/table";
import { useUrlFlag, useUrlState } from "@/components/url-state";
import type { DataObject } from "@/lib/db/schema";
import { visibleInMode, type ViewMode } from "@/lib/delta";
import { CLASSIFICATION_DESCRIPTIONS, DATA_CLASSIFICATIONS, type ArchitectureState } from "@/lib/domain";
import { pluralize } from "@/lib/utils";
import { NewDataObjectButton } from "./data-object-actions";

export interface DataObjectRow extends DataObject {
  leadingName: string | null;
  leadingState: ArchitectureState | null;
  /** How many have or carry it, in each architecture state. */
  counts: Record<ViewMode, { applications: number; interfaces: number }>;
}

export function DataObjectsTable({ rows, applications, hasSuggestions }: { rows: DataObjectRow[]; applications: Option[]; hasSuggestions: boolean }) {
  const { mode } = useViewMode();
  const canEdit = useHasRole("editor");
  const [q, setQ] = useUrlState("q");
  const [classification, setClassification] = useUrlState("classification");
  const [personal, setPersonal] = useUrlFlag("personal");
  const filtered = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return rows
      .filter((r) => {
        const text = [r.name, r.description, r.owner, r.leadingName].join(" ").toLowerCase();
        return words.every((word) => text.includes(word)) && (!classification || r.classification === classification) && (!personal || r.personalData);
      })
      .map((r) => ({ ...r, ...r.counts[mode] }));
  }, [rows, q, classification, personal, mode]);
  const { sorted, sort, toggle } = useSort(filtered, { key: "name", dir: "asc" }, {
    name: (r) => r.name.toLowerCase(),
    // The most confidential first.
    classification: (r) => -DATA_CLASSIFICATIONS.indexOf(r.classification),
    personal: (r) => (r.personalData ? 0 : 1),
    leading: (r) => r.leadingName?.toLowerCase() ?? null,
    applications: (r) => -r.applications,
    interfaces: (r) => -r.interfaces,
  });

  if (!rows.length) {
    return (
      <EmptyState
        title="No data objects yet"
        description={`A data object is information the business works with, such as Customer or Invoice. Linked to interfaces, it shows who has it and where it leaves your own applications.${hasSuggestions && canEdit ? " The quickest start is to tick names in the list below." : ""}`}
        action={<NewDataObjectButton applications={applications} />}
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SearchInput value={q} onChange={setQ} placeholder="Search data objects…" />
        <FilterSelect label="Classifications" value={classification} onChange={setClassification} options={DATA_CLASSIFICATIONS} />
        <label className="flex shrink-0 items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={personal} onChange={(e) => setPersonal(e.target.checked)} className="size-4 accent-[var(--primary)]" />
          Personal data only
        </label>
        <div className="ml-auto flex gap-2">
          <CsvButton
            name="data-objects"
            rows={sorted.map((r) => ({
              id: r.id,
              name: r.name,
              classification: r.classification,
              personalData: r.personalData ? "yes" : "no",
              leadingApplication: r.leadingName,
              owner: r.owner,
              description: r.description,
              applications: r.applications,
              interfaces: r.interfaces,
            }))}
          />
          <NewDataObjectButton applications={applications} />
        </div>
      </div>
      {sorted.length === 0 ? (
        <EmptyState title="No data objects match" description="Adjust the filters." />
      ) : (
        <Card className="overflow-hidden">
          <Table>
            <THead>
              <TR className="hover:bg-transparent">
                <SortableTH label="Data object" sortKey="name" sort={sort} onSort={toggle} />
                <SortableTH label="Classification" sortKey="classification" sort={sort} onSort={toggle} />
                <SortableTH label="Personal data" sortKey="personal" sort={sort} onSort={toggle} />
                <SortableTH label="Leading application" sortKey="leading" sort={sort} onSort={toggle} />
                <SortableTH label="Applications" sortKey="applications" sort={sort} onSort={toggle} className="text-right" />
                <SortableTH label="Interfaces" sortKey="interfaces" sort={sort} onSort={toggle} className="text-right" />
              </TR>
            </THead>
            <TBody>
              {sorted.map((r) => (
                <TR key={r.id}>
                  <TD className="min-w-44 max-w-96">
                    <Link href={`/data-objects/${r.id}`} className="font-medium hover:text-primary hover:underline">
                      {r.name}
                    </Link>
                    {(r.description || r.owner) && <p className="truncate text-xs text-muted-foreground">{r.description ?? r.owner}</p>}
                  </TD>
                  <TD>
                    <ClassificationBadge value={r.classification} />
                  </TD>
                  <TD className="whitespace-nowrap">
                    {r.personalData ? (
                      <span className="inline-flex items-center gap-1.5 align-middle">
                        <UserRound className="size-3.5" aria-hidden /> Yes
                      </span>
                    ) : (
                      <span className="text-muted-foreground">No</span>
                    )}
                  </TD>
                  <TD className="whitespace-nowrap">
                    {r.leadingApplicationId ? (
                      <Link href={`/applications/${r.leadingApplicationId}`} className="hover:text-primary hover:underline">
                        {r.leadingName}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">Not set</span>
                    )}
                    {r.leadingState && !visibleInMode(r.leadingState, mode) && <p className="text-xs text-muted-foreground">Only in the {r.leadingState} state</p>}
                  </TD>
                  <TD className="tabular text-right">{r.applications}</TD>
                  <TD className="tabular text-right">
                    {r.interfaces ? (
                      <Link href={`/interfaces?data=${encodeURIComponent(r.name)}`} aria-label={`${pluralize(r.interfaces, "interface")} with ${r.name}`} className="hover:text-primary hover:underline">
                        {r.interfaces}
                      </Link>
                    ) : (
                      0
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
      <p className="max-w-4xl text-xs text-muted-foreground">{DATA_CLASSIFICATIONS.map((c) => `${c}: ${CLASSIFICATION_DESCRIPTIONS[c][0].toLowerCase()}${CLASSIFICATION_DESCRIPTIONS[c].slice(1)}.`).join(" ")}</p>
    </div>
  );
}
