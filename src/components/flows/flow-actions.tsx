"use client";

import { ListOrdered, Pencil, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { DeleteButton } from "@/components/forms/delete-button";
import { EntityFormDialog } from "@/components/forms/entity-form";
import { flowFields } from "@/components/forms/fields";
import { useViewMode } from "@/components/layout/view-mode";
import { Button } from "@/components/ui/button";
import type { DataObject, Flow } from "@/lib/db/schema";
import { pluralize } from "@/lib/utils";

export function NewFlowButton() {
  const router = useRouter();
  return (
    <EntityFormDialog
      trigger={
        <Button>
          <Plus /> New flow
        </Button>
      }
      title="New flow"
      description="Something that runs from beginning to end over several interfaces. Its steps are added on the next page."
      fields={flowFields}
      endpoint="/api/flows"
      submitLabel="Create and add steps"
      onSaved={({ id }) => router.push(`/flows/${id}`)}
      wide
    />
  );
}

export function FlowHeaderActions({ flow, steps }: { flow: Flow; steps: number }) {
  return (
    <>
      <EntityFormDialog
        trigger={
          <Button variant="outline" size="sm">
            <Pencil /> Edit
          </Button>
        }
        title={`Edit ${flow.name}`}
        fields={flowFields}
        endpoint="/api/flows"
        recordId={flow.id}
        initial={flow}
        wide
      />
      <DeleteButton
        url={`/api/flows/${flow.id}`}
        name={flow.name}
        redirectTo="/flows"
        consequence={`${steps ? `Its ${pluralize(steps, "step")} ${steps === 1 ? "is" : "are"} deleted as well. ` : ""}The interfaces, applications and data objects stay.`}
      />
    </>
  );
}

/** Starts a named flow with the interfaces that carry a data object, those of the architecture state on the screen. */
export function FlowFromWayButton({ object }: { object: Pick<DataObject, "id" | "name"> }) {
  const router = useRouter();
  const { mode } = useViewMode();
  return (
    <EntityFormDialog
      trigger={
        <Button variant="outline" size="sm">
          <ListOrdered /> Make a flow from this
        </Button>
      }
      title="New flow"
      description={`Creates a flow with one step for every interface that carries ${object.name}, as a start. Put the steps in order on the next page and delete those that do not belong to it.`}
      fields={flowFields}
      endpoint={`/api/data-objects/${object.id}/flow`}
      extra={mode === "delta" ? undefined : { state: mode === "as-is" ? "As-Is" : "To-Be" }}
      submitLabel="Create with these steps"
      onSaved={({ id }) => router.push(`/flows/${id}`)}
      wide
    />
  );
}
