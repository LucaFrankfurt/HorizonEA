import { ArrowRight, Eye, ExternalLink, Play } from "lucide-react";
import Link from "next/link";
import { ClassificationBadge, PersonalDataBadge } from "@/components/badges";
import { useHasRole } from "@/components/layout/access";
import { Card } from "@/components/ui/card";
import type { Flow } from "@/lib/db/schema";
import type { FlowSummary } from "@/lib/flow-view";
import { listNames, pluralize } from "@/lib/utils";

/** So many applications are named; the others are only counted. */
const CHAIN = 6;

/** A named flow in the list: what starts it, where it goes and what to look at. */
export function FlowCard({ flow, summary, nameOf }: { flow: Flow; summary: FlowSummary; nameOf: (applicationId: string) => string }) {
  const { stages, missing, applicationIds, classification, personalData, externalIds, calls, seen } = summary;
  const steps = stages.flat().length;
  const canEdit = useHasRole("editor");
  return (
    <Card className="flex h-full flex-col gap-3 p-5 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <h3 className="min-w-0 font-semibold leading-snug">
          <Link href={`/flows/${flow.id}`} className="hover:text-primary hover:underline">
            {flow.name}
          </Link>
        </h3>
        {classification && (
          <span className="flex flex-wrap gap-1">
            <ClassificationBadge value={classification} />
            {personalData && <PersonalDataBadge />}
          </span>
        )}
      </div>
      {flow.trigger && (
        <p className="flex gap-1.5 text-sm text-muted-foreground">
          <Play aria-hidden className="mt-1 size-3 shrink-0" />
          <span>Starts with: {flow.trigger}</span>
        </p>
      )}
      {!steps && <p className="text-sm text-muted-foreground">{missing.length ? "None of its steps exists in this architecture state. Use the switch at the top to see the other one." : `No steps yet.${canEdit ? " Open it to add the first one." : ""}`}</p>}
      {steps > 0 && (
        <ol aria-label="Applications in the order in which the flow reaches them" className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
          {applicationIds.slice(0, CHAIN).map((id, i) => (
            <li key={id} className="flex min-w-0 items-center gap-1.5">
              {i > 0 && <ArrowRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
              <span className="rounded-md border bg-muted px-2 py-0.5 text-xs font-medium">{nameOf(id)}</span>
            </li>
          ))}
          {applicationIds.length > CHAIN && <li className="text-xs text-muted-foreground">and {applicationIds.length - CHAIN} more</li>}
        </ol>
      )}
      {steps > 0 && (
        <ul className="mt-auto flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <li>{pluralize(steps, "step")}</li>
          {missing.length > 0 && <li>{missing.length} more in the other architecture state</li>}
          {externalIds.length > 0 && (
            <li className="flex items-center gap-1">
              <ExternalLink aria-hidden className="size-3 shrink-0" /> Goes outside to {listNames(externalIds.map(nameOf))}
            </li>
          )}
          {seen !== null && (
            <li className="flex items-center gap-1">
              <Eye aria-hidden className="size-3 shrink-0" /> Calls seen for {seen} of {calls}
            </li>
          )}
        </ul>
      )}
    </Card>
  );
}
