"use client";

import { Pencil, Plus } from "lucide-react";
import { FlowFromWayButton } from "@/components/flows/flow-actions";
import { DeleteButton } from "@/components/forms/delete-button";
import { EntityFormDialog, type Option } from "@/components/forms/entity-form";
import { dataObjectFields } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import type { DataObject } from "@/lib/db/schema";
import { pluralize } from "@/lib/utils";

export function NewDataObjectButton({ applications }: { applications: Option[] }) {
  return (
    <EntityFormDialog
      trigger={
        <Button>
          <Plus /> New data object
        </Button>
      }
      title="New data object"
      description="Information the business works with, such as Customer or Invoice. Afterwards link it on the pages of the interfaces that carry it."
      fields={dataObjectFields(applications)}
      endpoint="/api/data-objects"
      initial={{ classification: "Internal" }}
      wide
    />
  );
}

/** `carriers` and `steps`: how many interfaces carry it, and how many steps of flows name it. */
export function DataObjectHeaderActions({ object, applications, carriers, steps }: { object: DataObject; applications: Option[]; carriers: number; steps: number }) {
  return (
    <>
      {carriers > 0 && <FlowFromWayButton object={object} />}
      <EntityFormDialog
        trigger={
          <Button variant="outline" size="sm">
            <Pencil /> Edit
          </Button>
        }
        title={`Edit ${object.name}`}
        fields={dataObjectFields(applications)}
        endpoint="/api/data-objects"
        recordId={object.id}
        initial={object}
        wide
      />
      <DeleteButton url={`/api/data-objects/${object.id}`} name={object.name} redirectTo="/data-objects" consequence={`Its links to interfaces are removed as well. The interfaces themselves stay.${steps ? ` ${pluralize(steps, "step")} of named flows ${steps === 1 ? "stays" : "stay"}, too, but no longer ${steps === 1 ? "names" : "name"} it.` : ""}`} />
    </>
  );
}
