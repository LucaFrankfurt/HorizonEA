import type { Metadata } from "next";
import { PageHeader, SubNav } from "@/components/layout/page-header";
import { LifecycleTimeline, type LifecycleItem } from "@/components/technologies/lifecycle-timeline";
import { TECH_TABS } from "@/components/technologies/tabs";
import { usersOf } from "@/lib/data/dashboard";
import { loadModel } from "@/lib/data/model";
import { techLabel } from "@/lib/risk";

export const metadata: Metadata = { title: "Lifecycle timeline" };

export default async function TimelinePage() {
  const model = await loadModel();
  const users = usersOf(model);

  const items: LifecycleItem[] = [
    ...model.technologies.map((t) => ({
      id: t.id,
      kind: "Technology" as const,
      label: techLabel(t),
      sublabel: `${t.category} · ${t.standardizationStatus}`,
      category: t.category,
      start: t.releaseDate,
      eol: t.eolDate,
      extended: t.extendedSupportEndDate,
      inUse: users({ kind: "technology", id: t.id }).length > 0,
    })),
    ...model.applications.map((a) => ({
      id: a.id,
      kind: "Application" as const,
      label: a.name,
      sublabel: `${a.businessDomain} · ${a.lifecycleStatus}`,
      start: a.goLiveDate,
      eol: a.plannedEolDate,
      extended: null,
      inUse: a.lifecycleStatus !== "Retired",
      lifecycleStatus: a.lifecycleStatus,
    })),
    ...model.assets.map((a) => ({
      id: a.id,
      kind: "Asset" as const,
      label: a.name,
      sublabel: `${a.assetType} · ${a.environment}`,
      start: null,
      eol: a.eolDate,
      extended: null,
      inUse: users({ kind: "asset", id: a.id }).length > 0,
    })),
  ];

  return (
    <>
      <PageHeader
        title="Technologies & EOL"
        description="Chronological lifecycle view of technologies, applications and infrastructure with EOL warning thresholds."
      >
        <SubNav items={TECH_TABS} active="/technologies/timeline" />
      </PageHeader>
      <LifecycleTimeline items={items} today={model.today} />
    </>
  );
}
