import type { Metadata } from "next";
import { InterfacesTable, type InterfaceTableRow } from "@/components/data-flows/interfaces-table";
import { FLOW_TABS } from "@/components/data-flows/tabs";
import { PageHeader, SubNav } from "@/components/layout/page-header";
import { pagePrincipal } from "@/lib/auth/page";
import { carriedObjects } from "@/lib/data-flows";
import { loadComparison } from "@/lib/data/flows";
import { loadModel } from "@/lib/data/model";
import { applicationOptions } from "@/lib/data/options";

export const metadata: Metadata = { title: "Interfaces" };

export default async function InterfacesPage() {
  const model = await loadModel();
  const { interfaces: evidence } = await loadComparison(model, await pagePrincipal());
  const applications = new Map(model.applications.map((a) => [a.id, a]));
  const carried = carriedObjects(model);
  const rows: InterfaceTableRow[] = model.interfaces.map((i) => {
    const { status, calls } = evidence.get(i.id)!;
    const [source, target] = [i.sourceApplicationId, i.targetApplicationId].map((id) => applications.get(id)!);
    return { ...i, sourceName: source.name, targetName: target.name, endStates: [source.architectureState, target.architectureState], objects: carried.get(i.id) ?? [], status, calls };
  });
  return (
    <>
      <PageHeader title="Data flows" description="Which application exchanges what with which other one, and whether the calls really happen.">
        <SubNav items={FLOW_TABS} active="/interfaces" />
      </PageHeader>
      <InterfacesTable rows={rows} applications={applicationOptions(model.applications)} dataObjects={model.dataObjects.map((o) => o.name)} />
    </>
  );
}
