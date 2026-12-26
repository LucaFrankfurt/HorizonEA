"use client";

import { Pencil, Plus } from "lucide-react";
import { EntityFormDialog } from "@/components/forms/entity-form";
import { costFields } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import type { ApplicationCost } from "@/lib/db/schema";

export function AddCost({ applicationId }: { applicationId: string }) {
  return (
    <EntityFormDialog
      trigger={
        <Button variant="ghost" size="sm" aria-label="Add run cost">
          <Plus /> Add
        </Button>
      }
      title="Add run cost"
      description="Record what the application costs per year. When an amount changes, end the line and add a new one, so the history stays."
      fields={costFields()}
      endpoint="/api/application-costs"
      extra={{ applicationId }}
      submitLabel="Add run cost"
      wide
    />
  );
}

export function EditCost({ cost }: { cost: ApplicationCost }) {
  const label = `Edit ${cost.category} cost`;
  return (
    <EntityFormDialog
      trigger={
        <Button variant="ghost" size="icon-sm" title={label} aria-label={label}>
          <Pencil className="text-muted-foreground" />
        </Button>
      }
      title={label}
      fields={costFields()}
      endpoint="/api/application-costs"
      recordId={cost.id}
      initial={cost}
      wide
    />
  );
}
