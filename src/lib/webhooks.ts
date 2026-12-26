import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { describeDbError, type Database } from "./db/client";
import { webhookDeliveries, webhooks, type WebhookDelivery } from "./db/schema";
import { postEvent } from "./webhook-request";

export const WEBHOOK_EVENTS = ["record.changed", "eol.digest"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Minutes until the next attempt after each failed one. The attempt after the last pause, about two days in, is the final one. */
export const RETRY_MINUTES = [1, 5, 30, 120, 360, 720, 1440];
const KEEP_DAYS = 30;
const POLL_MS = 15_000;
const HOUR_MS = 3_600_000;

declare global {
  var __horizonWebhookWorker: { run: () => void; timer: NodeJS.Timeout } | undefined;
}

/**
 * Puts an event into the outbox of every active webhook that wants it. Call it
 * in the transaction of the change: the event exists exactly when the change
 * does. `text` in the payload is a sentence for people; chat systems show it.
 */
export async function enqueueWebhooks(tx: Database, event: WebhookEvent, payload: Record<string, unknown>) {
  const targets = (await tx.select({ id: webhooks.id, events: webhooks.events }).from(webhooks).where(eq(webhooks.active, true))).filter(
    (hook) => !hook.events.length || hook.events.includes(event),
  );
  if (targets.length) await tx.insert(webhookDeliveries).values(targets.map(({ id }) => ({ webhookId: id, event, payload })));
}

/** Starts delivery of due events soon. Call it after the commit. */
export function wakeWebhooks() {
  // On globalThis because Next.js loads route modules separately from the instrumentation that started the worker.
  globalThis.__horizonWebhookWorker?.run();
}

const isDue = and(isNotNull(webhookDeliveries.nextAttemptAt), sql`${webhookDeliveries.nextAttemptAt} <= now()`);

/**
 * Takes the oldest due event of a webhook. Other replicas skip it: first
 * because the row is locked, then because the next attempt is a minute away.
 * If this process dies before the result is stored, that attempt takes place.
 */
async function claim(db: Database, webhookId: string): Promise<WebhookDelivery | undefined> {
  const oldest = db
    .select({ id: webhookDeliveries.id })
    .from(webhookDeliveries)
    .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
    .where(and(eq(webhooks.id, webhookId), eq(webhooks.active, true), isDue))
    .orderBy(asc(webhookDeliveries.createdAt))
    .limit(1)
    .for("update", { of: webhookDeliveries, skipLocked: true });
  const [delivery] = await db
    .update(webhookDeliveries)
    .set({ attempts: sql`${webhookDeliveries.attempts} + 1`, nextAttemptAt: sql`now() + interval '1 minute'` })
    .where(eq(webhookDeliveries.id, sql`(${oldest})`))
    .returning();
  return delivery;
}

/** Performs one attempt and stores its result; returns undefined when the webhook was deleted meanwhile. */
export async function attempt(db: Database, delivery: WebhookDelivery, retryMinutes: number | undefined): Promise<WebhookDelivery | undefined> {
  const { id, event, payload, attempts, webhookId } = delivery;
  const [hook] = await db.select().from(webhooks).where(eq(webhooks.id, webhookId));
  if (!hook) return;
  const body = JSON.stringify({ id, event, ...payload });
  const error = await postEvent({ ...hook, id, event, body }).then(
    () => null,
    (reason: Error) => reason.message,
  );
  const [result] = await db
    .update(webhookDeliveries)
    .set(
      error === null
        ? { deliveredAt: sql`now()`, nextAttemptAt: null }
        : { lastError: error, nextAttemptAt: retryMinutes ? sql`now() + ${retryMinutes} * interval '1 minute'` : null },
    )
    .where(and(eq(webhookDeliveries.id, id), eq(webhookDeliveries.attempts, attempts)))
    .returning();
  return result;
}

const busy = new Set<string>();

/** Delivers everything that is due. One event at a time per webhook: they arrive in order, and a slow receiver holds up only itself. */
export async function deliverDue(db: Database) {
  const due = await db
    .selectDistinct({ id: webhooks.id })
    .from(webhookDeliveries)
    .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
    .where(and(eq(webhooks.active, true), isDue));
  await Promise.all(
    due
      .filter(({ id }) => !busy.has(id))
      .map(async ({ id }) => {
        busy.add(id);
        try {
          for (let next = await claim(db, id); next; next = await claim(db, id)) await attempt(db, next, RETRY_MINUTES[next.attempts - 1]);
        } finally {
          busy.delete(id);
        }
      }),
  );
}

export const pruneDeliveries = (db: Database) => db.delete(webhookDeliveries).where(sql`${webhookDeliveries.createdAt} < now() - ${KEEP_DAYS} * interval '1 day'`);

/**
 * Starts the delivery loop of this process. It runs after every change made
 * here, and regularly for retries and for changes made by other processes.
 * `open` returns undefined while the database is not in use yet.
 */
export function startWebhookWorker(open: () => Promise<Database | undefined>) {
  let pruned = 0;
  let problem: string | undefined;
  const deliver = async () => {
    try {
      const db = await open();
      if (!db) return;
      await deliverDue(db);
      if (Date.now() - pruned > HOUR_MS) {
        pruned = Date.now();
        await pruneDeliveries(db);
      }
      problem = undefined;
    } catch (error) {
      const { message } = describeDbError(error);
      if (message !== problem) console.error(`[horizon-ea] Webhooks cannot be delivered: ${message}`);
      problem = message; // once is enough: the next try is seconds away
    }
  };
  const run = () => void deliver();
  clearInterval(globalThis.__horizonWebhookWorker?.timer);
  globalThis.__horizonWebhookWorker = { run, timer: setInterval(run, POLL_MS) };
  run();
}
