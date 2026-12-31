"use client";

import { Database, Download, FileJson, FileSpreadsheet, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { useRefresh } from "@/components/url-state";
import { api } from "@/lib/client-api";
import { countRecords, ImportCard } from "./import-card";

export interface CollectionInfo {
  key: string;
  slug: string;
  label: string;
  count: number;
  columns: string[];
}

export function ImportExportPanel({
  collections,
  allowImport,
  allowReplace,
  allowReset,
}: {
  collections: CollectionInfo[];
  allowImport: boolean;
  allowReplace: boolean;
  allowReset: boolean;
}) {
  const total = collections.reduce((sum, c) => sum + c.count, 0);

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Download className="size-4" /> Export
          </CardTitle>
          <CardDescription>
            A JSON snapshot contains every collection and can be re-imported as a backup. CSV files contain one collection each, with readable
            reference columns (e.g. <code>sourceApplication</code>) for reporting tools and spreadsheets. Links are collections of their own: the file with the interfaces does not
            say which data objects they carry.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Button asChild className="w-fit">
            <a href="/api/export" download>
              <FileJson /> Download full snapshot (JSON)
            </a>
          </Button>
          <Table>
            <THead>
              <TR className="hover:bg-transparent">
                <TH>Collection</TH>
                <TH className="text-right">Records</TH>
                <TH className="text-right">Download</TH>
              </TR>
            </THead>
            <TBody>
              {collections.map((c) => (
                <TR key={c.slug}>
                  <TD className="font-medium">{c.label}</TD>
                  <TD className="tabular text-right text-muted-foreground">{c.count}</TD>
                  <TD className="text-right">
                    <span className="inline-flex gap-1">
                      <Button asChild size="sm" variant="outline">
                        <a href={`/api/export/${c.slug}?format=csv`} download>
                          <FileSpreadsheet /> CSV
                        </a>
                      </Button>
                      <Button asChild size="sm" variant="ghost">
                        <a href={`/api/export/${c.slug}?format=json`} download>
                          JSON
                        </a>
                      </Button>
                    </span>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </CardContent>
      </Card>

      <div className="flex flex-col gap-4">
        {allowImport && <ImportCard collections={collections} allowReplace={allowReplace} />}

        {allowReset && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Database className="size-4" /> Demo data
              </CardTitle>
              <CardDescription>Restore the sample landscape, or start from an empty repository.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              <ConfirmAction
                trigger={
                  <Button variant="outline">
                    <RotateCcw /> Reset to demo data
                  </Button>
                }
                title="Reset to demo data?"
                description={`All current data (${countRecords(total)}) is replaced by the demo landscape. Export a snapshot first if you want to keep it.`}
                url="/api/demo-data"
                success="Demo data loaded"
              />
              <ConfirmAction
                trigger={
                  <Button variant="outline">
                    <Trash2 /> Clear all data
                  </Button>
                }
                title="Delete all data?"
                description={`Every application, technology, asset, relationship and initiative is permanently deleted (${countRecords(total)}).`}
                url="/api/demo-data?empty=1"
                success="Repository cleared"
              />
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

function ConfirmAction({ trigger, title, description, url, success }: { trigger: React.ReactNode; title: string; description: string; url: string; success: string }) {
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>This cannot be undone.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <p className="text-sm text-muted-foreground">{description}</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api("POST", url);
                toast.success(success);
                setOpen(false);
                refresh();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : "Failed");
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy && <Loader2 className="animate-spin" />} Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
