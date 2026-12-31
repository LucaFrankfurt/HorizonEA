"use client";

import { Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useHasRole } from "@/components/layout/access";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { useRefresh } from "@/components/url-state";
import { api } from "@/lib/client-api";
import { highestClass, type DataObjectSuggestion } from "@/lib/data-flows";
import { CLASSIFICATION_DESCRIPTIONS, DATA_CLASSIFICATIONS, type DataClassification } from "@/lib/domain";
import { pluralize } from "@/lib/utils";

interface Choice {
  name: string;
  classification: DataClassification;
  personalData: boolean;
}

/** Rows shown before "Show all". */
const PREVIEW = 8;

/** Two suggestions may get one name; then they become one object, as confidential as the stricter choice. */
function merge(chosen: { suggestion: DataObjectSuggestion; choice: Choice }[]) {
  const objects = new Map<string, Choice & { interfaces: { id: string }[] }>();
  for (const { suggestion, choice } of chosen) {
    const name = choice.name.trim();
    const known = objects.get(name.toLowerCase());
    objects.set(name.toLowerCase(), {
      name: known?.name ?? name,
      classification: highestClass([choice.classification, ...(known ? [known.classification] : [])])!,
      personalData: choice.personalData || !!known?.personalData,
      interfaces: [...(known?.interfaces ?? []), ...suggestion.interfaces.map(({ id }) => ({ id }))],
    });
  }
  return [...objects.values()];
}

/** Names from the free texts of the interfaces. Ticked ones become data objects with links to these interfaces, in one step. */
export function SuggestionsCard({ suggestions }: { suggestions: DataObjectSuggestion[] }) {
  const refresh = useRefresh();
  const canEdit = useHasRole("editor");
  /** By suggested name; only the ticked ones. */
  const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(new Map());
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!canEdit || !suggestions.length) return null;

  const shown = all ? suggestions : suggestions.slice(0, PREVIEW);
  const chosen = suggestions.flatMap((suggestion) => {
    const choice = choices.get(suggestion.name);
    return choice ? [{ suggestion, choice }] : [];
  });
  const nameless = chosen.some(({ choice }) => !choice.name.trim());
  const set = (key: string, choice: Choice | null) => {
    const next = new Map(choices);
    if (choice) next.set(key, choice);
    else next.delete(key);
    setChoices(next);
  };

  async function save() {
    setBusy(true);
    try {
      const { created, linked } = await api<{ created: number; linked: number }>("POST", "/api/data-objects/link", { dataObjects: merge(chosen) });
      toast.success(`${pluralize(created, "data object")} created, ${pluralize(linked, "link")} to interfaces added`);
      setChoices(new Map());
      refresh();
    } catch (error) {
      toast.error(`${error instanceof Error ? error.message : "Saving failed"}. Nothing was changed`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card id="suggestions" className="mt-6 scroll-mt-20 [overflow-wrap:anywhere]">
      <CardHeader>
        <CardTitle>Suggested from your interfaces ({suggestions.length})</CardTitle>
        <CardDescription className="max-w-3xl">
          These names stand in the texts of your interfaces. Tick what is worth keeping: it becomes a data object, linked to the interfaces that name it. The links say that the data goes from source to target. Where it is the
          other way round, change it on the page of the interface.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <ul className="divide-y rounded-lg border">
          {shown.map((suggestion) => {
            const { name, dataObjectId, interfaces } = suggestion;
            const choice = choices.get(name);
            const id = `suggestion-${name}`;
            const names = interfaces.map((i) => i.name).join(", ");
            return (
              <li key={name} className="flex flex-col gap-3 px-3 py-2.5">
                <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                  <input
                    type="checkbox"
                    checked={!!choice}
                    onChange={(e) => set(name, e.target.checked ? { name, classification: "Internal", personalData: false } : null)}
                    className="mt-0.5 size-4 shrink-0 accent-[var(--primary)]"
                  />
                  <span className="min-w-0">
                    <span className="font-medium">{name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {dataObjectId ? "Exists already; only the link is missing for " : `In ${pluralize(interfaces.length, "interface")}: `}
                      {names}
                    </span>
                  </span>
                </label>
                {choice && !dataObjectId && (
                  <div className="grid gap-x-4 gap-y-2 pl-6.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                    <div className="flex flex-col gap-1">
                      <Label htmlFor={`${id}-name`}>Name</Label>
                      <Input id={`${id}-name`} value={choice.name} maxLength={200} aria-invalid={!choice.name.trim() || undefined} onChange={(e) => set(name, { ...choice, name: e.target.value })} />
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor={`${id}-class`}>Classification</Label>
                      <NativeSelect id={`${id}-class`} value={choice.classification} onChange={(e) => set(name, { ...choice, classification: e.target.value as DataClassification })}>
                        {DATA_CLASSIFICATIONS.map((c) => (
                          <option key={c} value={c}>
                            {c} – {CLASSIFICATION_DESCRIPTIONS[c]}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                    <label className="flex h-9 cursor-pointer items-center gap-2 text-sm">
                      <input type="checkbox" checked={choice.personalData} onChange={(e) => set(name, { ...choice, personalData: e.target.checked })} className="size-4 accent-[var(--primary)]" />
                      Personal data
                    </label>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={save} disabled={busy || !chosen.length || nameless}>
            {busy && <Loader2 className="animate-spin" />}
            {chosen.length ? `Add ${pluralize(chosen.length, "data object")}` : "Tick at least one name"}
          </Button>
          {suggestions.length > PREVIEW && (
            <Button variant="outline" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? "Show fewer" : `Show all ${suggestions.length}`}
            </Button>
          )}
          {nameless && <p className="text-sm text-destructive">Every ticked data object needs a name.</p>}
        </div>
      </CardContent>
    </Card>
  );
}
