import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { FlowHeaderActions } from "@/components/flows/flow-actions";
import { FlowDetails } from "@/components/flows/flow-details";
import { RecordHistory } from "@/components/history/record-history";
import { PageHeader } from "@/components/layout/page-header";
import { pagePrincipal } from "@/lib/auth/page";
import { flowLandscape, loadObserved } from "@/lib/data/flows";
import { loadModel } from "@/lib/data/model";
import { applicationOptions, interfaceOptions } from "@/lib/data/options";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const model = await loadModel();
  return { title: model.flows.find((flow) => flow.id === id)?.name ?? "Flow" };
}

export default async function FlowDetailPage({ params }: Props) {
  const { id } = await params;
  const model = await loadModel();
  const flow = model.flows.find((f) => f.id === id);
  if (!flow) notFound();

  const steps = model.flowSteps.filter((step) => step.flowId === flow.id);
  const facts = [
    ["Starts with", flow.trigger],
    ["Owner", flow.owner],
  ].filter(([, value]) => value);
  return (
    <>
      <PageHeader breadcrumb={{ href: "/flows", label: "Flows" }} title={flow.name} description={flow.description && <span className="whitespace-pre-wrap">{flow.description}</span>} actions={<FlowHeaderActions flow={flow} steps={steps.length} />}>
        {facts.length > 0 && (
          <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm [overflow-wrap:anywhere]">
            {facts.map(([label, value]) => (
              <div key={label} className="flex gap-1.5">
                <dt className="shrink-0 text-muted-foreground">{label}:</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </PageHeader>
      <FlowDetails
        flow={flow}
        steps={steps}
        choices={{ model: flowLandscape(model), interfaces: interfaceOptions(model.interfaces, model.applications), applications: applicationOptions(model.applications) }}
        observed={await loadObserved(model, await pagePrincipal(), new Set(steps.map((step) => step.interfaceId)))}
      />
      <RecordHistory id={flow.id} />
    </>
  );
}
