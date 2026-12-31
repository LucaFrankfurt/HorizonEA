"use client";

import { ArrowDown, ArrowLeftRight, ArrowRight, ArrowUp, Pencil, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { DataObjectBadge, ObservedBadge, StateBadge } from "@/components/badges";
import { DeleteButton } from "@/components/forms/delete-button";
import { useHasRole } from "@/components/layout/access";
import { Button } from "@/components/ui/button";
import type { ViewMode } from "@/lib/delta";
import type { FlowStage, FlowStepView } from "@/lib/flows";
import { absenceOf, insertStep, linkStep, moveStep, orderOf, type StepOrder } from "@/lib/flow-view";
import type { InterfaceStatus } from "@/lib/observed";
import { cn } from "@/lib/utils";
import { StepDialog, type StepChoices } from "./step-form";

/** How a step follows the one before it. Only the first of those at the same time can wait for the step before them. */
function Between({ view, together, onLink, children }: { view: FlowStepView; together: boolean; onLink: (together: boolean) => void; children: React.ReactNode }) {
  const canEdit = useHasRole("editor");
  return (
    <div className="flex min-h-7 items-center gap-2 pl-6.5 text-xs text-muted-foreground">
      <span aria-hidden className={cn("h-full min-h-7 w-0 self-stretch border-l-2", together && "border-l-4 border-double border-primary")} />
      {canEdit ? (
        <>
          <select
            aria-label={`When “${view.step.name}” starts`}
            value={together ? "together" : "then"}
            onChange={(event) => onLink(event.target.value === "together")}
            className={cn("cursor-pointer rounded bg-transparent py-1 pl-1 outline-none [field-sizing:content] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60", together && "font-medium text-foreground")}
          >
            <option value="then">then</option>
            <option value="together">at the same time</option>
          </select>
          {!together && children}
        </>
      ) : (
        <span className={cn(together && "font-medium text-foreground")}>{together ? "at the same time" : "then"}</span>
      )}
    </div>
  );
}

export function StepList({ flowId, stages, numbers, choices, observed, mode, onOrder }: {
  flowId: string;
  /** All steps, whatever architecture state they belong to. */
  stages: FlowStage[];
  /** By step, as in the picture. A step without one does not exist in the architecture state. */
  numbers: Map<string, string>;
  choices: StepChoices;
  observed: Record<string, InterfaceStatus>;
  mode: ViewMode;
  onOrder: (order: StepOrder) => void;
}) {
  const canEdit = useHasRole("editor");
  const [moved, setMoved] = useState("");
  const { model } = choices;
  const applications = new Map(model.applications.map((a) => [a.id, a]));
  const order = orderOf(stages);
  // After a stage for a new step, whatever numbers the steps have.
  const end = Math.max(0, ...stages.flat().map(({ step }) => step.position)) + 1;

  function move({ step }: FlowStepView, by: -1 | 1) {
    const next = moveStep(order, step.id, by);
    onOrder(next);
    setMoved(`“${step.name}” is now at place ${next.findIndex((stage) => stage.includes(step.id)) + 1} of ${next.length}`);
  }
  const addStep = (label: string, after: FlowStepView | undefined, options: { className?: string; variant: "ghost" | "outline"; name?: string }) => (
    <StepDialog
      trigger={
        <Button variant={options.variant} size="sm" className={options.className} aria-label={options.name}>
          <Plus /> {label}
        </Button>
      }
      choices={choices}
      flowId={flowId}
      position={end}
      startAt={after?.to}
      // At the end is where a new one is put anyway.
      onSaved={after && after !== stages.at(-1)?.at(-1) ? ({ id }) => onOrder(insertStep(order, after.step.id, id)) : undefined}
    />
  );

  const rows = stages.flatMap((stage, at) => stage.map((view, within) => ({ view, within, alone: stage.length === 1, before: stages[at - 1]?.at(-1), first: !at, last: at === stages.length - 1 })));
  return (
    <div className="flex flex-col gap-3">
      {rows.length > 0 && (
        <ol>
          {rows.map(({ view, within, alone, before, first, last }) => {
            const { step, from, to, via, bothWays } = view;
            const carrier = model.interfaces.find((i) => i.id === step.interfaceId);
            const object = model.dataObjects.find((o) => o.id === step.dataObjectId);
            const number = numbers.get(step.id);
            const absence = number ? null : absenceOf(step, model, mode);
            const status = observed[step.interfaceId ?? ""];
            const state = carrier?.architectureState ?? applications.get(from)!.architectureState;
            const Arrow = bothWays ? ArrowLeftRight : ArrowRight;
            const appLink = (id: string) => (
              <Link href={`/applications/${id}`} className="font-medium text-foreground hover:text-primary hover:underline">
                {applications.get(id)!.name}
              </Link>
            );
            return (
              <li key={step.id} id={`step-${step.id}`} className="scroll-mt-20">
                {!(first && !within) && (
                  <Between view={view} together={within > 0} onLink={(together) => onOrder(linkStep(order, step.id, together))}>
                    {addStep("Add a step here", before, { variant: "ghost", className: "h-6 px-2 font-normal text-muted-foreground", name: `Add a step here, before “${step.name}”` })}
                  </Between>
                )}
                <div className={cn("flex flex-wrap items-start gap-x-3 gap-y-2 rounded-lg border px-3 py-2.5", !number && "border-dashed")}>
                  <span className={cn("tabular mt-px grid h-6 min-w-8 shrink-0 place-items-center rounded-full border px-1.5 text-xs font-semibold", number ? "bg-accent" : "border-dashed text-muted-foreground")}>
                    {number ?? (
                      <>
                        <span aria-hidden>–</span>
                        <span className="sr-only">Not in this architecture state</span>
                      </>
                    )}
                  </span>
                  <div className="flex min-w-0 flex-[1_1_14rem] flex-col gap-1">
                    <p className="text-sm font-medium">{step.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {from === to && !carrier ? (
                        <>Inside {appLink(from)}</>
                      ) : (
                        <>
                          {appLink(from)}
                          <Arrow aria-label={bothWays ? "and back" : "to"} className="mx-1 inline size-3" />
                          {appLink(to)}
                        </>
                      )}
                      {carrier && (
                        <>
                          {" · "}
                          <Link href={`/interfaces/${carrier.id}`} className="text-foreground underline underline-offset-4 hover:text-primary">
                            {carrier.name}
                          </Link>
                          {carrier.protocol && ` (${carrier.protocol})`}
                        </>
                      )}
                      {via && <> · passed on by {appLink(via)}</>}
                    </p>
                    {step.notes && <p className="text-xs text-muted-foreground">{step.notes}</p>}
                    {(object || (status && status !== "not checked") || state !== "Both") && (
                      <div className="flex flex-wrap gap-1">
                        {object && <DataObjectBadge object={object} />}
                        {status && status !== "not checked" && <ObservedBadge status={status} calls={null} />}
                        {state !== "Both" && <StateBadge value={state} />}
                      </div>
                    )}
                    {absence && (
                      <p className="text-xs text-muted-foreground">
                        Not in the picture: {absence.name} exists only in the {absence.state} state.
                      </p>
                    )}
                  </div>
                  {canEdit && (
                    <span className="ml-auto flex shrink-0">
                      <Button variant="ghost" size="icon-sm" title="Move up" aria-label={`Move “${step.name}” up`} disabled={first && alone} onClick={() => move(view, -1)}>
                        <ArrowUp className="text-muted-foreground" />
                      </Button>
                      <Button variant="ghost" size="icon-sm" title="Move down" aria-label={`Move “${step.name}” down`} disabled={last && alone} onClick={() => move(view, 1)}>
                        <ArrowDown className="text-muted-foreground" />
                      </Button>
                      <StepDialog
                        trigger={
                          <Button variant="ghost" size="icon-sm" title="Change" aria-label={`Change “${step.name}”`}>
                            <Pencil className="text-muted-foreground" />
                          </Button>
                        }
                        choices={choices}
                        flowId={flowId}
                        step={step}
                        startAt={from}
                      />
                      <DeleteButton
                        url={`/api/flow-steps/${step.id}`}
                        name={`step “${step.name}”`}
                        consequence={carrier ? `Only the step goes. The interface ${carrier.name} stays.` : "Only the step goes. The application stays."}
                        compact
                      />
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {canEdit && <div>{addStep(rows.length ? "Add step at the end" : "Add the first step", stages.at(-1)?.at(-1), { variant: "outline" })}</div>}
      <p role="status" className="sr-only">
        {moved}
      </p>
    </div>
  );
}
