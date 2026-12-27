"use client";

import { Loader2, Sparkles } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useRefresh } from "@/components/url-state";
import { api, RequestError } from "@/lib/client-api";
import { draftsOf, isChange, newDraft, rebased, toDecisions, without, type Draft, type DraftIssues, type Records } from "@/lib/connections/drafts";
import type { PlannedChange } from "@/lib/connections/plan";
import type { ConnectionDetails, ItemView } from "@/lib/connections/store";
import { collectionOf, type ItemKind } from "@/lib/connections/types";
import { pluralize } from "@/lib/utils";
import { DecisionField, LISTS } from "./decision-field";
import { ItemRow } from "./item-row";
import { PlanCard } from "./plan-card";
import { useStoredDrafts } from "./stored-drafts";

const GROUPS: { title: string; kinds: ItemKind[] }[] = [
  { title: "Servers", kinds: ["server"] },
  { title: "Applications and services", kinds: ["application", "service", "database"] },
  { title: "Repositories", kinds: ["repository"] },
];

/** Undecided first. What belongs to one project stays together, because it often is one application. */
const inOrder = (items: ItemView[]) =>
  [...items].sort((a, b) => Number(a.decision !== "new") - Number(b.decision !== "new") || (a.facts.Project ?? "").localeCompare(b.facts.Project ?? "") || a.name.localeCompare(b.name));

const NameList = ({ id, names }: { id: string; names: string[] }) => (
  <datalist id={id}>
    {[...new Set(names)].filter(Boolean).sort((a, b) => a.localeCompare(b)).map((name) => (
      <option key={name} value={name} />
    ))}
  </datalist>
);

/** Everything the last read found, the decisions about it, and what follows from them. */
export function ConnectionReview({ details, records, domains, today }: { details: ConnectionDetails; records: Records; domains: string[]; today: string }) {
  const refresh = useRefresh();
  const [stored, setDrafts] = useStoredDrafts(details.connection.id);
  const [issues, setIssues] = useState<Record<string, DraftIssues>>({});
  const [busy, setBusy] = useState<"save" | "apply" | null>(null);
  /** The answer to the last change counts until the page itself brings newer data. */
  const [answer, setAnswer] = useState<{ after: ConnectionDetails; details: ConnectionDetails }>();
  const planRef = useRef<HTMLDivElement>(null);
  const itemsRef = useRef<HTMLDivElement>(null);

  const { connection, items, plan } = answer?.after === details ? answer.details : details;
  const drafts = draftsOf(items, stored);
  const changed = items.filter((item) => isChange(item, drafts[item.id]));
  const flagged = Object.keys(issues).length;
  const open = items.filter((item) => item.decision === "new" && !item.missingSince);
  const suggested = open.filter((item) => item.suggestion && !drafts[item.id]);
  const created = Object.entries(drafts).flatMap(([id, draft]) => (draft.choice === "create" ? [{ id, ...draft }] : []));
  const lastDomain = created.findLast((draft) => draft.businessDomain)?.businessDomain ?? "";
  const namesOf = (collection: keyof Records) => [
    ...records[collection].map((record) => record.name),
    ...created.filter(({ id }) => items.some((item) => item.id === id && collectionOf(item.kind) === collection)).map((draft) => draft.name.trim()),
  ];

  function change(id: string, draft: Draft | undefined) {
    setDrafts((all) => ({ ...without(all, id), ...(draft && { [id]: draft }) })); // the one touched last is the last one
    setIssues((all) => without(all, id));
  }

  async function run(action: "save" | "apply", work: () => Promise<void>) {
    setBusy(action);
    try {
      await work();
      refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Saving failed");
      // A refusal often means that somebody else has changed something. Without an answer, a refresh would only leave the page.
      if (error instanceof RequestError && error.status < 500) refresh();
    } finally {
      setBusy(null);
    }
  }

  const save = () => {
    const { decisions, issues: missing, issuesOf } = toDecisions(items, drafts, records);
    setIssues(missing);
    if (Object.keys(missing).length) {
      if (Object.values(missing).some((issue) => issue.record)) refresh(); // it may have been added after this page was opened
      return void requestAnimationFrame(() => itemsRef.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
    }
    return run("save", async () => {
      try {
        const saved = await api<ConnectionDetails>("PUT", `/api/connections/${connection.id}/items`, { decisions });
        setAnswer({ after: details, details: saved });
        // Others may have been added or changed meanwhile.
        setDrafts((current) => rebased(Object.fromEntries(Object.entries(current).filter(([id, draft]) => draft !== drafts[id])), decisions.map(({ itemId }) => itemId)));
        toast.success(`${pluralize(decisions.length, "decision")} saved`);
        if (saved.plan.changes.length) planRef.current?.scrollIntoView({ block: "nearest" });
      } catch (error) {
        if (error instanceof RequestError && error.issues) {
          const refused = issuesOf(error.issues);
          setIssues(refused);
          // Somebody else has decided. Whoever saves again after reading this means it.
          if (error.status === 409) setDrafts((current) => rebased(current, Object.keys(refused)));
        }
        throw error;
      }
    });
  };

  const apply = () =>
    run("apply", async () => {
      const { applied } = await api<{ applied: PlannedChange[] }>("POST", `/api/connections/${connection.id}/apply`);
      setAnswer({ after: details, details: { connection, items, plan: { ...plan, changes: [] } } });
      toast.success(applied.length ? `${pluralize(applied.length, "change")} applied` : "There was nothing left to do");
    });

  /** It disappeared before anybody decided, so there is nothing to decide any more. */
  const isGone = (item: ItemView) => item.decision === "new" && !!item.missingSince && !drafts[item.id];
  const row = (item: ItemView) => (
    <ItemRow key={item.id} item={item} today={today} changed={isChange(item, drafts[item.id])}>
      {!isGone(item) && (
        <DecisionField item={item} draft={drafts[item.id]} issues={issues[item.id]} lastDomain={lastDomain} onChange={(draft) => change(item.id, draft)} />
      )}
    </ItemRow>
  );

  return (
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <NameList id={LISTS.application} names={namesOf("application")} />
      <NameList id={LISTS.asset} names={namesOf("asset")} />
      <NameList id={LISTS.domain} names={[...domains, ...created.map((draft) => draft.businessDomain.trim())]} />
      <PlanCard ref={planRef} plan={plan} hasLinks={items.some((item) => item.decision === "linked")} unsaved={changed.length > 0} busy={busy === "apply"} onApply={apply} />
      {/* What gets the focus must not end up behind the header or the bar with the unsaved decisions. */}
      <div ref={itemsRef} className="flex min-w-0 flex-col gap-4 [&_:is(a,button,input,summary)]:scroll-my-24">
        {suggested.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-5 py-3 text-sm">
            <p>{pluralize(suggested.length, "undecided item looks", "undecided items look")} like something you already have.</p>
            <Button variant="outline" size="sm" onClick={() => setDrafts((all) => ({ ...all, ...Object.fromEntries(suggested.map((item) => [item.id, newDraft(item, "link")])) }))}>
              <Sparkles /> {suggested.length === 1 ? "Accept the suggestion" : "Accept all suggestions"}
            </Button>
          </div>
        )}
        {GROUPS.map(({ title, kinds }) => {
          const group = inOrder(items.filter((item) => kinds.includes(item.kind)));
          if (!group.length) return null;
          const aside = group.filter((item) => item.decision === "ignored" || isGone(item));
          const main = group.filter((item) => !aside.includes(item));
          const undecided = main.filter((item) => item.decision === "new").length;
          const gone = aside.filter(isGone).length;
          return (
            <Card key={title}>
              <CardHeader>
                <CardTitle>{title}</CardTitle>
                <CardDescription>
                  {[undecided && `${undecided} to decide`, main.length > undecided && `${main.length - undecided} linked`].filter(Boolean).join(", ") || "All ignored"}
                </CardDescription>
              </CardHeader>
              <ul className="divide-y border-t">{main.map(row)}</ul>
              {aside.length > 0 && (
                <details
                  // What is not saved yet stays in sight, also after a reload.
                  ref={(element) => {
                    if (element && aside.some((item) => drafts[item.id])) element.open = true;
                  }}
                  className="border-t"
                >
                  <summary className="cursor-pointer px-5 py-3 text-sm text-muted-foreground">
                    {[aside.length > gone && `${aside.length - gone} ignored`, gone && `${gone} gone before anybody decided`].filter(Boolean).join(", ")}
                  </summary>
                  <ul className="divide-y border-t">{aside.map(row)}</ul>
                </details>
              )}
            </Card>
          );
        })}
        {changed.length > 0 && (
          <div role="region" aria-label="Unsaved decisions" className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-popover px-4 py-3 shadow-lg">
            <p className="text-sm">
              {pluralize(changed.length, "decision")} not saved yet
              {flagged > 0 && (
                <span role="alert" className="block text-destructive">
                  {pluralize(flagged, "decision needs", "decisions need")} another look
                </span>
              )}
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={!!busy}
                onClick={() => {
                  setDrafts(() => ({}));
                  setIssues({});
                }}
              >
                Discard
              </Button>
              <Button size="sm" disabled={!!busy} onClick={save}>
                {busy === "save" && <Loader2 className="animate-spin" />} Save decisions
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
