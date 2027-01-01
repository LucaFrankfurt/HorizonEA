"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { Fragment, useState } from "react";
import { CriticalityBadge, LifecycleBadge, StateBadge } from "@/components/badges";
import { useViewMode } from "@/components/layout/view-mode";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { VIEW_MODES, visibleInMode, type ViewMode } from "@/lib/delta";
import type { ArchitectureState } from "@/lib/domain";
import { flowsInView, impactInView, type FlowRow, type Impact, type ImpactStep, type Landscape } from "@/lib/impact";

/** Rows shown before "Show all". */
const PREVIEW = 8;

export const PossibleBadge = () => (
  <Badge tone="gray" title="A step on the path only may be a dependency, e.g. a shared database, an asset outside production, or a gateway that is not in front of every place">
    Possibly
  </Badge>
);

export const stepsAway = (distance: number) => (distance === 1 ? "Directly affected" : `${distance} steps away`);

/** Why the next one is affected; an asset on the way speaks for itself. */
function reason({ via, name }: ImpactStep) {
  if (via === "platform") return null;
  if (via === "interface") return name;
  if (via === "entry") return "is reached through it";
  return `${via === "usage" ? "uses" : "runs on"} it${name ? ` (${name})` : ""}`;
}

function Path({ steps }: { steps: ImpactStep[] }) {
  const parts = steps.flatMap((step, i) => [
    { text: reason(step), title: step.integrationPattern, between: false },
    { text: i < steps.length - 1 ? step.to.name : null, title: null, between: true },
  ]);
  return (
    <span className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs text-muted-foreground">
      {(steps[0].via === "interface" || steps[0].via === "platform") && "via"}
      {parts
        .filter((part) => part.text)
        .map((part, i) => (
          <Fragment key={i}>
            {i > 0 && <ArrowRight className="size-3 shrink-0" aria-hidden />}
            <span title={part.title ?? undefined} className={part.between ? "font-medium text-foreground" : undefined}>
              {part.text}
            </span>
          </Fragment>
        ))}
    </span>
  );
}

/** The first rows of a list, and the button for the others. */
function usePreview<T>(rows: T[], noun: string) {
  const [all, setAll] = useState(false);
  const button = rows.length > PREVIEW && (
    <Button variant="outline" size="sm" className="w-fit" aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? "Show fewer" : `Show all ${rows.length} ${noun}`}
    </Button>
  );
  return [all ? rows : rows.slice(0, PREVIEW), button] as const;
}

const HEADING = "mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground";

/** With a preview of its own, so that the number on the button is that of the heading. */
function FlowGroup({ title, hint, flows, mode }: { title: string; hint?: string; flows: FlowRow[]; mode: ViewMode }) {
  const [shown, more] = usePreview(flows, title.replace("Flows", "flows"));
  if (!flows.length) return null;
  return (
    <div>
      <p className={HEADING}>{title}</p>
      {hint && <p className="mb-1.5 text-xs text-muted-foreground">{hint}</p>}
      <ul className="divide-y rounded-lg border">
        {shown.map(({ id, name, step, application, state }) => (
          <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
            <span className="flex min-w-0 flex-[1_1_16rem] flex-col gap-0.5">
              <Link href={`/flows/${id}`} className="w-fit max-w-full truncate text-sm font-medium hover:text-primary hover:underline">
                {name}
              </Link>
              <span className="text-xs text-muted-foreground">
                {/* The delta view of the flow counts the steps of both states, so the step has another number there. */}
                {mode === "delta" ? `“${step.name}”` : `Step ${step.number}, “${step.name}”,`} needs <span className="font-medium text-foreground">{application.name}</span>
              </span>
            </span>
            {mode === "delta" && <StateBadge value={state} />}
          </li>
        ))}
      </ul>
      {more && <div className="mt-4">{more}</div>}
    </div>
  );
}

/** Answers "what breaks if this goes away?" for the landscape chosen in the header. */
export function ImpactCard({
  noun,
  impact,
  state = "Both",
  className,
}: {
  noun: string;
  impact: Record<Landscape, Impact>;
  /** Architecture state of an application; technologies and assets have none. */
  state?: ArchitectureState;
  className?: string;
}) {
  const { mode } = useViewMode();
  const rows = impactInView(mode, (landscape) => impact[landscape].affected);
  const flows = flowsInView(mode, (landscape) => impact[landscape].flows);
  const [shown, moreRows] = usePreview(rows, "applications");
  const critical = rows.filter((row) => row.criticality === "Tier 1").length;
  const distances = [...new Set(shown.map((row) => row.distance))];

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Impact{rows.length > 0 && ` (${rows.length})`}</CardTitle>
        <CardDescription>
          Applications affected if this {noun} goes away, directly or through others
          {critical > 0 && `; ${critical} of them ${critical === 1 ? "is" : "are"} Tier 1`}. {VIEW_MODES.find((m) => m.value === mode)!.label}.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {rows.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {visibleInMode(state, mode) ? `No application depends on this ${noun}.` : `This ${noun} is not part of this architecture state.`}
          </p>
        )}
        {distances.map((distance) => (
          <div key={distance}>
            <p className={HEADING}>{stepsAway(distance)}</p>
            <ul className="divide-y rounded-lg border">
              {shown
                .filter((row) => row.distance === distance)
                .map((row) => (
                  <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
                    <span className="flex min-w-0 flex-[1_1_16rem] flex-col gap-0.5">
                      <Link href={`/applications/${row.id}`} className="w-fit max-w-full truncate text-sm font-medium hover:text-primary hover:underline">
                        {row.name}
                      </Link>
                      <Path steps={row.path} />
                    </span>
                    <span className="flex flex-wrap gap-1">
                      {!row.certain && <PossibleBadge />}
                      <CriticalityBadge value={row.criticality} />
                      <LifecycleBadge value={row.lifecycleStatus} />
                      {mode === "delta" && <StateBadge value={row.state} />}
                    </span>
                  </li>
                ))}
            </ul>
          </div>
        ))}
        {moreRows}
        <FlowGroup title="Flows that stop" flows={flows.filter((flow) => flow.certain)} mode={mode} />
        <FlowGroup title="Flows that may be affected" hint="They need an application that is affected, or may be. Whether they stop is not known." flows={flows.filter((flow) => !flow.certain)} mode={mode} />
      </CardContent>
    </Card>
  );
}
