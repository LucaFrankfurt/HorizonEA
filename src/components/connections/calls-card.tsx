"use client";

import { ArrowRight, CircleCheck, Undo2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useRefresh } from "@/components/url-state";
import { api, RequestError } from "@/lib/client-api";
import type { Added, CallDecision } from "@/lib/connections/call-decisions";
import type { Call, CallEnd, CallsView } from "@/lib/connections/calls";
import { formatTimestamp } from "@/lib/dates";
import { formatNumber, listNames, pluralize } from "@/lib/utils";
import { AddAllDialog, AddCallDialog } from "./add-call";

/** Shown at once; the rest is one click away. */
const FIRST = 8;

const End = ({ end }: { end: CallEnd }) => (
  <Link href={`/${end.collection}s/${end.id}`} className="font-medium underline-offset-4 hover:underline">
    {end.name}
  </Link>
);

/** "shop-web calls api.example.com, last seen 31 Dec 2026" or "shop-web is set up to call api.example.com (API_URL)" for each finding. */
function Findings({ call }: { call: Call }) {
  return (
    <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      {call.found.map(({ id, from, to, evidence, detail, lastSeenAt }) => (
        <li key={id}>
          {evidence === "traces" ? (
            <>
              {from} calls {to}, last seen {formatTimestamp(lastSeenAt)}
            </>
          ) : (
            <>
              {from} is set up to call {to}
              {detail && <> ({detail})</>}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

function CallRow({ call, children }: { call: Call; children: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-5 py-4">
      <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1.5 [overflow-wrap:anywhere]">
        <h4 className="text-sm">
          <End end={call.from} />
          <ArrowRight aria-hidden className="mx-1.5 mb-0.5 inline size-3.5 text-muted-foreground" />
          <span className="sr-only"> calls </span>
          <End end={call.to} />
        </h4>
        <div className="flex flex-wrap gap-1.5">
          {call.calls !== null && (
            <Badge tone="green">
              {formatNumber(call.calls)} {call.calls === 1 ? "call" : "calls"} in 24 hours
            </Badge>
          )}
          {call.found.some(({ evidence }) => evidence === "configuration") && <Badge tone="blue">Configured</Badge>}
          {call.protocol && <Badge dot={false}>{call.protocol}</Badge>}
          {call.to.collection === "asset" && <Badge dot={false}>IT asset</Badge>}
        </div>
        <Findings call={call} />
      </div>
      <div className="flex gap-2">{children}</div>
    </li>
  );
}

/** Leads to what was added: the interface, or for an IT asset the application that shows the link. */
const Success = ({ added, call }: { added: Added; call: Call }) => (
  <>
    “{added.name}” added.{" "}
    <Link href={added.collection === "interface" ? `/interfaces/${added.id}` : `/applications/${call.from.id}`} className="font-medium underline underline-offset-2">
      {added.collection === "interface" ? "Say which data it carries" : `Open ${call.from.name}`}
    </Link>
  </>
);

/** Calls between linked items that no interface documents. They only ever become one when somebody says so. */
export function CallsCard({ connectionId, view: loaded, hasLinks }: { connectionId: string; view: CallsView; hasLinks: boolean }) {
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);
  /** The answer to the last decision counts until the page itself brings newer data. */
  const [answer, setAnswer] = useState<{ after: CallsView; view: CallsView }>();
  const { undocumented, ignored, unknown, unknownCallers } = answer?.after === loaded ? answer.view : loaded;

  const waiting = unknownCallers.map(({ name }) => name);

  /** Answers whether it worked, so that a dialog knows whether to close. */
  async function decide(decisions: CallDecision[], done: (added: Added[]) => React.ReactNode): Promise<boolean> {
    setBusy(true);
    try {
      const { added, ...view } = await api<CallsView & { added: Added[] }>("POST", `/api/connections/${connectionId}/flows`, { decisions });
      setAnswer({ after: loaded, view });
      toast.success(done(added));
      refresh();
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Saving failed");
      if (error instanceof RequestError && error.status === 409) refresh();
      return false;
    } finally {
      setBusy(false);
    }
  }
  const add = (call: Call, details: Partial<CallDecision>) => decide([{ flowId: call.id, decision: "add", ...details }], ([added]) => <Success added={added} call={call} />);

  // With the records in the key, the dialog starts anew when one of the ends is linked to something else.
  const row = (call: Call) => (
    <CallRow key={`${call.id} ${call.from.id} ${call.to.id}`} call={call}>
      <AddCallDialog call={call} busy={busy} onAdd={(details) => add(call, details)} />
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        aria-label={`Ignore the call from ${call.from.name} to ${call.to.name}`}
        onClick={() => decide([{ flowId: call.id, decision: "ignore" }], () => "Ignored. You can bring it back at the end of the list")}
      >
        Ignore
      </Button>
    </CallRow>
  );

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
          <CardTitle className="leading-snug">Calls without an interface</CardTitle>
          <CardDescription>
            {undocumented.length
              ? "These applications call each other, or are set up to do so, but no interface says it. Add the ones that matter, ignore the rest."
              : "What your applications call, compared with the interfaces you have documented."}
          </CardDescription>
        </div>
        {undocumented.length > 1 && <AddAllDialog calls={undocumented} busy={busy} onAdd={() => decide(undocumented.map(({ id }) => ({ flowId: id, decision: "add" })), (added) => `${added.length} calls documented`)} />}
      </CardHeader>
      {undocumented.length === 0 && !(hasLinks && waiting.length) && (
        <CardContent className="text-sm">
          {hasLinks ? (
            <p className="flex gap-2">
              <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0" style={{ color: "var(--status-good)" }} />
              {ignored.length || unknown.length ? "Nothing left to decide between the applications you have linked." : "Every call that was found has an interface."}
            </p>
          ) : (
            <p className="text-muted-foreground">Nothing yet. Say below which application each item belongs to: the calls between them then appear here.</p>
          )}
        </CardContent>
      )}
      {undocumented.length > 0 && <ul className="divide-y border-t">{undocumented.slice(0, FIRST).map(row)}</ul>}
      {undocumented.length > FIRST && (
        <details className="border-t">
          <summary className="cursor-pointer px-5 py-3 text-sm text-primary">{undocumented.length - FIRST} more</summary>
          <ul className="divide-y border-t">{undocumented.slice(FIRST).map(row)}</ul>
        </details>
      )}
      {hasLinks && waiting.length > 0 && (
        <p className="border-t px-5 py-3 text-sm text-muted-foreground [overflow-wrap:anywhere]">
          The calls of {listNames(waiting.length > 3 ? [...waiting.slice(0, 2), `${waiting.length - 2} others`] : waiting)} are not compared yet. Say below which application {waiting.length === 1 ? "it belongs" : "each of them belongs"} to.
        </p>
      )}
      {hasLinks && unknown.length > 0 && (
        <p className="border-t px-5 py-3 text-sm text-muted-foreground [overflow-wrap:anywhere]">
          Nobody has said yet what answers at {pluralize(unknown.length, "more address", "more addresses")}: {unknown.slice(0, 3).map(({ name }) => name).join(", ")}
          {unknown.length > 3 && " and others"}. You can decide that below.
        </p>
      )}
      {ignored.length > 0 && (
        <details className="border-t">
          <summary className="cursor-pointer px-5 py-3 text-sm text-muted-foreground">{ignored.length} ignored</summary>
          <ul className="divide-y border-t">
            {ignored.map((call) => (
              <CallRow key={call.id} call={call}>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  aria-label={`Bring back the call from ${call.from.name} to ${call.to.name}`}
                  onClick={() => decide([{ flowId: call.id, decision: "restore" }], () => "It is back in the list")}
                >
                  <Undo2 /> Bring back
                </Button>
              </CallRow>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}
