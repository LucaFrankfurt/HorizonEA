"use client";

import { Loader2, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { useHasRole } from "@/components/layout/access";
import { Button } from "@/components/ui/button";
import { useRefresh } from "@/components/url-state";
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
import { api } from "@/lib/client-api";

/** Architecture records stay in the change history; accounts, tokens and webhooks do not. */
const isRecord = (url: string) => /^\/api\/(applications|technologies|assets|interfaces|initiatives|capabilities|data-objects|(application|initiative|interface)-[a-z-]+)\//.test(url);

/** Confirmed DELETE against `url`; redirects to `redirectTo` or refreshes the current page. Hidden from people who may only read. */
export function DeleteButton({
  url,
  name,
  redirectTo,
  consequence,
  compact,
}: {
  url: string;
  name: string;
  redirectTo?: string;
  consequence?: string;
  compact?: boolean;
}) {
  const router = useRouter();
  const refresh = useRefresh();
  const canEdit = useHasRole("editor");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    try {
      await api("DELETE", url);
      toast.success(`Deleted ${name}`);
      setOpen(false);
      if (redirectTo) router.push(redirectTo);
      refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Delete failed");
    } finally {
      setBusy(false);
    }
  }

  if (!canEdit) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {compact ? (
          <Button variant="ghost" size="icon-sm" title={`Remove ${name}`} aria-label={`Remove ${name}`}>
            <Trash2 className="text-muted-foreground" />
          </Button>
        ) : (
          <Button variant="outline" size="sm">
            <Trash2 /> Delete
          </Button>
        )}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {name}?</DialogTitle>
          <DialogDescription>{isRecord(url) ? "You can restore it later under Settings → Change history." : "This cannot be undone."}</DialogDescription>
        </DialogHeader>
        {consequence && (
          <DialogBody>
            <p className="text-sm text-muted-foreground">{consequence}</p>
          </DialogBody>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={confirm} disabled={busy}>
            {busy && <Loader2 className="animate-spin" />} Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
