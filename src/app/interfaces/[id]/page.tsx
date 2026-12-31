import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DataObjectBadge, ObservedBadge, StateBadge } from "@/components/badges";
import { EvidenceCard } from "@/components/data-flows/evidence-card";
import { AddDataObject, EditDataObjectLink, InterfaceHeaderActions } from "@/components/data-flows/interface-actions";
import { RuntimeCard } from "@/components/data-flows/runtime-card";
import { FlowsThrough } from "@/components/flows/flows-through";
import { RecordHistory } from "@/components/history/record-history";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { pagePrincipal } from "@/lib/auth/page";
import { hasRole } from "@/lib/auth/principal";
import { carriedObjects, type CarriedObject } from "@/lib/data-flows";
import { loadComparison, loadDeployments } from "@/lib/data/flows";
import { loadModel } from "@/lib/data/model";
import { applicationOptions } from "@/lib/data/options";
import { flowsThrough } from "@/lib/flows";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const model = await loadModel();
  return { title: model.interfaces.find((i) => i.id === id)?.name ?? "Interface" };
}

export default async function InterfaceDetailPage({ params }: Props) {
  const { id } = await params;
  const model = await loadModel();
  const iface = model.interfaces.find((i) => i.id === id);
  if (!iface) notFound();

  const applications = new Map(model.applications.map((a) => [a.id, a]));
  const nameOf = (applicationId: string) => applications.get(applicationId)!.name;
  const ends = { source: nameOf(iface.sourceApplicationId), target: nameOf(iface.targetApplicationId) };
  const carried = carriedObjects(model).get(iface.id) ?? [];
  const links = new Map(model.interfaceDataObjects.map((link) => [link.id, link]));
  const viewer = await pagePrincipal();
  const canEdit = hasRole(viewer, "editor");
  const evidence = (await loadComparison(model, viewer)).interfaces.get(iface.id)!;
  const deployments = (await loadDeployments(model)).filter((d) => d.applicationId === iface.sourceApplicationId || d.applicationId === iface.targetApplicationId);
  const involved = [iface.sourceApplicationId, iface.targetApplicationId, iface.viaApplicationId, ...deployments.map((d) => d.entryApplicationId)].flatMap((applicationId) => (applicationId ? [applications.get(applicationId)!] : []));
  // The reader of a database opens the connection, not its owner.
  const callerId = iface.integrationPattern === "Database Integration" ? iface.targetApplicationId : iface.sourceApplicationId;
  const places = new Set(deployments.map((d) => d.assetId));

  const flows = flowsThrough(model, { interfaceId: iface.id });

  const appLink = (applicationId: string) => (
    <Link href={`/applications/${applicationId}`} className="font-medium text-foreground hover:text-primary hover:underline">
      {nameOf(applicationId)}
    </Link>
  );
  /** "Billing gets Invoice from ERP". */
  const sentence = (object: CarriedObject) => {
    const badge = <DataObjectBadge object={object} />;
    if (object.direction === "Both ways") {
      return (
        <>
          {appLink(iface.sourceApplicationId)} and {appLink(iface.targetApplicationId)} exchange {badge}
        </>
      );
    }
    const back = object.direction === "Target to source";
    return (
      <>
        {appLink(back ? iface.sourceApplicationId : iface.targetApplicationId)} gets {badge} from {appLink(back ? iface.targetApplicationId : iface.sourceApplicationId)}
      </>
    );
  };
  const facts: [label: string, value: React.ReactNode][] = [
    ["Source (caller or sender)", appLink(iface.sourceApplicationId)],
    ["Target (called or receiver)", appLink(iface.targetApplicationId)],
    ["Integration pattern", iface.integrationPattern],
    ["Protocol", iface.protocol],
    ["Passed on by", iface.viaApplicationId && appLink(iface.viaApplicationId)],
    ["Direction", iface.direction],
    // Shown with the data objects as long as there are none.
    ["Data in words", carried.length > 0 && iface.dataFlow],
    ["Description", iface.description && <span className="whitespace-pre-wrap">{iface.description}</span>],
  ];

  return (
    <>
      <PageHeader
        breadcrumb={{ href: "/interfaces", label: "Interfaces" }}
        title={iface.name}
        description={
          <>
            {appLink(iface.sourceApplicationId)} {iface.direction === "Bidirectional" ? "↔" : "→"} {appLink(iface.targetApplicationId)}
          </>
        }
        actions={<InterfaceHeaderActions iface={iface} applications={applicationOptions(model.applications)} steps={flows.flatMap(({ steps }) => steps).length} />}
      >
        <div className="flex flex-wrap gap-1.5">
          <StateBadge value={iface.architectureState} />
          <Badge dot={false}>{iface.integrationPattern}</Badge>
          <ObservedBadge status={evidence.status} calls={evidence.calls} />
        </div>
      </PageHeader>

      <div className="grid grid-cols-1 gap-4 [overflow-wrap:anywhere] xl:grid-cols-3">
        <div className="flex flex-col gap-4 xl:col-span-2">
          <Card>
            <CardHeader className="flex-row flex-wrap items-center justify-between">
              <div className="flex flex-col gap-1">
                <CardTitle>What flows</CardTitle>
                <CardDescription>The business information this interface carries, in the direction of the data.</CardDescription>
              </div>
              <AddDataObject
                interfaceId={iface.id}
                ends={ends}
                options={model.dataObjects.filter((o) => !carried.some((c) => c.id === o.id)).map((o) => ({ value: o.id, label: `${o.name} · ${o.classification}` }))}
              />
            </CardHeader>
            <CardContent>
              {carried.length > 0 ? (
                <ul className="flex flex-col divide-y">
                  {carried.map((object) => {
                    const link = links.get(object.linkId)!;
                    return (
                      <li key={link.id} className="flex items-center gap-2 py-2 first:pt-0 last:pb-0">
                        <div className="min-w-0 flex-1 text-sm text-muted-foreground">
                          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1">{sentence(object)}</p>
                          {link.notes && <p className="mt-0.5 text-xs">{link.notes}</p>}
                        </div>
                        <span className="flex shrink-0">
                          <EditDataObjectLink link={link} name={object.name} ends={ends} />
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No data objects yet.
                  {iface.dataFlow && (
                    <>
                      {" "}
                      In words it says: <span className="text-foreground">{iface.dataFlow}</span>.
                    </>
                  )}
                  {canEdit &&
                    (iface.dataFlow ? (
                      <>
                        {" "}
                        Add these as data objects to see how confidential they are and who else has them. For several interfaces at once, use the{" "}
                        <Link href="/data-objects#suggestions" className="text-primary underline underline-offset-4">
                          suggestions
                        </Link>
                        .
                      </>
                    ) : (
                      " Add what goes over this interface, e.g. Customer or Invoice, to see how confidential it is and who else has it."
                    ))}
                </p>
              )}
            </CardContent>
          </Card>

          <FlowsThrough parts={flows} noun="interface" />

          <RuntimeCard
            iface={iface}
            applications={Object.fromEntries(involved.map((a) => [a.id, { name: a.name, external: a.hostingModel === "SaaS" }]))}
            assets={Object.fromEntries(model.assets.filter((a) => places.has(a.id)).map((a) => [a.id, { name: a.name, location: a.location }]))}
            deployments={deployments}
          />

          <EvidenceCard iface={iface} evidence={evidence} caller={applications.get(callerId)!} />
        </div>

        <Card className="h-fit">
          <CardHeader>
            <CardTitle>Details</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="flex flex-col gap-3">
              {facts
                .filter(([, value]) => value)
                .map(([label, value]) => (
                  <div key={label} className="flex flex-col gap-0.5">
                    <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
                    <dd className="text-sm">{value}</dd>
                  </div>
                ))}
            </dl>
          </CardContent>
        </Card>
      </div>
      <RecordHistory id={iface.id} />
    </>
  );
}
