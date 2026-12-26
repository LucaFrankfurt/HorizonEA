"use client";

import { CircleCheck, FileJson, Loader2, TriangleAlert, Upload } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label, NativeSelect } from "@/components/ui/input";
import { useRefresh } from "@/components/url-state";
import type { ImportReport } from "@/lib/import-export";
import { MAX_IMPORT_BYTES, MAX_IMPORT_MB } from "@/lib/import-limit";
import { cn, formatNumber } from "@/lib/utils";
import type { CollectionInfo } from "./import-export-panel";

export const countRecords = (count: number) => `${formatNumber(count)} ${count === 1 ? "record" : "records"}`;
const formatSize = (bytes: number) => (bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const created = (report: ImportReport) => Object.values(report.summary).reduce((sum, s) => sum + s.created, 0);

export function ImportCard({ collections, allowReplace }: { collections: CollectionInfo[]; allowReplace: boolean }) {
  const refresh = useRefresh();
  const [file, setFile] = useState<File | null>(null);
  const [resource, setResource] = useState(collections[0]?.slug ?? "");
  const [mode, setMode] = useState<ImportReport["mode"]>("merge");
  const [busy, setBusy] = useState<"dry" | "apply" | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Dry run of a replace import that waits for a confirmation. */
  const [pending, setPending] = useState<ImportReport | null>(null);
  const isCsv = !!file && file.name.toLowerCase().endsWith(".csv");

  /** Runs `change` and forgets the result of the previous settings. */
  function update(change: () => void) {
    setReport(null);
    setError(null);
    change();
  }

  function choose(chosen: File | undefined) {
    if (!chosen) return;
    update(() => {
      const tooLarge = chosen.size > MAX_IMPORT_BYTES;
      setFile(tooLarge ? null : chosen);
      if (tooLarge) setError(`${chosen.name} has ${formatSize(chosen.size)}. An import can have at most ${MAX_IMPORT_MB} MB.`);
    });
  }

  /** Sends the file. Returns the report, or null when there is none. */
  async function send(dryRun: boolean, confirmDelete?: number): Promise<ImportReport | null> {
    if (!file) return null;
    setBusy(dryRun ? "dry" : "apply");
    setError(null);
    setReport(null);
    const form = new FormData();
    form.set("file", file);
    form.set("mode", mode);
    form.set("dryRun", String(dryRun));
    if (confirmDelete !== undefined) form.set("confirmDelete", String(confirmDelete));
    if (isCsv) form.set("resource", resource);
    try {
      const res = await fetch("/api/import", { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!data.summary) {
        setError(data.error ?? `Import failed (${res.status})`);
        return null;
      }
      return data;
    } catch {
      setError("The upload failed. If you have changed the file since you selected it, select it again.");
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function run(dryRun: boolean, confirmDelete?: number) {
    const result = await send(dryRun, confirmDelete);
    setReport(result);
    if (result?.errors.length) toast.error(`${formatNumber(result.errors.length)} row(s) have problems – nothing was imported`);
    else if (result?.applied) {
      toast.success("Import completed");
      refresh();
    } else if (result) toast.success("Validation passed – ready to import");
  }

  async function onImport() {
    if (mode === "merge") return run(false);
    const result = await send(true);
    if (!result || result.errors.length) setReport(result);
    else if (result.deletes) setPending(result);
    else await run(false);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Upload className="size-4" /> Import
        </CardTitle>
        <CardDescription>
          Upload a JSON snapshot or a CSV file for one collection. Rows are matched by <code>id</code>, then by natural key (e.g. name) – matches
          are updated, the rest created. Imports are all-or-nothing: if any row is invalid nothing is written.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <label
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            choose(e.dataTransfer.files[0]);
          }}
          className="relative flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed px-4 py-6 text-center transition-colors hover:bg-muted/40 has-[:focus-visible]:border-ring has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/60"
        >
          <Upload className="size-5 text-muted-foreground" />
          <span className="max-w-full text-sm font-medium break-words">{file ? file.name : "Drop a .json or .csv file here, or click to browse"}</span>
          <span className="text-xs text-muted-foreground">{file ? formatSize(file.size) : `Up to ${MAX_IMPORT_MB} MB`}</span>
          <input
            type="file"
            accept=".json,.csv,application/json,text/csv"
            className="sr-only"
            // Lets people select the same file again after they have corrected it.
            onClick={(e) => (e.currentTarget.value = "")}
            onChange={(e) => choose(e.target.files?.[0])}
          />
        </label>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className={cn("flex flex-col gap-1.5", !isCsv && "opacity-50")}>
            <Label htmlFor="import-resource">CSV collection</Label>
            <NativeSelect id="import-resource" value={resource} onChange={(e) => update(() => setResource(e.target.value))} disabled={!isCsv}>
              {collections.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.label}
                </option>
              ))}
            </NativeSelect>
          </div>
          {allowReplace ? (
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-xs font-medium">Mode</legend>
              <div className="flex gap-4 text-sm">
                {(["merge", "replace"] as const).map((value) => (
                  <label key={value} className="flex items-center gap-1.5">
                    <input type="radio" name="mode" checked={mode === value} onChange={() => update(() => setMode(value))} className="accent-[var(--primary)]" />
                    {value === "merge" ? "Merge / upsert" : "Replace all"}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : (
            <p className="text-xs text-muted-foreground sm:self-end">
              Records are merged. Replacing everything, e.g. to restore a snapshot, needs the role “admin” and <code>ALLOW_REPLACE_IMPORT=true</code>.
            </p>
          )}
        </div>
        {isCsv && (
          <p className="text-xs text-muted-foreground">
            Expected columns: <code className="break-words">{collections.find((c) => c.slug === resource)?.columns.join(", ")}</code>. References can
            be given as id or as readable name; enum values are matched case-insensitively.
          </p>
        )}
        {mode === "replace" && (
          <Callout tone="critical">
            Replace mode deletes all existing data before importing
            {isCsv ? " – with a single CSV only that collection will exist afterwards" : ""}. You see how many records that are before anything
            happens.
          </Callout>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={!file || !!busy} onClick={() => run(true)}>
            {busy === "dry" ? <Loader2 className="animate-spin" /> : <CircleCheck />} Validate (dry run)
          </Button>
          <Button disabled={!file || !!busy} onClick={onImport}>
            {busy === "apply" ? <Loader2 className="animate-spin" /> : <Upload />} Import
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm break-words text-destructive">
            {error}
          </p>
        )}
        {report && <Report report={report} collections={collections} />}
      </CardContent>

      <Dialog open={!!pending} onOpenChange={(open) => !open && setPending(null)}>
        {pending && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete {countRecords(pending.deletes)}?</DialogTitle>
              <DialogDescription>This cannot be undone.</DialogDescription>
            </DialogHeader>
            <DialogBody className="flex flex-col gap-3 text-sm">
              <p>
                All {countRecords(pending.deletes)} in this repository are deleted and replaced by the {countRecords(created(pending))} of{" "}
                <span className="font-medium break-words">{file?.name}</span>.
              </p>
              <Button asChild variant="outline" size="sm" className="w-fit">
                <a href="/api/export" download>
                  <FileJson /> Download the current data first
                </a>
              </Button>
              <Warnings warnings={pending.warnings} collections={collections} />
            </DialogBody>
            <DialogFooter>
              <Button variant="outline" onClick={() => setPending(null)}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  setPending(null);
                  void run(false, pending.deletes);
                }}
              >
                Delete and import
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </Card>
  );
}

const MAX_LISTED = 100;
const labelOf = (collections: CollectionInfo[], key: string) => collections.find((c) => c.key === key || c.slug === key)?.label ?? key;

function Report({ report, collections }: { report: ImportReport; collections: CollectionInfo[] }) {
  const { errors, warnings, summary, deletes } = report;
  return (
    <div className="flex flex-col gap-3 rounded-lg border p-3">
      <p className="text-sm font-medium">
        {errors.length
          ? `${formatNumber(errors.length)} row(s) have problems, nothing imported`
          : report.applied
            ? `Imported (${report.mode})`
            : "Dry run passed – no changes written"}
      </p>
      {deletes > 0 && (
        <p className="text-xs">
          {report.applied ? "Deleted" : "Would delete"} all {countRecords(deletes)} that {report.applied ? "were" : "are"} in the repository.
        </p>
      )}
      {Object.keys(summary).length > 0 && (
        <ul className="grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">
          {Object.entries(summary).map(([key, s]) => (
            <li key={key} className="flex justify-between gap-2 rounded bg-muted/50 px-2 py-1">
              <span>{labelOf(collections, key)}</span>
              <span className="tabular text-right text-muted-foreground">
                +{formatNumber(s.created)} new · {formatNumber(s.updated)} updated
                {s.unchanged > 0 && ` · ${formatNumber(s.unchanged)} unchanged`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {errors.length > 0 && (
        <MessageList
          label="Problems"
          messages={errors.map((e) => ({
            place: `${labelOf(collections, e.resource)} row ${e.row}`,
            text: Object.entries(e.issues)
              .map(([field, message]) => (field === "_" ? message : `${field} – ${message}`))
              .join("; "),
          }))}
        />
      )}
      <Warnings warnings={warnings} collections={collections} />
    </div>
  );
}

function Warnings({ warnings, collections }: { warnings: ImportReport["warnings"]; collections: CollectionInfo[] }) {
  if (!warnings.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <Callout tone="warning">Parts of the file are not imported:</Callout>
      <MessageList
        label="Warnings"
        messages={warnings.map((w) => ({ place: `${labelOf(collections, w.resource)}${w.row ? ` row ${w.row}` : ""}`, text: w.message }))}
      />
    </div>
  );
}

/** Focusable, so that the keyboard can scroll it. */
function MessageList({ label, messages }: { label: string; messages: { place: string; text: string }[] }) {
  return (
    <ul tabIndex={0} aria-label={label} className="max-h-64 overflow-y-auto rounded-md text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
      {messages.slice(0, MAX_LISTED).map(({ place, text }, i) => (
        <li key={i} className="border-b py-1 break-words last:border-0">
          <span className="font-medium">{place}:</span> {text}
        </li>
      ))}
      {messages.length > MAX_LISTED && <li className="py-1 text-muted-foreground">… and {formatNumber(messages.length - MAX_LISTED)} more</li>}
    </ul>
  );
}

function Callout({ tone, children }: { tone: "critical" | "warning"; children: React.ReactNode }) {
  const color = `var(--status-${tone})`;
  return (
    <p
      className="flex items-start gap-2 rounded-md border px-3 py-2 text-xs"
      style={{ borderColor: `color-mix(in oklab, ${color} 40%, transparent)`, background: `color-mix(in oklab, ${color} 8%, transparent)` }}
    >
      <TriangleAlert className="size-4 shrink-0" style={{ color }} aria-hidden />
      <span>{children}</span>
    </p>
  );
}
