import type { Metadata } from "next";
import Link from "next/link";
import { AddConnection, ManageConnection } from "@/components/connections/connection-actions";
import { KIND_LABELS } from "@/components/connections/labels";
import { Notice, Problems } from "@/components/connections/notice";
import { EmptyState, PageHeader } from "@/components/layout/page-header";
import { SettingsNav } from "@/components/settings/settings-nav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { pagePrincipal } from "@/lib/auth/page";
import { hasRole } from "@/lib/auth/principal";
import { listConnections, type ConnectionView } from "@/lib/connections/store";
import { formatTimestamp } from "@/lib/dates";
import { getDb } from "@/lib/db/client";
import type { Tone } from "@/lib/risk";
import { encryptionProblem } from "@/lib/secret-box";

export const metadata: Metadata = { title: "Connections" };

const PATH = "/settings/connections";
const COUNTS: { state: keyof ConnectionView["items"]; label: string; tone: Tone }[] = [
  { state: "new", label: "to decide", tone: "blue" },
  { state: "linked", label: "linked", tone: "green" },
  { state: "ignored", label: "ignored", tone: "gray" },
  { state: "missing", label: "no longer at the source", tone: "amber" },
];

function ConnectionCard({ connection, canManage }: { connection: ConnectionView; canManage: boolean }) {
  const { id, name, kind, url, repositories, automatic, lastReadAt, problems, items } = connection;
  const counts = COUNTS.filter(({ state }) => items[state] > 0);
  return (
    <Card>
      <CardHeader className="gap-3 last:pb-5 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 flex-col gap-1.5">
          <CardTitle className="flex flex-wrap items-center gap-2 leading-snug">
            <Link href={`${PATH}/${id}`} className="min-w-0 underline-offset-4 [overflow-wrap:anywhere] hover:underline">
              {name}
            </Link>
            <Badge dot={false}>{KIND_LABELS[kind]}</Badge>
            {automatic && <Badge tone="green">Every day</Badge>}
          </CardTitle>
          <CardDescription className="[overflow-wrap:anywhere]">
            {kind === "github" ? repositories.slice(0, 5).join(", ") + (repositories.length > 5 ? ` and ${repositories.length - 5} more` : "") : url}
          </CardDescription>
          <CardDescription>{lastReadAt ? `Last read ${formatTimestamp(lastReadAt)}` : "Not read yet"}</CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href={`${PATH}/${id}`} aria-label={`Open ${name}`}>
              Open
            </Link>
          </Button>
          {canManage && <ManageConnection connection={connection} />}
        </div>
      </CardHeader>
      {counts.length + problems.length > 0 && (
        <CardContent className="flex flex-col gap-3">
          {counts.length > 0 && (
            <ul className="flex flex-wrap gap-1.5">
              {counts.map(({ state, label, tone }) => (
                <li key={state}>
                  <Badge tone={tone}>
                    {items[state]} {label}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
          <Problems connection={connection} limit={3} />
        </CardContent>
      )}
    </Card>
  );
}

export default async function ConnectionsPage() {
  const viewer = await pagePrincipal();
  const allowed = hasRole(viewer, "editor");
  const canManage = hasRole(viewer, "admin");
  const connections = allowed ? await listConnections(await getDb()) : [];
  const missingKey = encryptionProblem();
  const add = canManage && !missingKey && <AddConnection />;

  return (
    <>
      <PageHeader
        title="Settings"
        description="Connections read what is really running, in use or called, and keep applications, technologies and end-of-life dates in step with it."
        actions={connections.length > 0 && add}
      >
        <SettingsNav principal={viewer} active={PATH} />
      </PageHeader>

      {!allowed ? (
        <EmptyState title="Only editors can open this page" description={`You are signed in as ${viewer.name} with the role "${viewer.role}".`} />
      ) : (
        <div className="flex flex-col gap-4">
          {missingKey && (
            <Notice title="Connections need a key for their access tokens">
              <p className="mt-1 text-muted-foreground">{missingKey}.</p>
            </Notice>
          )}
          {connections.length === 0 ? (
            <EmptyState
              title="No connections yet"
              description="Coolify tells which applications, databases and servers are running, and in which version. GitHub tells which languages, frameworks and images your code uses. Grafana tells which applications really call each other, from their traces. You decide what belongs to which application; the rest follows from it."
              action={add ? <div className="flex flex-wrap justify-center gap-2">{add}</div> : canManage ? undefined : <p className="text-sm text-muted-foreground">Ask an admin to add one.</p>}
            />
          ) : (
            connections.map((connection) => <ConnectionCard key={connection.id} connection={connection} canManage={canManage} />)
          )}
        </div>
      )}
    </>
  );
}
