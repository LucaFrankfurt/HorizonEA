import type { Metadata } from "next";
import { FLOW_TABS } from "@/components/data-flows/tabs";
import { FlowsView } from "@/components/flows/flows-view";
import { PageHeader, SubNav } from "@/components/layout/page-header";
import { pagePrincipal } from "@/lib/auth/page";
import { flowLandscape, loadObserved } from "@/lib/data/flows";
import { loadModel } from "@/lib/data/model";

export const metadata: Metadata = { title: "Flows" };

export default async function FlowsPage() {
  const model = await loadModel();
  const { flows, flowSteps } = model;
  const used = new Set(flowSteps.map((step) => step.interfaceId));
  return (
    <>
      <PageHeader title="Data flows" description="How data moves from beginning to end: named flows with their steps, and the way each data object takes.">
        <SubNav items={FLOW_TABS} active="/flows" />
      </PageHeader>
      <FlowsView model={{ ...flowLandscape(model), flows, flowSteps }} observed={await loadObserved(model, await pagePrincipal(), used)} />
    </>
  );
}
