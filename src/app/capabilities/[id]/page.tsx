import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CriticalityBadge, LifecycleBadge, RiskBadge, StateBadge } from "@/components/badges";
import { AddSupportButton, CapabilityHeaderActions, NewCapabilityButton, SupportActions } from "@/components/capabilities/capability-actions";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { capabilityPath, wouldCycle } from "@/lib/capabilities";
import { loadModel } from "@/lib/data/model";
import { applicationOptions, capabilityOptions } from "@/lib/data/options";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return { title: (await loadModel()).capabilities.find((c) => c.id === id)?.name ?? "Capability" };
}

export default async function CapabilityPage({ params }: Props) {
  const { id } = await params;
  const model = await loadModel();
  const { capabilities } = model;
  const capability = capabilities.find((c) => c.id === id);
  if (!capability) notFound();

  const path = capabilityPath(capabilities, id).slice(0, -1);
  const children = capabilities.filter((c) => c.parentId === id);
  const applications = new Map(model.applications.map((a) => [a.id, a]));
  const links = model.applicationCapabilities.filter((l) => l.capabilityId === id).sort((a, b) => applications.get(a.applicationId)!.name.localeCompare(applications.get(b.applicationId)!.name));
  const linked = new Set(links.map((l) => l.applicationId));

  return (
    <>
      <PageHeader
        breadcrumb={{ href: "/capabilities", label: "Capabilities" }}
        title={capability.name}
        description={capability.description}
        actions={<CapabilityHeaderActions capability={capability} parents={capabilityOptions(capabilities).filter((o) => !wouldCycle(capabilities, id, o.value))} />}
      >
        {path.length > 0 && (
          <nav aria-label="Part of" className="flex flex-wrap gap-1.5 text-sm text-muted-foreground">
            Part of
            {path.map((parent, i) => (
              <span key={parent.id} className="flex gap-1.5">
                {i > 0 && <span aria-hidden>›</span>}
                <Link href={`/capabilities/${parent.id}`} className="text-foreground hover:text-primary hover:underline">
                  {parent.name}
                </Link>
              </span>
            ))}
          </nav>
        )}
      </PageHeader>

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Supporting applications</CardTitle>
            <AddSupportButton capabilityId={id} options={applicationOptions(model.applications.filter((a) => !linked.has(a.id)))} />
          </CardHeader>
          <CardContent className="px-0">
            {links.length === 0 ? (
              <p className="px-5 text-sm text-muted-foreground">No application supports this capability directly.</p>
            ) : (
              <Table>
                <THead>
                  <TR className="hover:bg-transparent">
                    <TH className="pl-5">Application</TH>
                    <TH>Support</TH>
                    <TH className="hidden sm:table-cell">State</TH>
                    <TH className="hidden md:table-cell">Criticality</TH>
                    <TH>Risk</TH>
                    <TH>
                      <span className="sr-only">Actions</span>
                    </TH>
                  </TR>
                </THead>
                <TBody>
                  {links.map((link) => {
                    const app = applications.get(link.applicationId)!;
                    return (
                      <TR key={link.id}>
                        <TD className="pl-5">
                          <Link href={`/applications/${app.id}`} className="font-medium hover:text-primary hover:underline">
                            {app.name}
                          </Link>
                          {link.notes && <p className="text-xs text-muted-foreground">{link.notes}</p>}
                        </TD>
                        <TD>{link.supportLevel}</TD>
                        <TD className="hidden sm:table-cell">
                          <span className="flex flex-wrap gap-1">
                            <LifecycleBadge value={app.lifecycleStatus} />
                            <StateBadge value={app.architectureState} />
                          </span>
                        </TD>
                        <TD className="hidden md:table-cell">
                          <CriticalityBadge value={app.criticality} />
                        </TD>
                        <TD>
                          <RiskBadge level={model.risks.get(app.id)!.level} />
                        </TD>
                        <TD className="text-right">
                          <SupportActions link={link} name={app.name} />
                        </TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Made up of</CardTitle>
            <NewCapabilityButton parents={capabilityOptions(capabilities)} parentId={id} label="Capability" size="sm" />
          </CardHeader>
          <CardContent>
            {children.length === 0 ? (
              <p className="text-sm text-muted-foreground">Not broken down any further.</p>
            ) : (
              <ul className="flex flex-col divide-y text-sm">
                {children.map((child) => (
                  <li key={child.id} className="py-2">
                    <Link href={`/capabilities/${child.id}`} className="font-medium hover:text-primary hover:underline">
                      {child.name}
                    </Link>
                    {child.description && <p className="text-xs text-muted-foreground">{child.description}</p>}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
