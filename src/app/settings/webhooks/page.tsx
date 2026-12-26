import type { Metadata } from "next";
import { EmptyState, PageHeader, SubNav } from "@/components/layout/page-header";
import { SETTINGS_TABS } from "@/components/settings/tabs";
import { AddWebhook, WebhookActions } from "@/components/settings/webhook-actions";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { pagePrincipal } from "@/lib/auth/page";
import { hasRole } from "@/lib/auth/principal";
import { formatTimestamp } from "@/lib/dates";
import { getDb } from "@/lib/db/client";
import { listDeliveries, listWebhooks, type DeliveryView } from "@/lib/webhook-admin";
import type { WebhookEvent } from "@/lib/webhooks";

export const metadata: Metadata = { title: "Webhooks" };

const PATH = "/settings/webhooks";
const EVENT_LABELS: Record<WebhookEvent, string> = { "record.changed": "Changes to records", "eol.digest": "EOL digest" };
const EVENT_OPTIONS = Object.entries(EVENT_LABELS).map(([value, label]) => ({ value, label }));

function DeliveryStatus({ delivery }: { delivery: DeliveryView }) {
  if (delivery.status === "delivered") return <Badge tone="green">Delivered</Badge>;
  if (delivery.status === "failed") return <Badge tone="red">{delivery.event === "webhook.test" ? "Failed" : "Given up"}</Badge>;
  return delivery.attempts ? <Badge tone="amber">Retrying</Badge> : <Badge tone="blue">Waiting</Badge>;
}

function Deliveries({ rows }: { rows: DeliveryView[] }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">Nothing has been sent yet. Send a test event to check the connection.</p>;
  return (
    <ul className="divide-y border-t">
      {rows.map((delivery) => (
        <li key={delivery.id} className="flex flex-col gap-1 py-2.5 last:pb-0 sm:flex-row sm:gap-3">
          <span className="shrink-0 sm:w-24">
            <DeliveryStatus delivery={delivery} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm">{delivery.text ?? delivery.event}</p>
            <p className="mt-0.5 break-words text-xs text-muted-foreground">
              {formatTimestamp(delivery.createdAt)}
              {delivery.attempts > 1 && ` · ${delivery.attempts} attempts`}
              {delivery.status === "waiting" && delivery.attempts > 0 && ` · next attempt ${formatTimestamp(delivery.nextAttemptAt!)}`}
              {delivery.lastError && (
                <>
                  {" · "}
                  {delivery.status === "delivered" ? "earlier error: " : ""}
                  <span className={delivery.status === "delivered" ? undefined : "text-destructive"}>{delivery.lastError}</span>
                </>
              )}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

export default async function WebhooksPage() {
  const viewer = await pagePrincipal();
  const allowed = hasRole(viewer, "admin");
  const db = await getDb();
  const hooks = allowed ? await Promise.all((await listWebhooks(db)).map(async (hook) => ({ hook, deliveries: await listDeliveries(db, hook.id, 10) }))) : [];

  return (
    <>
      <PageHeader
        title="Settings"
        description="Webhooks send every change to other systems, for example a CMDB, a chat or a ticket system."
        actions={allowed && <AddWebhook events={EVENT_OPTIONS} />}
      >
        <div className="overflow-x-auto whitespace-nowrap scrollbar-thin">
          <SubNav items={SETTINGS_TABS.filter((tab) => hasRole(viewer, tab.role))} active={PATH} />
        </div>
      </PageHeader>

      {!allowed ? (
        <EmptyState title="Only admins manage webhooks" description="Ask an admin of this instance if a system should be informed about changes." />
      ) : hooks.length === 0 ? (
        <EmptyState title="No webhooks yet" description="Add the address of a system that should hear about changes. Every event is signed and repeated when the receiver is not available." />
      ) : (
        <div className="flex flex-col gap-4">
          {hooks.map(({ hook, deliveries }) => (
            <Card key={hook.id}>
              <CardHeader className="gap-3 lg:flex-row lg:items-start lg:justify-between">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <CardTitle className="flex flex-wrap items-center gap-2">
                    {hook.name}
                    <Badge tone={hook.active ? "green" : "gray"}>{hook.active ? "Active" : "Paused"}</Badge>
                  </CardTitle>
                  <CardDescription className="break-all">{hook.url}</CardDescription>
                  <CardDescription>{hook.events.length ? hook.events.map((event) => EVENT_LABELS[event as WebhookEvent] ?? event).join(", ") : "All events"}</CardDescription>
                </div>
                <WebhookActions hook={hook} events={EVENT_OPTIONS} />
              </CardHeader>
              <CardContent>
                <Deliveries rows={deliveries} />
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
