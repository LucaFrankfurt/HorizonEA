"use client";

import { Loader2, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DeleteButton } from "@/components/forms/delete-button";
import { EntityFormDialog, FormFields, type FieldDef, type Option } from "@/components/forms/entity-form";
import { classificationField, interfaceFields, personalDataField } from "@/components/forms/fields";
import { useHasRole } from "@/components/layout/access";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useRefresh } from "@/components/url-state";
import { api, RequestError } from "@/lib/client-api";
import type { Interface, InterfaceDataObject } from "@/lib/db/schema";
import type { DataDirection } from "@/lib/domain";
import { lostSteps } from "@/lib/flow-view";

/** `steps`: how many steps of flows go over it. */
export function InterfaceHeaderActions({ iface, applications, steps }: { iface: Interface; applications: Option[]; steps: number }) {
  return (
    <>
      <EntityFormDialog
        trigger={
          <Button variant="outline" size="sm">
            <Pencil /> Edit
          </Button>
        }
        title={`Edit ${iface.name}`}
        fields={interfaceFields(applications)}
        endpoint="/api/interfaces"
        recordId={iface.id}
        initial={iface}
        wide
      />
      <DeleteButton
        url={`/api/interfaces/${iface.id}`}
        name={`interface "${iface.name}"`}
        redirectTo="/interfaces"
        consequence={`Its links to data objects are removed as well.${lostSteps(steps, "over it")} The data objects and the two applications stay.`}
      />
    </>
  );
}

/** Names of the two ends, to say in words which way the data goes. */
export interface Ends {
  source: string;
  target: string;
}

const DIRECTION_HELP = "Think of the data, not of the call: who asks for something gets it from the other side";

export function directionField({ source, target }: Ends, help = DIRECTION_HELP): FieldDef {
  const directions: Record<DataDirection, string> = {
    "Source to target": `${target} gets it from ${source}`,
    "Target to source": `${source} gets it from ${target}`,
    "Both ways": "Both send it and get it",
  };
  return { name: "direction", label: "Which way does it go?", type: "select", options: Object.entries(directions).map(([value, label]) => ({ value, label })), full: true, help };
}

const linkFields = (ends: Ends): FieldDef[] => [directionField(ends), { name: "notes", label: "Notes", full: true, placeholder: "e.g. only customers with an open order" }];

const NEW = "new";

/** Links a data object, or creates one on the spot. */
export function AddDataObject({ interfaceId, ends, options }: { interfaceId: string; ends: Ends; options: Option[] }) {
  const refresh = useRefresh();
  const canEdit = useHasRole("editor");
  const empty = { dataObjectId: options[0]?.value ?? NEW, name: "", classification: "Internal", personalData: "", direction: "Source to target", notes: "" };
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>(empty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const isNew = values.dataObjectId === NEW;
  // Somebody else has added the chosen one meanwhile. The page behind the dialog shows the entry to change.
  if (open && !isNew && !options.some(({ value }) => value === values.dataObjectId)) setOpen(false);
  const visible = (v: Record<string, string>) => v.dataObjectId === NEW;
  const fields: FieldDef[] = [
    ...(options.length ? [{ name: "dataObjectId", label: "Data object", type: "select", options: [...options, { value: NEW, label: "New data object…" }], full: true } as FieldDef] : []),
    { name: "name", label: "Name of the new data object", required: true, full: true, placeholder: "e.g. Invoice", help: "Business information, not a table or a file", visible },
    { ...classificationField, visible },
    { ...personalDataField, visible },
    ...linkFields(ends),
  ];

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const { dataObjectId, name, classification, personalData, direction, notes } = values;
    if (isNew && !name.trim()) return setErrors({ name: "Required" });
    setBusy(true);
    setErrors({});
    try {
      if (isNew) {
        const { created, linked } = await api<{ created: number; linked: number }>("POST", "/api/data-objects/link", {
          dataObjects: [{ name, classification, personalData: personalData === "true", interfaces: [{ id: interfaceId, direction, notes }] }],
        });
        if (!linked) {
          // Somebody else may have added it a moment ago.
          refresh();
          return void toast.error(`${name.trim()} is on this interface already, so nothing was changed. Change its direction and notes with the pencil next to it`);
        }
        toast.success(created ? `${name.trim()} created and added` : `${name.trim()} exists already. It was added as it is`);
      } else {
        await api("POST", "/api/interface-data-objects", { interfaceId, dataObjectId, direction, notes });
        toast.success("Data object added");
      }
      setOpen(false);
      refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Saving failed");
      if (error instanceof RequestError && error.status === 409) refresh();
    } finally {
      setBusy(false);
    }
  }

  if (!canEdit) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setValues(empty);
        setErrors({});
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Plus /> Add data object
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="flex min-h-0 flex-col" noValidate>
          <DialogHeader>
            <DialogTitle>Add data object</DialogTitle>
            <DialogDescription>
              What goes between {ends.source} and {ends.target}, in the words of the business.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <FormFields fields={fields} values={values} errors={errors} onChange={(name, value) => setValues((v) => ({ ...v, [name]: value }))} />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />} {isNew ? "Create and add" : "Add"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EditDataObjectLink({ link, name, ends }: { link: InterfaceDataObject; name: string; ends: Ends }) {
  return (
    <>
      <EntityFormDialog
        trigger={
          <Button variant="ghost" size="icon-sm" title={`Change how ${name} flows`} aria-label={`Change how ${name} flows`}>
            <Pencil className="text-muted-foreground" />
          </Button>
        }
        title={`${name} between ${ends.source} and ${ends.target}`}
        fields={linkFields(ends)}
        endpoint="/api/interface-data-objects"
        recordId={link.id}
        initial={link}
      />
      <DeleteButton url={`/api/interface-data-objects/${link.id}`} name={`${name} from this interface`} consequence={`The data object ${name} itself stays.`} compact />
    </>
  );
}
