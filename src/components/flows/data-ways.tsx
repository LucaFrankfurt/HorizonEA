"use client";

import { EmptyState } from "@/components/layout/page-header";
import { useViewMode } from "@/components/layout/view-mode";
import { landscapeIn, type FlowLandscape } from "@/lib/flow-view";
import { wayOf } from "@/lib/flows";
import type { DataObject } from "@/lib/db/schema";
import { WayDiagram } from "./way-diagram";

/** The ways of all data objects. Stub: replaced by the part that builds the diagrams. */
export function DataWays({ model }: { model: FlowLandscape & { dataObjects: Pick<DataObject, "id" | "leadingApplicationId">[] } }) {
  const { mode } = useViewMode();
  if (!model.dataObjects.length) return <EmptyState title="No data objects yet" description="Once an interface carries one, its way through the applications appears here." />;
  const applications = Object.fromEntries(model.applications.map((a) => [a.id, { name: a.name, external: a.hostingModel === "SaaS" }]));
  return (
    <div className="flex flex-col gap-2 rounded-xl border bg-card p-5 text-sm">
      {model.dataObjects.map((object) => (
        <WayDiagram key={object.id} way={wayOf(landscapeIn(model, mode), object.id)} object={object} applications={applications} interfaces={Object.fromEntries(model.interfaces.map((i) => [i.id, i.name]))} />
      ))}
    </div>
  );
}
