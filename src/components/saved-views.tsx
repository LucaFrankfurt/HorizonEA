"use client";

import { Bookmark, Link2, Loader2, Trash2 } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { DropdownMenu as Menu } from "radix-ui";
import { toast } from "sonner";
import { useHasRole } from "@/components/layout/access";
import { useViewMode } from "@/components/layout/view-mode";
import { VIEW_PAGES } from "@/components/layout/view-pages";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { useSearchString } from "@/components/url-state";
import { api } from "@/lib/client-api";
import type { SavedView } from "@/lib/db/schema";

const ITEM = "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-muted";

/** Named filter settings of the current page, shared by everyone, and a link to the current one. */
export function SavedViews() {
  const path = usePathname();
  const router = useRouter();
  const { mode } = useViewMode();
  const canEdit = useHasRole("editor");
  const search = useSearchString();
  const [views, setViews] = useState<SavedView[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const page = VIEW_PAGES[path];
  if (!page) return null;

  /** What is on the screen, including the architecture state. */
  function currentQuery() {
    const params = new URLSearchParams(search);
    if (page.mode) params.set("mode", mode);
    return params.toString();
  }
  const load = () =>
    api<SavedView[]>("GET", `/api/views?path=${encodeURIComponent(path)}`)
      .then(setViews)
      .catch((error: Error) => toast.error(error.message));

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api("POST", "/api/views", { name, path, query: currentQuery() });
      toast.success(`View "${name.trim()}" saved`);
      setSaving(false);
      setName("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Saving failed");
    } finally {
      setBusy(false);
    }
  }
  async function remove(view: SavedView) {
    try {
      await api("DELETE", `/api/views/${view.id}`);
      toast.success(`View "${view.name}" deleted`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Deleting failed");
    }
  }
  async function copyLink() {
    const link = `${window.location.origin}${path}?${currentQuery()}`;
    try {
      await navigator.clipboard.writeText(link);
      toast.success("Link copied");
    } catch {
      toast.message("Copy this link", { description: link, duration: 15_000 });
    }
  }

  return (
    <>
      <Menu.Root onOpenChange={(open) => open && load()}>
        <Menu.Trigger asChild>
          <Button variant="outline" size="sm" aria-label="Views">
            <Bookmark /> <span className="hidden md:inline">Views</span>
          </Button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content align="end" sideOffset={4} className="z-50 max-h-96 w-72 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg">
            {canEdit && (
              <Menu.Item className={ITEM} onSelect={() => setSaving(true)}>
                <Bookmark className="size-4 text-muted-foreground" /> Save this view…
              </Menu.Item>
            )}
            <Menu.Item className={ITEM} onSelect={copyLink}>
              <Link2 className="size-4 text-muted-foreground" /> Copy link to this view
            </Menu.Item>
            <Menu.Separator className="my-1 h-px bg-border" />
            {views === null && <p className="px-2 py-1.5 text-sm text-muted-foreground">Loading…</p>}
            {views?.length === 0 && <p className="px-2 py-1.5 text-sm text-muted-foreground">No saved views on this page yet.</p>}
            {views?.map((view) => (
              <div key={view.id} className="flex items-center">
                <Menu.Item className={`${ITEM} min-w-0 flex-1`} onSelect={() => router.push(`${view.path}?${view.query}`)}>
                  <span className="truncate">{view.name}</span>
                </Menu.Item>
                {canEdit && (
                  <Menu.Item className={ITEM} aria-label={`Delete view ${view.name}`} title={`Delete view ${view.name}`} onSelect={() => remove(view)}>
                    <Trash2 className="size-4 text-muted-foreground" />
                  </Menu.Item>
                )}
              </div>
            ))}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>

      <Dialog open={saving} onOpenChange={setSaving}>
        <DialogContent>
          <form onSubmit={save}>
            <DialogHeader>
              <DialogTitle>Save view</DialogTitle>
              <DialogDescription>Keeps filters, sorting and architecture state of this page. Everyone sees it; a view of the same name is replaced.</DialogDescription>
            </DialogHeader>
            <DialogBody className="flex flex-col gap-1.5">
              <Label htmlFor="view-name">Name</Label>
              <Input id="view-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder="e.g. Tier 1 in phase-out" />
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setSaving(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !name.trim()}>
                {busy && <Loader2 className="animate-spin" />} Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
