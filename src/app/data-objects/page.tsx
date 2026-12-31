import type { Metadata } from "next";
import { DataObjectsTable, type DataObjectRow } from "@/components/data-flows/data-objects-table";
import { SuggestionsCard } from "@/components/data-flows/suggestions-card";
import { FLOW_TABS } from "@/components/data-flows/tabs";
import { PageHeader, SubNav } from "@/components/layout/page-header";
import { holdersOf, suggestDataObjects } from "@/lib/data-flows";
import { loadModel } from "@/lib/data/model";
import { applicationOptions } from "@/lib/data/options";
import { VIEW_MODES, visibleInMode, type ViewMode } from "@/lib/delta";

export const metadata: Metadata = { title: "Data objects" };

export default async function DataObjectsPage() {
  const model = await loadModel();
  const applications = new Map(model.applications.map((a) => [a.id, a]));
  const inMode = VIEW_MODES.map(({ value }) => ({
    value,
    applications: model.applications.filter((a) => visibleInMode(a.architectureState, value)),
    interfaces: model.interfaces.filter((i) => visibleInMode(i.architectureState, value)),
  }));
  const rows: DataObjectRow[] = model.dataObjects.map((object) => {
    const links = model.interfaceDataObjects.filter((link) => link.dataObjectId === object.id);
    const counts = inMode.map(({ value, applications: here, interfaces }) => {
      const carriers = interfaces.filter((i) => links.some((link) => link.interfaceId === i.id));
      return [value, { applications: holdersOf({ applications: here, interfaces: carriers, interfaceDataObjects: links, dataObjects: [object] }, object.id).length, interfaces: carriers.length }];
    });
    const leading = applications.get(object.leadingApplicationId ?? "");
    return { ...object, leadingName: leading?.name ?? null, leadingState: leading?.architectureState ?? null, counts: Object.fromEntries(counts) as Record<ViewMode, DataObjectRow["counts"][ViewMode]> };
  });
  const suggestions = suggestDataObjects(model);
  return (
    <>
      <PageHeader title="Data flows" description="The information your business works with: how confidential it is and which applications have it.">
        <SubNav items={FLOW_TABS} active="/data-objects" />
      </PageHeader>
      <DataObjectsTable rows={rows} applications={applicationOptions(model.applications)} hasSuggestions={suggestions.length > 0} />
      <SuggestionsCard suggestions={suggestions} />
    </>
  );
}
