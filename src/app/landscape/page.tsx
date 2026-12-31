import type { Metadata } from "next";
import { landscapeData } from "@/components/landscape/data";
import { LandscapeMap } from "@/components/landscape/landscape-map";
import { PageHeader } from "@/components/layout/page-header";
import { loadDeployments } from "@/lib/data/flows";
import { loadModel } from "@/lib/data/model";

export const metadata: Metadata = { title: "Landscape Map" };

export default async function LandscapePage() {
  const model = await loadModel();
  return (
    <>
      <PageHeader title="Landscape map" description="How your applications work together: who depends on whom, which data goes where, and where they run." />
      <LandscapeMap data={landscapeData(model, await loadDeployments(model))} />
    </>
  );
}
