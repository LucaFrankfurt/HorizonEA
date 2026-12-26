"use client";

import { ArrowRight, CalendarSearch, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useHasRole } from "@/components/layout/access";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useRefresh } from "@/components/url-state";
import { api } from "@/lib/client-api";
import { formatDate } from "@/lib/dates";
import type { EolProposal } from "@/lib/eol-lookup";

const FIELDS = [
  ["releaseDate", "Release"],
  ["eolDate", "EOL"],
  ["extendedSupportEndDate", "Extended support"],
] as const;

/** Compares lifecycle dates with endoflife.date and stores what the user accepts, row by row. */
export function EolLookupButton({ ids, size }: { ids?: string[]; size?: "sm" }) {
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"lookup" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [proposals, setProposals] = useState<EolProposal[] | null>(null);
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const canEdit = useHasRole("editor");

  const by = (status: EolProposal["status"]) => proposals?.filter((p) => p.status === status) ?? [];
  const changed = by("changed");
  const problems = [...by("failed"), ...by("unlinked")];

  async function lookup() {
    setBusy("lookup");
    setError(null);
    setProposals(null);
    try {
      const result = await api<{ proposals: EolProposal[] }>("POST", "/api/technologies/eol-lookup", ids ? { ids } : {});
      setProposals(result.proposals);
      // A guessed product may be the wrong one, so it has to be ticked by hand.
      setAccepted(new Set(result.proposals.filter((p) => p.status === "changed" && !p.guessed).map((p) => p.id)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The lookup failed");
    } finally {
      setBusy(null);
    }
  }

  async function apply() {
    setBusy("apply");
    setError(null);
    try {
      const accept = changed
        .filter((p) => accepted.has(p.id))
        .map((p) => ({ id: p.id, revision: p.revision, product: p.product, cycle: p.cycle, ...p.proposed }));
      const { updated } = await api<{ updated: number }>("PATCH", "/api/technologies/eol-lookup", { accept });
      toast.success(`${updated} ${updated === 1 ? "technology" : "technologies"} updated`);
      setOpen(false);
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Saving failed");
    } finally {
      setBusy(null);
    }
  }

  const toggle = (id: string) =>
    setAccepted((set) => {
      const next = new Set(set);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  if (!canEdit) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) lookup();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size={size}>
          <CalendarSearch /> Check EOL dates
        </Button>
      </DialogTrigger>
      <DialogContent wide>
        <DialogHeader>
          <DialogTitle>Check EOL dates</DialogTitle>
          <DialogDescription>Compares lifecycle dates with endoflife.date. Nothing is saved until you accept it.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4 text-sm">
          {busy === "lookup" && (
            <p className="flex items-center gap-2 text-muted-foreground" role="status">
              <Loader2 className="size-4 animate-spin" /> Asking endoflife.date…
            </p>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          {proposals && !changed.length && <p>No new dates found.</p>}
          {changed.length > 0 && (
            <ul className="flex flex-col divide-y">
              {changed.map((p) => (
                <li key={p.id}>
                  <label className="flex cursor-pointer items-start gap-3 py-2.5">
                    <input type="checkbox" checked={accepted.has(p.id)} onChange={() => toggle(p.id)} className="mt-0.5 size-4 shrink-0 accent-[var(--primary)]" />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="font-medium">{p.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {p.guessed ? "Suggested match: " : ""}
                        {p.product} {p.cycle}
                        {p.message ? ` · ${p.message}` : ""}
                      </span>
                      {FIELDS.every(([field]) => p.current[field] === p.proposed[field]) && <span className="text-xs">The dates match. Accepting stores the link only.</span>}
                      {FIELDS.filter(([field]) => p.current[field] !== p.proposed[field]).map(([field, label]) => (
                        <span key={field} className="tabular flex flex-wrap items-center gap-1.5 text-xs">
                          {label}: <span className="text-muted-foreground line-through">{formatDate(p.current[field], "none")}</span>
                          <ArrowRight className="size-3" aria-label="becomes" />
                          <span className="font-medium">{formatDate(p.proposed[field])}</span>
                        </span>
                      ))}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {proposals && by("same").length > 0 && <p className="text-xs text-muted-foreground">{by("same").length} already up to date.</p>}
          {problems.length > 0 && (
            <details>
              <summary className="cursor-pointer text-muted-foreground">{problems.length} without an answer</summary>
              <ul className="mt-2 flex flex-col gap-1.5 text-xs">
                {problems.map((p) => (
                  <li key={p.id}>
                    <span className="font-medium">{p.name}</span>: {p.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Close
          </Button>
          <Button onClick={apply} disabled={!accepted.size || busy !== null}>
            {busy === "apply" && <Loader2 className="animate-spin" />} Accept {accepted.size || ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
