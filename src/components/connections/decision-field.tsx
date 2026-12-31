"use client";

import { Undo2 } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { isChange, newDraft, type Draft, type DraftIssues } from "@/lib/connections/drafts";
import type { ItemView } from "@/lib/connections/store";
import { collectionOf } from "@/lib/connections/types";
import { cn } from "@/lib/utils";

const CHOICES: { value: Draft["choice"]; label: string }[] = [
  { value: "link", label: "Link" },
  { value: "create", label: "Create new" },
  { value: "ignore", label: "Ignore" },
];
/** Ids of the lists of names, which all items share. */
export const LISTS = { application: "connection-applications", asset: "connection-assets", host: "connection-hosts", domain: "connection-domains" };

function TextField({ label, placeholder, value, list, error, onChange }: { label: string; placeholder?: string; value: string; list?: string; error?: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div>
      <Label htmlFor={id} className="mb-1 block">
        {label}
      </Label>
      <Input
        id={id}
        aria-invalid={!!error}
        aria-describedby={error && `${id}-error`}
        placeholder={placeholder}
        value={value}
        list={list}
        // The browser suggests only what matches the text, so typing should replace it.
        onFocus={(e) => list && e.currentTarget.select()}
        onChange={(e) => onChange(e.target.value)}
        className="h-8"
      />
      {error && (
        <p id={`${id}-error`} className="mt-1 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** What was decided about an item, or the fields to decide it. */
export function DecisionField({
  item,
  draft,
  issues = {},
  lastDomain,
  onChange,
}: {
  item: ItemView;
  draft: Draft | undefined;
  issues?: DraftIssues;
  /** Things that are added together often belong to the same business domain. */
  lastDomain: string;
  onChange: (draft: Draft | undefined) => void;
}) {
  const name = useId();
  const [opened, setOpened] = useState(false);
  const collection = collectionOf(item.kind);

  if (!draft && item.decision !== "new") {
    return (
      <div className="flex items-start justify-between gap-2 text-sm">
        <p className="min-w-0 py-1.5 [overflow-wrap:anywhere]">
          {item.record ? (
            <>
              <span className="text-muted-foreground">Linked to </span>
              <Link href={`/${item.record.collection}s/${item.record.id}`} className="font-medium text-primary underline-offset-4 hover:underline">
                {item.record.name}
              </Link>
            </>
          ) : (
            <span className="text-muted-foreground">Ignored</span>
          )}
        </p>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Change the decision about ${item.name}`}
          onClick={() => {
            setOpened(true);
            onChange(newDraft(item, item.decision === "ignored" ? "ignore" : "link", lastDomain));
          }}
        >
          Change
        </Button>
      </div>
    );
  }

  const changed = isChange(item, draft);
  const suggested = draft?.choice === "link" && draft.record === item.suggestion?.name;
  const set = (more: Partial<Draft>) => onChange({ ...(draft ?? newDraft(item, "link", lastDomain)), ...more });
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="sr-only">Decision about {item.name}</legend>
      <div className="flex divide-x rounded-md border bg-card shadow-xs">
        {CHOICES.map(({ value, label }) => (
          <label
            key={value}
            className={cn(
              "relative flex-1 cursor-pointer whitespace-nowrap px-2 py-1.5 text-center text-xs font-medium transition-colors first:rounded-l-md last:rounded-r-md has-[:focus-visible]:z-10 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/60 has-[:focus-visible]:ring-offset-1 has-[:focus-visible]:ring-offset-background",
              draft?.choice === value ? "bg-primary text-primary-foreground" : "hover:bg-accent",
            )}
          >
            {/* "Change" disappears when it is pressed, so the focus moves on to here. */}
            <input type="radio" name={name} checked={draft?.choice === value} autoFocus={opened && draft?.choice === value} onChange={() => set({ choice: value })} className="sr-only" />
            {label}
          </label>
        ))}
      </div>
      {item.decision !== "new" && (
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {item.record ? (
            <>
              Linked to <span className="font-medium text-foreground">{item.record.name}</span> so far
            </>
          ) : (
            "Ignored so far"
          )}
        </p>
      )}
      {!draft && item.suggestion && (
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          Suggested: <span className="font-medium text-foreground">{item.suggestion.name}</span>
          {item.kind === "host" && item.suggestion.collection === "asset" && " (IT asset)"}
        </p>
      )}
      {draft?.choice === "link" && (
        <TextField label={item.kind === "host" ? "Application or IT asset" : collection === "asset" ? "IT asset" : "Application"} placeholder="Search…" list={LISTS[item.kind === "host" ? "host" : collection]} value={draft.record} error={issues.record} onChange={(record) => set({ record })} />
      )}
      {draft?.choice === "create" && (
        <>
          <TextField label={`Name of the ${collection === "asset" ? "IT asset" : "application"}`} value={draft.name} error={issues.name} onChange={(value) => set({ name: value })} />
          {collection === "application" && (
            <TextField label="Business domain" list={LISTS.domain} value={draft.businessDomain} error={issues.businessDomain} onChange={(businessDomain) => set({ businessDomain })} />
          )}
        </>
      )}
      {issues._ && <p className="text-xs text-destructive">{issues._}</p>}
      {draft && (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{changed && (suggested ? "Suggested, not saved yet" : "Not saved yet")}</span>
          <button type="button" onClick={() => onChange(undefined)} className="inline-flex cursor-pointer items-center gap-1 rounded-sm underline-offset-4 hover:text-foreground hover:underline" aria-label={`${changed ? "Undo" : "Cancel"} the change for ${item.name}`}>
            {changed && <Undo2 className="size-3" />} {changed ? "Undo" : "Cancel"}
          </button>
        </div>
      )}
    </fieldset>
  );
}
