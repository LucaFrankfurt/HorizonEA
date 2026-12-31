"use client";

import { ReactFlowProvider } from "@xyflow/react";
import { AppWindow, FileText, Server } from "lucide-react";
import { useSyncExternalStore } from "react";
import { setUrlParams, useUrlState } from "@/components/url-state";
import { cn } from "@/lib/utils";
import { ApplicationsView } from "./applications-view";
import { useSelection } from "./canvas";
import type { LandscapeData } from "./data";
import { LogicalView } from "./logical-view";
import { PhysicalView } from "./physical-view";

const VIEWS = {
  applications: { label: "Applications", icon: AppWindow, about: "Who depends on whom: one line per interface.", View: ApplicationsView },
  logical: { label: "Logical", icon: FileText, about: "Which data goes where, whatever server or protocol it takes.", View: LogicalView },
  physical: { label: "Physical", icon: Server, about: "Where the applications run, and which way the calls take there.", View: PhysicalView },
};
type ViewName = keyof typeof VIEWS;
const NAMES = Object.keys(VIEWS) as ViewName[];

const noopSubscribe = () => () => {};

export function LandscapeMap({ data }: { data: LandscapeData }) {
  // React Flow measures the DOM and follows the resolved theme – render it on the client only.
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const [name] = useUrlState<ViewName>("view", "applications", NAMES);
  const [selection] = useSelection();
  const { about, View } = VIEWS[name];
  // An application is the same in every view. A selected line only exists in its own.
  const choose = (next: ViewName) => setUrlParams({ view: next === "applications" ? null : next, ...(selection?.type === "app" ? {} : { selected: null }) });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <div role="radiogroup" aria-label="What the map shows" className="inline-flex rounded-lg border bg-muted p-0.5">
          {NAMES.map((value) => {
            const { label, icon: Icon } = VIEWS[value];
            return (
              <button
                key={value}
                role="radio"
                aria-checked={value === name}
                onClick={() => choose(value)}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                  value === name ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="hidden size-4 sm:block" aria-hidden />
                {label}
              </button>
            );
          })}
        </div>
        <p className="text-sm text-muted-foreground">{about}</p>
      </div>
      {mounted ? (
        <ReactFlowProvider key={name}>
          <View data={data} />
        </ReactFlowProvider>
      ) : (
        <div className="h-[calc(100dvh-19rem)] min-h-[520px] animate-pulse rounded-xl border bg-muted/40" />
      )}
    </div>
  );
}
