"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ClassificationBadge, DataObjectBadge, PersonalDataBadge } from "@/components/badges";
import { Notice } from "@/components/connections/notice";
import { useHasRole } from "@/components/layout/access";
import { useViewMode } from "@/components/layout/view-mode";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useRefresh } from "@/components/url-state";
import { api } from "@/lib/client-api";
import type { Flow, FlowStep } from "@/lib/db/schema";
import { VIEW_MODES } from "@/lib/delta";
import { absenceOf, allStages, isStoredOrder, NO_STEP_HERE, outsideSteps, summaryOf, withOrder, type StepOrder } from "@/lib/flow-view";
import type { InterfaceStatus } from "@/lib/observed";
import { pluralize } from "@/lib/utils";
import { ChangeLegend } from "./change-legend";
import { FlowDiagram } from "./flow-diagram";
import type { StepChoices } from "./step-form";
import { StepList } from "./step-list";
import { diagramNames } from "./ways";

/**
 * The steps in the order on the screen. A change shows at once and is saved in
 * the background, one after the other, so that several quick clicks add up.
 */
function useStepOrder(flowId: string, stored: FlowStep[]) {
  const refresh = useRefresh();
  const [draft, setDraft] = useState<StepOrder | null>(null);
  const [saving, setSaving] = useState(0);
  const queue = useRef(Promise.resolve());
  const key = stored.map(({ id, position }) => `${id} ${position}`).join();
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    // What is stored now is the last word. It does not say how steps at the same time are listed, so they stay where they are.
    if (!saving && !(draft && isStoredOrder(stored, draft))) setDraft(null);
  }
  const ids = draft?.flat();
  const fits = ids && ids.length === stored.length && stored.every(({ id }) => ids.includes(id));

  function save(next: StepOrder) {
    setDraft(next);
    setSaving((count) => count + 1);
    queue.current = queue.current.then(async () => {
      try {
        await api("POST", `/api/flows/${flowId}/order`, { steps: next });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "The order could not be saved");
        setDraft(null);
      }
      setSaving((count) => count - 1);
      refresh();
    });
  }
  return { steps: fits ? withOrder(stored, draft!) : stored, save };
}

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="flex flex-col gap-0.5">
    <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
    <dd className="text-sm">{children}</dd>
  </div>
);

export function FlowDetails({ flow, steps: stored, choices, observed }: { flow: Flow; steps: FlowStep[]; choices: StepChoices; observed: Record<string, InterfaceStatus> }) {
  const { mode } = useViewMode();
  const canEdit = useHasRole("editor");
  const { steps, save } = useStepOrder(flow.id, stored);
  // A link from the search leads to a step. It is there only now, after the page has been put together.
  useEffect(() => document.getElementById(window.location.hash.slice(1))?.scrollIntoView(), []);

  const { model } = choices;
  const summary = summaryOf({ ...model, flowSteps: steps }, flow.id, mode, observed);
  const { stages, missing } = summary;
  const landscape = VIEW_MODES.find((m) => m.value === mode)!.label;
  const applications = new Map(model.applications.map((a) => [a.id, a]));
  const objects = new Map(model.dataObjects.map((o) => [o.id, o]));
  const interfaces = new Map(model.interfaces.map((i) => [i.id, i]));
  const outside = outsideSteps(stages, model);
  const appLink = (id: string) => (
    <Link href={`/applications/${id}`} className="font-medium text-foreground hover:text-primary hover:underline">
      {applications.get(id)!.name}
    </Link>
  );
  const appLinks = (ids: string[]) =>
    ids.map((id, i) => (
      <span key={id}>
        {i > 0 && ", "}
        {appLink(id)}
      </span>
    ));

  return (
    <div className="flex flex-col gap-4 [overflow-wrap:anywhere]">
      {outside.length > 0 && (
        <Notice title="Check this, because sensitive data goes to services outside (SaaS)">
          <div className="mt-1 text-muted-foreground">
            <p>Is each one covered by a contract{outside.some(({ dataObjectId }) => objects.get(dataObjectId)!.personalData) && " on data processing"}, and does it need all of the data?</p>
            <ul className="list-disc pl-4">
              {outside.map(({ applicationId, dataObjectId, steps: parts }) => (
                <li key={`${applicationId} ${dataObjectId}`}>
                  {appLink(applicationId)}: {objects.get(dataObjectId)!.name} ({[objects.get(dataObjectId)!.classification, objects.get(dataObjectId)!.personalData && "personal data"].filter(Boolean).join(", ")}) in{" "}
                  {parts.map(({ interfaceId, number }, i) => (
                    <span key={number}>
                      {i > 0 && ", "}
                      step {number} through{" "}
                      <Link href={`/interfaces/${interfaceId}`} className="text-foreground underline underline-offset-4 hover:text-primary">
                        {interfaces.get(interfaceId)!.name}
                      </Link>
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          </div>
        </Notice>
      )}

      {steps.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>How it runs</CardTitle>
            <CardDescription>The steps from top to bottom, with arrows in the direction of the data. {landscape}.</CardDescription>
          </CardHeader>
          <CardContent className="flex min-w-0 flex-col gap-4">
            {mode === "delta" && stages.length > 0 && <ChangeLegend />}
            {stages.length > 0 && (
              <FlowDiagram
                stages={stages}
                {...diagramNames(model, mode)}
                objects={Object.fromEntries(objects)}
                observed={observed}
              />
            )}
            {missing.length > 0 && (
              <div className="text-sm text-muted-foreground">
                <p>{stages.length ? `Left out here, because ${missing.length === 1 ? "it does" : "they do"} not exist in this architecture state:` : NO_STEP_HERE}</p>
                <ul className="mt-1 list-disc pl-4">
                  {missing.map((step) => {
                    const { name, state } = absenceOf(step, model, mode)!;
                    return (
                      <li key={step.id}>
                        <span className="text-foreground">{step.name}</span>: {name} exists only in the {state} state
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader>
            <CardTitle>Steps{steps.length > 0 && ` (${steps.length})`}</CardTitle>
            <CardDescription>
              {steps.length
                ? canEdit
                  ? "Put them in order with the arrows. Between two steps you say whether the second one waits for the first."
                  : "What happens in which order, over which interface."
                : canEdit
                  ? "None yet. Start with what happens first: choose the interface it goes over, or the application it happens in."
                  : "Nobody has added one yet."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <StepList
              flowId={flow.id}
              stages={allStages(model, steps, flow.id)}
              numbers={new Map(stages.flat().map(({ step, number }) => [step.id, number]))}
              choices={choices}
              observed={observed}
              mode={mode}
              onOrder={save}
            />
          </CardContent>
        </Card>

        <Card className="h-fit">
          <CardHeader>
            <CardTitle>What it touches</CardTitle>
            <CardDescription>Follows from the steps. {landscape}.</CardDescription>
          </CardHeader>
          <CardContent>
            {stages.length === 0 ? (
              <p className="text-sm text-muted-foreground">{missing.length ? NO_STEP_HERE : "Nothing yet. Applications, data objects and services outside appear here with the steps."}</p>
            ) : (
              <dl className="flex flex-col gap-3">
                <Fact label={`Applications (${summary.applicationIds.length})`}>{appLinks(summary.applicationIds)}</Fact>
                <Fact label="Data objects">
                  {summary.dataObjectIds.length ? (
                    <span className="flex flex-wrap gap-1 pt-0.5">
                      {summary.dataObjectIds.map((id) => (
                        <DataObjectBadge key={id} object={objects.get(id)!} />
                      ))}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">None recorded in the steps</span>
                  )}
                </Fact>
                {summary.classification && (
                  <Fact label="Highest classification">
                    <span className="flex flex-wrap gap-1 pt-0.5">
                      <ClassificationBadge value={summary.classification} />
                      {summary.personalData && <PersonalDataBadge />}
                    </span>
                  </Fact>
                )}
                <Fact label="Services outside (SaaS)">{summary.externalIds.length ? appLinks(summary.externalIds) : <span className="text-muted-foreground">None gets data from it</span>}</Fact>
                {summary.seen !== null && (
                  <Fact label="Observed">
                    Calls were seen for {summary.seen} of {pluralize(summary.calls, "step")} over an interface
                  </Fact>
                )}
              </dl>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
