import { CircleCheck, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { PlannedChange, SyncPlan } from "@/lib/connections/plan";
import { pluralize } from "@/lib/utils";

const GROUPS: { action: PlannedChange["action"]; label: string }[] = [
  { action: "create", label: "New technologies" },
  { action: "link", label: "New links" },
  { action: "update", label: "Updates" },
  { action: "unlink", label: "Links that go away" },
];
/** Shown at once; the rest is one click away. */
const FIRST = 6;

function Lines({ label, lines }: { label: string; lines: { text: string }[] }) {
  if (!lines.length) return null;
  const list = (some: typeof lines) => (
    <ul className="flex flex-col gap-1.5">
      {some.map(({ text }, index) => (
        <li key={index} className="[overflow-wrap:anywhere]">
          {text}
        </li>
      ))}
    </ul>
  );
  // A single line more takes no more room than the offer to show it.
  const first = lines.length === FIRST + 1 ? FIRST + 1 : FIRST;
  return (
    <section>
      <h4 className="mb-1.5 text-xs font-semibold text-muted-foreground">
        {label} ({lines.length})
      </h4>
      {list(lines.slice(0, first))}
      {lines.length > first && (
        <details className="group mt-1.5">
          <summary className="w-fit cursor-pointer text-primary group-open:mb-1.5">{lines.length - first} more</summary>
          {list(lines.slice(first))}
        </details>
      )}
    </section>
  );
}

/** What applying the last read would do, given the decisions that are saved. */
export function PlanCard({ plan, hasLinks, unsaved, busy, onApply, ref }: { plan: SyncPlan; hasLinks: boolean; unsaved: boolean; busy: boolean; onApply: () => void; ref: React.Ref<HTMLDivElement> }) {
  const { changes, notes } = plan;
  return (
    <Card ref={ref} className="scroll-mt-20 xl:sticky xl:top-20 xl:col-start-2 xl:row-start-1 xl:max-h-[calc(100dvh-6rem)] xl:overflow-y-auto">
      <CardHeader>
        <CardTitle>What will change</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        {changes.length > 0 ? (
          <>
            <div className="flex flex-col gap-2">
              <Button onClick={onApply} disabled={busy || unsaved}>
                {busy && <Loader2 className="animate-spin" />} Apply {pluralize(changes.length, "change")}
              </Button>
              <p className="text-xs text-muted-foreground">{unsaved ? "Save your decisions first. They may change this list." : "No record is deleted, and what people have entered stays."}</p>
            </div>
            {GROUPS.map(({ action, label }) => (
              <Lines key={action} label={label} lines={changes.filter((change) => change.action === action)} />
            ))}
          </>
        ) : hasLinks ? (
          <p className="flex gap-2">
            <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0" style={{ color: "var(--status-good)" }} /> Nothing to do. Your landscape matches the last read.
          </p>
        ) : (
          <p className="text-muted-foreground">Nothing yet. Say what the items are: technologies, servers and end-of-life dates then follow by themselves.</p>
        )}
        <Lines label="Please check yourself" lines={notes} />
      </CardContent>
    </Card>
  );
}
