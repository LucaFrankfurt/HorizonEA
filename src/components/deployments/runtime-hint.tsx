"use client";

import Link from "next/link";
import type { Option } from "@/components/forms/entity-form";
import { useHasRole } from "@/components/layout/access";
import { Button } from "@/components/ui/button";
import { AddDeployment } from "./deployment-actions";
import { EXTERNAL } from "./place-facts";

/** Takes the place of the card "How it runs" while nothing is known. */
export function RuntimeHint({ applicationId, saas, assets, applications }: { applicationId: string; saas: boolean; assets: Option[]; applications: Option[] }) {
  const canEdit = useHasRole("editor");
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-dashed px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-medium">{saas ? EXTERNAL : "Not recorded yet where it runs"}</p>
        <p className="max-w-prose text-sm text-muted-foreground">
          {saas
            ? "There is usually nothing to add. Link an IT asset only if a part of it runs on your side."
            : "With a connection to Coolify, servers, environments and addresses are found by themselves. Otherwise link the IT asset it runs on."}
        </p>
      </div>
      {canEdit && (
        <div className="flex shrink-0 flex-wrap gap-2">
          {!saas && (
            <Button asChild variant="outline" size="sm">
              <Link href="/settings/connections">Open connections</Link>
            </Button>
          )}
          <AddDeployment applicationId={applicationId} assets={assets} applications={applications} />
        </div>
      )}
    </div>
  );
}
