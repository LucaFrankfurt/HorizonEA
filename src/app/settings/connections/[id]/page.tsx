import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CallsCard } from "@/components/connections/calls-card";
import { ManageConnection, ReadButton } from "@/components/connections/connection-actions";
import { ConnectionReview } from "@/components/connections/connection-review";
import { KIND_LABELS } from "@/components/connections/labels";
import { Problems } from "@/components/connections/notice";
import { EmptyState, PageHeader } from "@/components/layout/page-header";
import { ApiError } from "@/lib/api/errors";
import { pagePrincipal } from "@/lib/auth/page";
import { hasRole } from "@/lib/auth/principal";
import { undocumentedCalls } from "@/lib/connections/call-decisions";
import { connectionDetails } from "@/lib/connections/sync";
import { loadModel } from "@/lib/data/model";
import { formatTimestamp } from "@/lib/dates";
import { getDb } from "@/lib/db/client";

export const metadata: Metadata = { title: "Connection" };

const BREADCRUMB = { href: "/settings/connections", label: "Connections" };

async function load(id: string) {
  try {
    return await connectionDetails(await getDb(), id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
}

export default async function ConnectionPage({ params }: { params: Promise<{ id: string }> }) {
  const viewer = await pagePrincipal();
  if (!hasRole(viewer, "editor")) {
    return (
      <>
        <PageHeader title="Connection" breadcrumb={BREADCRUMB} />
        <EmptyState title="Only editors can open this page" description={`You are signed in as ${viewer.name} with the role "${viewer.role}".`} />
      </>
    );
  }
  const details = await load((await params).id);
  const { connection, items } = details;
  const { applications, assets, today } = await loadModel();
  const facts = [
    KIND_LABELS[connection.kind],
    connection.kind === "github" ? connection.repositories.join(", ") : connection.url,
    connection.lastReadAt && `last read ${formatTimestamp(connection.lastReadAt)}`,
    connection.readAddresses && "also reads addresses",
    connection.automatic && (connection.kind === "grafana" ? "reads every day" : "reads every day and applies the changes"),
  ];
  // Only these know who calls whom. Others would only show that there is nothing.
  const calls = connection.kind === "grafana" || connection.readAddresses ? await undocumentedCalls(await getDb(), connection.id) : null;

  return (
    <>
      <PageHeader
        breadcrumb={BREADCRUMB}
        title={connection.name}
        description={<span className="[overflow-wrap:anywhere]">{facts.filter(Boolean).join(" · ")}</span>}
        actions={
          <>
            <ReadButton id={connection.id} />
            {hasRole(viewer, "admin") && <ManageConnection connection={connection} />}
          </>
        }
      />
      <div className="flex flex-col gap-4">
        <Problems connection={connection} />
        {items.length > 0 ? (
          <ConnectionReview
            details={details}
            records={{ application: applications.map(({ id, name }) => ({ id, name })), asset: assets.map(({ id, name }) => ({ id, name })) }}
            domains={[...new Set(applications.map((application) => application.businessDomain))]}
            today={today}
          >
            {calls && <CallsCard connectionId={connection.id} view={calls} hasLinks={items.some((item) => item.decision === "linked")} />}
          </ConnectionReview>
        ) : (
          <EmptyState
            title={connection.lastReadAt ? "The source lists nothing" : "Nothing has been read yet"}
            description={connection.lastReadAt ? "Check whether the token may see what you expect here." : "“Read now” asks the source what it has. Nothing in your landscape changes: you decide afterwards what belongs to which application."}
          />
        )}
      </div>
    </>
  );
}
