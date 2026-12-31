"use client";

import { ArrowDown, ArrowUp, ArrowUpDown, Download, Search } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";
import { TH } from "@/components/ui/table";
import { useUrlState } from "@/components/url-state";
import { todayISO } from "@/lib/dates";
import { cn } from "@/lib/utils";

export type SortDir = "asc" | "desc";

/** Sorts the rows; the choice is kept in the query parameter `sort`, with a "-" in front for descending. */
export function useSort<T>(rows: T[], initial: { key: string; dir: SortDir }, accessors: Record<string, (row: T) => string | number | null>) {
  const fallback = `${initial.dir === "desc" ? "-" : ""}${initial.key}`;
  const [stored, setStored] = useUrlState("sort", fallback);
  const key = stored.replace(/^-/, "");
  const sort = useMemo((): { key: string; dir: SortDir } => (key in accessors ? { key, dir: stored.startsWith("-") ? "desc" : "asc" } : initial), [stored]); // eslint-disable-line react-hooks/exhaustive-deps
  const sorted = useMemo(() => {
    const get = accessors[sort.key];
    if (!get) return rows;
    return [...rows].sort((a, b) => {
      const va = get(a);
      const vb = get(b);
      if (va === vb) return 0;
      if (va === null || va === "") return 1;
      if (vb === null || vb === "") return -1;
      const cmp = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
      return sort.dir === "asc" ? cmp : -cmp;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sort]);
  const toggle = (next: string) => setStored(sort.key === next && sort.dir === "asc" ? `-${next}` : next);
  return { sorted, sort, toggle };
}

export function SortableTH({
  label,
  sortKey,
  sort,
  onSort,
  className,
}: {
  label: string;
  sortKey: string;
  sort: { key: string; dir: SortDir };
  onSort: (key: string) => void;
  className?: string;
}) {
  const active = sort.key === sortKey;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <TH className={className} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
      <button onClick={() => onSort(sortKey)} className="inline-flex cursor-pointer items-center gap-1 uppercase hover:text-foreground">
        {label}
        <Icon className={cn("size-3", !active && "opacity-40")} />
      </button>
    </TH>
  );
}

/** Downloads what the table shows, in its order. */
export function CsvButton({ name, rows }: { name: string; rows: Record<string, unknown>[] }) {
  async function download() {
    const { toCsv } = await import("@/lib/csv"); // only now: its parser is large
    // The mark at the beginning tells spreadsheets the encoding.
    const url = URL.createObjectURL(new Blob([`\uFEFF${toCsv(Object.keys(rows[0]), rows)}`], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name}-${todayISO()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }
  return (
    <Button variant="outline" onClick={download} disabled={!rows.length} title="Download the rows shown here as a spreadsheet">
      <Download /> CSV
    </Button>
  );
}

export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="relative w-full sm:w-64">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder ?? "Search…"} className="pl-8" aria-label="Search" />
    </div>
  );
}

/** A choice that is not among the options, e.g. because it exists only in the other architecture state, stays visible: it still filters. */
export function FilterSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: readonly string[];
}) {
  return (
    <NativeSelect value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className="w-full sm:w-auto sm:min-w-36">
      <option value="">All {label.toLowerCase()}</option>
      {(!value || options.includes(value) ? options : [value, ...options]).map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </NativeSelect>
  );
}
