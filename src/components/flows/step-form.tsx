"use client";

import { directionField } from "@/components/data-flows/interface-actions";
import { EntityFormDialog, type FieldDef, type Option, type Values } from "@/components/forms/entity-form";
import type { FlowStep } from "@/lib/db/schema";
import { absenceOf, completeStep, type FlowLandscape, type StepValues } from "@/lib/flow-view";

/** What can be chosen. Made once for all forms of a page. */
export interface StepChoices {
  model: FlowLandscape;
  interfaces: Option[];
  applications: Option[];
}

function stepFields({ model, interfaces, applications }: StepChoices, values: Values): FieldDef[] {
  const over = (v: Values) => v.kind !== "application";
  const carrier = over(values) ? model.interfaces.find((i) => i.id === values.interfaceId) : undefined;
  const links = new Map(model.interfaceDataObjects.filter((link) => link.interfaceId === carrier?.id).map((link) => [link.dataObjectId, link]));
  const object = model.dataObjects.find((o) => o.id === values.dataObjectId);
  const link = links.get(values.dataObjectId);
  const nameOf = (id: string | undefined) => model.applications.find((a) => a.id === id)?.name ?? "";
  const planned = absenceOf({ interfaceId: carrier?.id ?? null, applicationId: over(values) ? null : values.applicationId }, model, "as-is");
  const replacing = planned && `${planned.name} is only planned. Does this step replace one of today? Then let it start “at the same time” as that one, with the same data object or the same name. The old one goes when the initiative is completed`;
  // What the interface carries comes first.
  const objects = [...model.dataObjects].sort((a, b) => Number(links.has(b.id)) - Number(links.has(a.id)) || a.name.localeCompare(b.name));
  return [
    {
      name: "kind",
      label: "Where does it happen?",
      type: "select",
      options: [
        { value: "interface", label: "Over an interface" },
        { value: "application", label: "Inside an application" },
      ],
      full: true,
    },
    {
      name: "interfaceId",
      label: "Interface",
      type: "select",
      options: interfaces,
      required: true,
      allowEmpty: true,
      emptyLabel: "Choose an interface…",
      full: true,
      help: replacing ?? `${interfaces.length ? "Is it missing here? Add it" : "There is none yet. Add one"} under Data flows → Interfaces first`,
      visible: over,
    },
    { name: "applicationId", label: "Application", type: "select", options: applications, required: true, allowEmpty: true, emptyLabel: "Choose an application…", full: true, help: replacing ?? undefined, visible: (v) => !over(v) },
    {
      name: "dataObjectId",
      label: "Data object",
      type: "select",
      options: objects.map((o) => ({ value: o.id, label: `${o.name} · ${o.classification}`, ...(links.size ? { group: links.has(o.id) ? "On this interface" : "Other data objects" } : {}) })),
      allowEmpty: true,
      emptyLabel: "Not recorded",
      full: true,
      help: carrier && object && !link ? `${object.name} is not recorded on this interface yet. Add it there as well, so that everybody sees who gets it` : "The information that travels, or that is worked on",
    },
    {
      ...directionField(
        { source: nameOf(carrier?.sourceApplicationId), target: nameOf(carrier?.targetApplicationId) },
        link && (link.direction === "Both ways" ? `Over this interface ${object!.name} goes both ways. Choose which way it goes in this step` : "Taken from the interface. Change it only if this step is different"),
      ),
      visible: (v) => over(v) && !!v.interfaceId,
    },
    { name: "name", label: "What happens?", required: true, full: true, placeholder: "e.g. Send the confirmation", help: "In a few words. A suggestion appears when you choose a data object" },
    { name: "notes", label: "Notes", full: true, placeholder: "e.g. only for new customers" },
  ];
}

/** Adds a step to a flow, or changes one. */
export function StepDialog({ trigger, choices, step, flowId, startAt, onSaved }: {
  trigger: React.ReactNode;
  choices: StepChoices;
  /** The one to change; a new one, at the end of the flow, without it. */
  step?: FlowStep;
  flowId: string;
  /** Where the step before ends: the first guess for a step inside an application. */
  startAt?: string;
  onSaved?: (record: { id: string }) => void;
}) {
  function derive(values: Values, before?: Values): Values {
    // A stored step does not say in words what kind it is.
    if (!before) return { ...values, kind: values.applicationId ? "application" : values.interfaceId || choices.interfaces.length ? "interface" : "application" };
    const next = values.kind === "application" && before.kind !== "application" && !values.applicationId ? { ...values, applicationId: startAt ?? "" } : values;
    return completeStep(next as StepValues, before as StepValues, choices.model);
  }
  return (
    <EntityFormDialog
      trigger={trigger}
      title={step ? "Change step" : "New step"}
      description={step ? undefined : "What happens next, over an interface that is documented already or inside one application."}
      fields={(values) => stepFields(choices, values)}
      derive={derive}
      endpoint="/api/flow-steps"
      recordId={step?.id}
      initial={step}
      extra={step ? undefined : { flowId }}
      submitLabel={step ? undefined : "Add step"}
      onSaved={onSaved}
    />
  );
}
