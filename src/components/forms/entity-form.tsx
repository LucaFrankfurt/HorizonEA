"use client";

import { Loader2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { useHasRole } from "@/components/layout/access";
import { Button } from "@/components/ui/button";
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
import { Input, Label, NativeSelect, Textarea } from "@/components/ui/input";
import { useRefresh } from "@/components/url-state";
import { api, RequestError } from "@/lib/client-api";
import { cn } from "@/lib/utils";

export type Option = { value: string; label: string; group?: string };

export interface FieldDef {
  name: string;
  label: string;
  type?: "text" | "textarea" | "select" | "date" | "number" | "password" | "checkbox";
  options?: Option[];
  required?: boolean;
  placeholder?: string;
  /** Spans the full row in the two-column grid. */
  full?: boolean;
  help?: string;
  /** Free-text suggestions (datalist). */
  suggestions?: string[];
  /** Allow an empty choice for selects. */
  allowEmpty?: boolean;
  /** What the empty choice means, e.g. "As the asset". */
  emptyLabel?: string;
  /** Only show this field when the predicate is true. */
  visible?: (values: Record<string, string>) => boolean;
}

export type Values = Record<string, string>;

function toValues(fields: FieldDef[], initialObj?: object): Values {
  const initial = initialObj as Record<string, unknown> | undefined;
  const values: Values = {};
  for (const f of fields) {
    const v = initial?.[f.name];
    values[f.name] = v === null || v === undefined ? (f.type === "select" && !f.allowEmpty && f.options?.[0] ? f.options[0].value : "") : String(v);
  }
  return values;
}

function groupOptions(options: Option[]) {
  const groups = new Map<string, Option[]>();
  for (const o of options) {
    const g = o.group ?? "";
    groups.set(g, [...(groups.get(g) ?? []), o]);
  }
  return groups;
}

export function FormFields({
  fields,
  values,
  errors,
  onChange,
}: {
  fields: FieldDef[];
  values: Values;
  errors: Record<string, string>;
  onChange: (name: string, value: string) => void;
}) {
  const uid = useId();
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2">
      {fields
        .filter((f) => !f.visible || f.visible(values))
        .map((f) => {
          const id = `${uid}-${f.name}`;
          const error = errors[f.name];
          const common = {
            id,
            name: f.name,
            value: values[f.name] ?? "",
            "aria-invalid": error ? true : undefined,
            required: f.required,
            placeholder: f.placeholder,
          };
          if (f.type === "checkbox") {
            return (
              <label key={f.name} className="flex cursor-pointer items-start gap-2.5 text-sm sm:col-span-2">
                <input
                  type="checkbox"
                  name={f.name}
                  checked={values[f.name] === "true"}
                  onChange={(e) => onChange(f.name, String(e.target.checked))}
                  className="mt-0.5 size-4 shrink-0 accent-[var(--primary)]"
                />
                <span>
                  {f.label}
                  {f.help && <span className="block text-xs text-muted-foreground">{f.help}</span>}
                </span>
              </label>
            );
          }
          return (
            <div key={f.name} className={cn("flex flex-col gap-1.5", (f.full || f.type === "textarea") && "sm:col-span-2")}>
              <Label htmlFor={id}>
                {f.label}
                {f.required && <span className="text-destructive"> *</span>}
              </Label>
              {f.type === "textarea" ? (
                <Textarea {...common} rows={3} onChange={(e) => onChange(f.name, e.target.value)} />
              ) : f.type === "select" ? (
                <NativeSelect {...common} onChange={(e) => onChange(f.name, e.target.value)}>
                  {f.allowEmpty && <option value="">{f.emptyLabel ?? "—"}</option>}
                  {[...groupOptions(f.options ?? [])].map(([group, opts]) =>
                    group ? (
                      <optgroup key={group} label={group}>
                        {opts.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </optgroup>
                    ) : (
                      opts.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))
                    ),
                  )}
                </NativeSelect>
              ) : (
                <>
                  <Input
                    {...common}
                    type={f.type === "date" || f.type === "number" || f.type === "password" ? f.type : "text"}
                    autoComplete={f.type === "password" ? "off" : undefined}
                    min={f.type === "number" ? 0 : undefined}
                    list={f.suggestions ? `${id}-list` : undefined}
                    onChange={(e) => onChange(f.name, e.target.value)}
                  />
                  {f.suggestions && (
                    <datalist id={`${id}-list`}>
                      {f.suggestions.map((s) => (
                        <option key={s} value={s} />
                      ))}
                    </datalist>
                  )}
                </>
              )}
              {error ? (
                <p className="text-xs text-destructive">{error}</p>
              ) : f.help ? (
                <p className="text-xs text-muted-foreground">{f.help}</p>
              ) : null}
            </div>
          );
        })}
    </div>
  );
}

const revisionOf = (record: object | undefined) => (record as { revision?: number } | undefined)?.revision ?? 0;

/**
 * Create / edit dialog driven by a field configuration. Posts to `endpoint`
 * (POST for create, PATCH when `recordId` is set) and refreshes the page.
 * Renders nothing, not even the trigger, for people who may only read.
 */
export function EntityFormDialog({
  trigger,
  title,
  description,
  fields: given,
  derive = (values) => values,
  endpoint,
  recordId,
  initial,
  extra,
  onSaved,
  wide,
  submitLabel,
}: {
  trigger: React.ReactNode;
  title: string;
  description?: string;
  /** As a function when choices or help texts depend on other fields. The names of the fields are always the same. */
  fields: FieldDef[] | ((values: Values) => FieldDef[]);
  /** Fills in what follows from a change. Without `before`, the values are those of a record that has just been loaded. */
  derive?: (values: Values, before?: Values) => Values;
  endpoint: string;
  recordId?: string;
  initial?: object;
  /** Fixed values merged into the payload (e.g. a parent id). */
  extra?: Record<string, unknown>;
  onSaved?: (record: { id: string }) => void;
  wide?: boolean;
  submitLabel?: string;
}) {
  const refresh = useRefresh();
  const canEdit = useHasRole("editor");
  const [open, setOpen] = useState(false);
  const load = (record?: object) => derive(toValues(typeof given === "function" ? given({}) : given, record));
  const [values, setValues] = useState<Values>(() => load(initial));
  const fields = typeof given === "function" ? given(values) : given;
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  /** The stored record the form started from; replaced when a conflict brings a newer one. */
  const [base, setBase] = useState<object | undefined>(initial);
  const [conflict, setConflict] = useState(false);
  /** What was saved here last. The page takes a moment to show it. */
  const [saved, setSaved] = useState<object | undefined>();

  function onOpenChange(next: boolean) {
    if (next) {
      const latest = revisionOf(saved) > revisionOf(initial) ? saved : initial;
      setValues(load(latest));
      setBase(latest);
      setErrors({});
      setConflict(false);
    }
    setOpen(next);
  }

  /** Someone else saved first: keep what was edited here, take over the rest, and point out fields both changed. */
  function rebase(current: Record<string, unknown>) {
    const before = load(base);
    const theirs = load(current);
    const edited = fields.filter((f) => values[f.name] !== before[f.name]);
    setValues({ ...theirs, ...Object.fromEntries(edited.map((f) => [f.name, values[f.name]])) });
    const label = (f: FieldDef) => f.options?.find((o) => o.value === theirs[f.name])?.label ?? theirs[f.name];
    setErrors(
      Object.fromEntries(
        edited
          .filter((f) => theirs[f.name] !== before[f.name] && theirs[f.name] !== values[f.name])
          .map((f) => [f.name, `Changed by someone else to: ${label(f) || "empty"}`]),
      ),
    );
    setBase(current);
    setConflict(true);
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // The browser reports a half-typed date as empty, which would delete the stored one.
    const incomplete = [...e.currentTarget.querySelectorAll<HTMLInputElement>("input[name]")].filter((input) => input.validity.badInput);
    if (incomplete.length) {
      setErrors(Object.fromEntries(incomplete.map((input) => [input.name, input.type === "date" ? "Incomplete date" : "Not a number"])));
      incomplete[0].focus();
      return;
    }
    setSaving(true);
    setErrors({});
    try {
      const payload: Record<string, unknown> = { ...extra };
      const stored = recordId ? load(base) : undefined;
      for (const f of fields) {
        // An update sends only what was changed here.
        if (stored && stored[f.name] === values[f.name] && (!f.visible || f.visible(values))) continue;
        if (f.visible && !f.visible(values)) {
          payload[f.name] = null;
          continue;
        }
        payload[f.name] = f.type === "checkbox" ? values[f.name] === "true" : values[f.name] === "" ? null : values[f.name];
      }
      const record = recordId
        ? await api<{ id: string }>("PATCH", `${endpoint}/${recordId}`, payload, { revision: revisionOf(base) || undefined })
        : await api<{ id: string }>("POST", endpoint, payload);
      toast.success(recordId ? "Changes saved" : `${title.replace(/^(New|Add) /, "")} created`);
      setOpen(false);
      if (recordId) setSaved(record);
      onSaved?.(record);
      refresh();
    } catch (error) {
      if (error instanceof RequestError && error.status === 412 && error.current) return rebase(error.current);
      if (error instanceof RequestError && error.issues) setErrors(error.issues);
      toast.error(error instanceof Error ? error.message : "Saving failed");
    } finally {
      setSaving(false);
    }
  }

  if (!canEdit) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent wide={wide}>
        <form onSubmit={submit} className="flex min-h-0 flex-col" noValidate>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          <DialogBody>
            {conflict && (
              <p role="alert" className="mb-4 rounded-md border border-ring bg-accent px-3 py-2 text-sm">
                Someone else changed this record while you were editing. Your changes are still here, the other fields now show the stored values. Check them, then
                save again.
              </p>
            )}
            <FormFields
              fields={fields}
              values={values}
              errors={errors}
              onChange={(name, value) => setValues((v) => derive({ ...v, [name]: value }, v))}
            />
            {errors._ && <p className="mt-3 text-sm text-destructive">{errors._}</p>}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="animate-spin" />}
              {submitLabel ?? (recordId ? "Save changes" : "Create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
