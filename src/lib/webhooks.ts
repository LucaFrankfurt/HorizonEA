import { eq } from "drizzle-orm";
import type { Database } from "./db/client";
import { webhookDeliveries, webhooks } from "./db/schema";

export type WebhookEvent = "record.changed" | "eol.digest";

/**
 * Puts an event into the outbox of every active webhook that wants it. Call it
 * in the transaction of the change: the event exists exactly when the change does.
 */
export async function enqueueWebhooks(tx: Database, event: WebhookEvent, payload: Record<string, unknown>) {
  const targets = (await tx.select({ id: webhooks.id, events: webhooks.events }).from(webhooks).where(eq(webhooks.active, true))).filter(
    (hook) => !hook.events.length || hook.events.includes(event),
  );
  if (targets.length) await tx.insert(webhookDeliveries).values(targets.map(({ id }) => ({ webhookId: id, event, payload })));
}

/** Starts delivery of due events soon. Call it after the commit. */
export function wakeWebhooks() {}
