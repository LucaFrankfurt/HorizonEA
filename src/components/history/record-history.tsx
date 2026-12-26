import Link from "next/link";
import { Suspense } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { listHistory, parseHistoryQuery } from "@/lib/audit";
import { pagePrincipal } from "@/lib/auth/page";
import { hasRole } from "@/lib/auth/principal";
import { getDb } from "@/lib/db/client";
import { HistoryList } from "./history-list";

async function LatestChanges({ id }: { id: string }) {
  const viewer = await pagePrincipal();
  const { entries, total } = await listHistory(await getDb(), parseHistoryQuery([["record", id], ["limit", "10"]]));
  if (!entries.length) return <p className="text-sm text-muted-foreground">No changes recorded yet.</p>;
  return (
    <>
      <HistoryList entries={entries} canRestore={hasRole(viewer, "editor")} />
      {total > entries.length && (
        <Link href={`/settings/history?record=${id}`} className="mt-3 block w-fit text-sm text-primary underline-offset-4 hover:underline">
          Show all {total} changes
        </Link>
      )}
    </>
  );
}

/** The latest changes of a record and of what belongs to it. Loads after the rest of the page. */
export function RecordHistory({ id }: { id: string }) {
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>Change history</CardTitle>
        <CardDescription>Who changed this record, its links and everything else that belongs to it.</CardDescription>
      </CardHeader>
      <CardContent>
        <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
          <LatestChanges id={id} />
        </Suspense>
      </CardContent>
    </Card>
  );
}
