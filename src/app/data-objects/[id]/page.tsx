import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ClassificationBadge, PersonalDataBadge } from "@/components/badges";
import { DataObjectHeaderActions } from "@/components/data-flows/data-object-actions";
import { DataObjectFlows } from "@/components/data-flows/data-object-flows";
import { DataObjectWay } from "@/components/flows/data-object-way";
import { waysModel } from "@/components/flows/ways";
import { RecordHistory } from "@/components/history/record-history";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { loadModel } from "@/lib/data/model";
import { applicationOptions } from "@/lib/data/options";
import { CLASSIFICATION_DESCRIPTIONS } from "@/lib/domain";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const model = await loadModel();
  return { title: model.dataObjects.find((o) => o.id === id)?.name ?? "Data object" };
}

export default async function DataObjectDetailPage({ params }: Props) {
  const { id } = await params;
  const model = await loadModel();
  const object = model.dataObjects.find((o) => o.id === id);
  if (!object) notFound();

  const links = model.interfaceDataObjects.filter((link) => link.dataObjectId === object.id);
  const interfaces = model.interfaces.filter((i) => links.some((link) => link.interfaceId === i.id));
  const involved = new Set([object.leadingApplicationId, ...interfaces.flatMap((i) => [i.sourceApplicationId, i.targetApplicationId, i.viaApplicationId])]);
  const leading = model.applications.find((a) => a.id === object.leadingApplicationId);
  const facts: [label: string, value: React.ReactNode][] = [
    ["Classification", `${object.classification} – ${CLASSIFICATION_DESCRIPTIONS[object.classification]}`],
    ["Personal data", object.personalData ? "Yes, data about people" : "No"],
    [
      "Leading application",
      leading ? (
        <Link href={`/applications/${leading.id}`} className="hover:text-primary hover:underline">
          {leading.name}
        </Link>
      ) : (
        <span className="text-muted-foreground">Not set. It holds the copy that counts when others differ.</span>
      ),
    ],
    ["Owner", object.owner ?? <span className="text-muted-foreground">Not set</span>],
  ];

  return (
    <>
      <PageHeader breadcrumb={{ href: "/data-objects", label: "Data objects" }} title={object.name} description={object.description} actions={<DataObjectHeaderActions object={object} applications={applicationOptions(model.applications)} carriers={links.length} steps={model.flowSteps.filter((step) => step.dataObjectId === object.id).length} />}>
        <div className="flex flex-wrap gap-1.5">
          <ClassificationBadge value={object.classification} />
          {object.personalData && <PersonalDataBadge />}
        </div>
      </PageHeader>
      <div className="mb-4">
        <DataObjectWay model={waysModel(model, object.id)} />
      </div>
      <div className="grid grid-cols-1 gap-4 [overflow-wrap:anywhere] xl:grid-cols-3">
        <div className="flex flex-col gap-4 xl:col-span-2">
          <DataObjectFlows
            object={object}
            interfaces={interfaces}
            links={links}
            applications={model.applications.filter((a) => involved.has(a.id)).map(({ id: appId, name, hostingModel, businessDomain, architectureState }) => ({ id: appId, name, hostingModel, businessDomain, architectureState }))}
          />
        </div>
        <Card className="h-fit">
          <CardHeader>
            <CardTitle>Details</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="flex flex-col gap-3">
              {facts.map(([label, value]) => (
                <div key={label} className="flex flex-col gap-0.5">
                  <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
                  <dd className="text-sm">{value}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      </div>
      <RecordHistory id={object.id} />
    </>
  );
}
