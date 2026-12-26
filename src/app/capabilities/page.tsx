import type { Metadata } from "next";
import { CapabilityMap } from "@/components/capabilities/capability-map";
import { PageHeader } from "@/components/layout/page-header";
import { loadModel, riskRecord } from "@/lib/data/model";
import { capabilityOptions } from "@/lib/data/options";

export const metadata: Metadata = { title: "Capabilities" };

export default async function CapabilitiesPage() {
  const model = await loadModel();
  const { capabilities, applicationCapabilities, applications } = model;
  return (
    <>
      <PageHeader title="Capabilities" description="What the business does, and which applications support it. Colours show the highest risk among them." />
      <CapabilityMap model={{ capabilities, applicationCapabilities, applications }} risks={riskRecord(model)} parents={capabilityOptions(capabilities)} />
    </>
  );
}
