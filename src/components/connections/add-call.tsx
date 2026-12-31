"use client";

import { Loader2, Plus } from "lucide-react";
import { useState } from "react";
import { FormFields, type FieldDef } from "@/components/forms/entity-form";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { CallDecision } from "@/lib/connections/call-decisions";
import { interfaceDefaults, interfaceEnds, isOwnerSource, roleDefault, type Call } from "@/lib/connections/calls";
import { INTEGRATION_PATTERNS } from "@/lib/domain";
import { pluralize } from "@/lib/utils";

const INTERFACE_FIELDS: FieldDef[] = [
  { name: "name", label: "Interface name", required: true, full: true },
  { name: "integrationPattern", label: "Integration pattern", type: "select", options: INTEGRATION_PATTERNS.map((value) => ({ value, label: value })) },
  { name: "protocol", label: "Protocol / technology", placeholder: "e.g. REST/HTTPS" },
];
const LINK_FIELDS: FieldDef[] = [
  { name: "role", label: "Role", required: true, full: true, help: "What the application uses it for. With the word “database” or “storage” it does not count as a place where the application runs." },
];

function AddDialog({ trigger, title, description, submitLabel, children, onSubmit }: { trigger: React.ReactNode; title: string; description: string; submitLabel: string; children: React.ReactNode; onSubmit: () => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent>
        <form
          noValidate
          className="flex min-h-0 flex-col"
          onSubmit={async (event) => {
            event.preventDefault();
            setSaving(true);
            const saved = await onSubmit();
            setSaving(false);
            if (saved) setOpen(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <DialogBody>{children}</DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="animate-spin" />} {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Documents one call: as an interface, or as a link when an IT asset answers. */
export function AddCallDialog({ call, busy, onAdd }: { call: Call; busy: boolean; onAdd: (details: Partial<CallDecision>) => Promise<boolean> }) {
  const isAsset = call.to.collection === "asset";
  const defaults = isAsset ? { role: roleDefault(call) } : interfaceDefaults(call);
  const fields = isAsset ? LINK_FIELDS : INTERFACE_FIELDS;
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(defaults).map(([name, value]) => [name, value ?? ""])));
  const [errors, setErrors] = useState<Record<string, string>>({});

  const submit = async () => {
    const missing = Object.fromEntries(fields.filter(({ name, required }) => required && !values[name].trim()).map(({ name }) => [name, "Required"]));
    setErrors(missing);
    return Object.keys(missing).length ? false : onAdd(values);
  };
  const change = (name: string, value: string) =>
    setValues((all) => {
      const usual = (pattern: string) => interfaceEnds(call, pattern).name;
      // The pattern says which end is the source, so the suggested name follows it. A name somebody has typed stays.
      const follows = name === "integrationPattern" && all.name === usual(all.integrationPattern);
      return { ...all, [name]: value, ...(follows && { name: usual(value) }) };
    });
  const label = isAsset ? "Add link" : "Add interface";
  const owner = !isAsset && isOwnerSource(values.integrationPattern) ? ` ${call.to.name} owns the database and becomes the source, because the data comes from there.` : "";
  return (
    <AddDialog
      trigger={
        <Button variant="outline" size="sm" disabled={busy} aria-label={`${label} from ${call.from.name} to ${call.to.name}`}>
          <Plus /> {label}
        </Button>
      }
      title={isAsset ? `Link ${call.from.name} to ${call.to.name}` : `New interface between ${call.from.name} and ${call.to.name}`}
      description={isAsset ? "An IT asset has no interfaces. The link says that the application uses it." : `${call.from.name} is the caller.${owner} You can change everything else about the interface later.`}
      submitLabel={isAsset ? "Link" : "Add"}
      onSubmit={submit}
    >
      <FormFields fields={fields} values={values} errors={errors} onChange={change} />
    </AddDialog>
  );
}

/** Documents all of them with the names and patterns that are suggested. */
export function AddAllDialog({ calls, busy, onAdd }: { calls: Call[]; busy: boolean; onAdd: () => Promise<boolean> }) {
  const links = calls.filter(({ to }) => to.collection === "asset").length;
  const parts = [calls.length > links && pluralize(calls.length - links, "interface"), links && pluralize(links, "link")];
  return (
    <AddDialog
      trigger={
        <Button variant="outline" size="sm" disabled={busy}>
          <Plus /> Add all {calls.length}
        </Button>
      }
      title={`Add ${parts.filter(Boolean).join(" and ")}`}
      description="They get the names below. You can change or delete each of them later."
      submitLabel="Add all"
      onSubmit={onAdd}
    >
      <ul className="flex flex-col gap-1.5 text-sm">
        {calls.map((call) => (
          <li key={call.id} className="[overflow-wrap:anywhere]">
            {call.to.collection === "asset" ? `${call.from.name} uses ${call.to.name} (${roleDefault(call).toLowerCase()})` : `${interfaceDefaults(call).name} (${interfaceDefaults(call).integrationPattern})`}
          </li>
        ))}
      </ul>
    </AddDialog>
  );
}
