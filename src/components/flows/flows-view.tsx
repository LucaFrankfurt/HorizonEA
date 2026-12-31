"use client";

import { ListOrdered, Waypoints } from "lucide-react";
import { useMemo } from "react";
import { CsvButton, FilterSelect, SearchInput } from "@/components/data-table-tools";
import { useHasRole } from "@/components/layout/access";
import { EmptyState } from "@/components/layout/page-header";
import { useViewMode } from "@/components/layout/view-mode";
import { Card } from "@/components/ui/card";
import { setUrlParams, useSearchString, useUrlFlag, useUrlState } from "@/components/url-state";
import type { DataObject, Flow, FlowStep } from "@/lib/db/schema";
import { DATA_CLASSIFICATIONS } from "@/lib/domain";
import { summaryOf, type FlowLandscape } from "@/lib/flow-view";
import type { InterfaceStatus } from "@/lib/observed";
import { cn } from "@/lib/utils";
import { DataWays } from "./data-ways";
import { NewFlowButton } from "./flow-actions";
import { FlowCard } from "./flow-card";

export interface FlowsModel extends FlowLandscape {
  dataObjects: (FlowLandscape["dataObjects"][number] & Pick<DataObject, "leadingApplicationId">)[];
  flows: Flow[];
  flowSteps: FlowStep[];
}

const VIEWS = {
  named: { label: "Named flows", icon: ListOrdered, about: "What runs from beginning to end, step by step." },
  ways: { label: "Ways of the data objects", icon: Waypoints, about: "Where each data object comes from, what it goes through and who gets it. Drawn from the interfaces." },
};
type ViewName = keyof typeof VIEWS;
const NAMES = Object.keys(VIEWS) as ViewName[];

const byName = (a: string, b: string) => a.localeCompare(b);

function NamedFlows({ model, observed }: { model: FlowsModel; observed: Record<string, InterfaceStatus> }) {
  const { mode } = useViewMode();
  const [q, setQ] = useUrlState("q");
  const [application, setApplication] = useUrlState("application");
  const [object, setObject] = useUrlState("data");
  const [classification, setClassification] = useUrlState("classification");
  const [personal, setPersonal] = useUrlFlag("personal");
  const [outside, setOutside] = useUrlFlag("outside");
  const names = useMemo(() => new Map([...model.applications, ...model.dataObjects, ...model.interfaces].map(({ id, name }) => [id, name])), [model]);
  const rows = useMemo(
    () =>
      model.flows.map((flow) => {
        const summary = summaryOf(model, flow.id, mode, observed);
        const steps = summary.stages.flat();
        const applications = summary.applicationIds.map((id) => names.get(id)!);
        const objects = summary.dataObjectIds.map((id) => names.get(id)!);
        const text = [flow.name, flow.description, flow.trigger, flow.owner, ...applications, ...objects, ...steps.flatMap(({ step }) => [step.name, names.get(step.interfaceId ?? "")])].join(" ").toLowerCase();
        return { flow, summary, applications, objects, text };
      }),
    [model, mode, observed, names],
  );
  const filtered = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return rows.filter(
      ({ summary, applications, objects, text }) =>
        words.every((word) => text.includes(word)) &&
        (!application || applications.includes(application)) &&
        (!object || objects.includes(object)) &&
        (!classification || summary.classification === classification) &&
        (!personal || summary.personalData) &&
        (!outside || summary.externalIds.length > 0),
    );
  }, [rows, q, application, object, classification, personal, outside]);
  const choices = (key: "applications" | "objects") => [...new Set(rows.flatMap((row) => row[key]))].sort(byName);
  const flags: [label: string, value: boolean, set: (value: boolean) => void][] = [
    ["Personal data only", personal, setPersonal],
    ["Only what goes outside", outside, setOutside],
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SearchInput value={q} onChange={setQ} placeholder="Search flows and steps…" />
        {flags.map(([label, value, set]) => (
          <label key={label} className="flex shrink-0 items-center gap-2 text-sm text-muted-foreground">
            <input type="checkbox" checked={value} onChange={(e) => set(e.target.checked)} className="size-4 accent-[var(--primary)]" />
            {label}
          </label>
        ))}
        <div className="ml-auto flex gap-2">
          <CsvButton
            name="flows"
            rows={filtered.map(({ flow, summary, applications, objects }) => ({
              id: flow.id,
              name: flow.name,
              trigger: flow.trigger,
              owner: flow.owner,
              description: flow.description,
              steps: summary.stages.flat().length,
              applications: applications.join(" → "),
              dataObjects: objects.join(", "),
              classification: summary.classification,
              personalData: summary.personalData ? "yes" : "no",
              outside: summary.externalIds.map((id) => names.get(id)).join(", "),
            }))}
          />
          <NewFlowButton />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:[&>select]:max-w-56">
        <FilterSelect label="Applications" value={application} onChange={setApplication} options={choices("applications")} />
        <FilterSelect label="Data objects" value={object} onChange={setObject} options={choices("objects")} />
        <FilterSelect label="Classifications" value={classification} onChange={setClassification} options={DATA_CLASSIFICATIONS} />
      </div>
      {filtered.length === 0 ? (
        <EmptyState title="No flows match" description="Adjust the filters or the architecture state switcher." />
      ) : (
        <ul className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {filtered.map(({ flow, summary }) => (
            <li key={flow.id}>
              <FlowCard flow={flow} summary={summary} nameOf={(id) => names.get(id)!} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Named flows and the ways of the data objects. Without a named flow the ways come first, because they need nothing to be entered. */
export function FlowsView({ model, observed }: { model: FlowsModel; observed: Record<string, InterfaceStatus> }) {
  const canEdit = useHasRole("editor");
  const search = useSearchString();
  const [view] = useUrlState<ViewName>("view", "named", NAMES);
  if (!model.flows.length) {
    return (
      <div className="flex flex-col gap-6">
        <Card className="flex flex-col items-start gap-3 p-5 md:flex-row md:items-center md:justify-between md:gap-6">
          <p className="max-w-4xl text-sm text-muted-foreground">
            <span className="font-medium text-foreground">Named flows</span> show what runs from beginning to end over several applications, for example “Customer books an appointment”: what happens step by step, over which interface and with which
            data. {canEdit ? "Give one a name, then add its steps." : "There is none yet."}
          </p>
          <NewFlowButton />
        </Card>
        <section aria-labelledby="ways" className="flex flex-col gap-3">
          <div>
            <h2 id="ways" className="text-base font-semibold">
              {VIEWS.ways.label}
            </h2>
            <p className="text-sm text-muted-foreground">{VIEWS.ways.about}</p>
          </div>
          <DataWays model={model} />
        </section>
      </div>
    );
  }
  // Each view has its own filters. Those of the other one would hide something without a word.
  const choose = (next: ViewName) => setUrlParams({ ...Object.fromEntries([...new URLSearchParams(search).keys()].filter((key) => key !== "mode").map((key) => [key, null])), view: next === "named" ? null : next });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <div role="radiogroup" aria-label="What to show" className="inline-flex max-w-full rounded-lg border bg-muted p-0.5">
          {NAMES.map((name) => {
            const { label, icon: Icon } = VIEWS[name];
            return (
              <button
                key={name}
                role="radio"
                aria-checked={name === view}
                onClick={() => choose(name)}
                className={cn("inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors", name === view ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                <Icon className="hidden size-4 sm:block" aria-hidden />
                {label}
              </button>
            );
          })}
        </div>
        <p className="text-sm text-muted-foreground">{VIEWS[view].about}</p>
      </div>
      {view === "named" ? <NamedFlows model={model} observed={observed} /> : <DataWays model={model} />}
    </div>
  );
}
