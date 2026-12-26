"use client";

import { Loader2, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { RestoreReport } from "@/lib/audit";
import { api } from "@/lib/client-api";
import { pluralize } from "@/lib/utils";

/** Restores a deleted record after a confirmation and says what could not be brought back. */
export function RestoreButton({ entryId, name, linked }: { entryId: number; name: string; linked: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<RestoreReport | null>(null);

  function onOpenChange(next: boolean) {
    setOpen(next);
    setError(null);
    // Only now: the refreshed history no longer contains this button, nor the report in its dialog.
    if (!next && report) router.refresh();
  }

  async function restore() {
    setBusy(true);
    setError(null);
    try {
      const result = await api<RestoreReport>("POST", `/api/audit/${entryId}/restore`);
      if (result.leftOut.length) return setReport(result);
      toast.success(`Restored ${name}`);
      setOpen(false);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Restoring failed");
    } finally {
      setBusy(false);
    }
  }

  const count = report ? Object.values(report.restored).reduce((sum, n) => sum + n, 0) : 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="w-fit" aria-label={`Restore ${name}`}>
          <Undo2 /> Restore
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{report ? `${name} is back, with exceptions` : `Restore ${name}?`}</DialogTitle>
          <DialogDescription>
            {report
              ? `Restored ${pluralize(count, "record")}${report.relinked ? ` and linked ${report.relinked} again` : ""}. This was left out:`
              : `It comes back as it was when it was deleted${linked ? `, together with ${pluralize(linked, "linked record")}` : ""}.`}
          </DialogDescription>
        </DialogHeader>
        {report && (
          <DialogBody>
            <ul className="flex list-disc flex-col gap-1.5 pl-4 text-sm">
              {report.leftOut.map((item) => (
                <li key={item.id}>
                  <span className="font-medium">{item.name ?? item.collection}</span>: {item.reason}
                </li>
              ))}
            </ul>
          </DialogBody>
        )}
        {error && (
          <DialogBody>
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          </DialogBody>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {report ? "Close" : "Cancel"}
          </Button>
          {!report && (
            <Button onClick={restore} disabled={busy}>
              {busy && <Loader2 className="animate-spin" />} Restore
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
