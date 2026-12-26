import { randomBytes } from "node:crypto";
import { asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { ApiError } from "./api/errors";
import type { Database } from "./db/client";
import { webhookDeliveries, webhooks, type Webhook, type WebhookDelivery } from "./db/schema";
import { zodIssues } from "./validation";
import { urlProblem } from "./webhook-request";
import { attempt, WEBHOOK_EVENTS } from "./webhooks";

/** Management of webhooks, for the settings page and /api/webhooks. The secret leaves the server only when it is created. */
const webhookSchema = z.object({
  name: z.string("Required").trim().min(1, "Required").max(200),
  url: z
    .string("Required")
    .trim()
    .max(2000)
    .superRefine((url, ctx) => {
      const problem = URL.canParse(url) ? urlProblem(url) : "Enter a complete address, e.g. https://example.com/hook";
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    }),
  /** Empty = every event. A form sends a single value. */
  events: z.preprocess((value) => (value === null || value === "" ? [] : typeof value === "string" ? [value] : value), z.array(z.enum(WEBHOOK_EVENTS))).default([]),
  active: z.boolean().default(true),
});

/** Every column except the secret. */
const visible = {
  id: webhooks.id,
  name: webhooks.name,
  url: webhooks.url,
  events: webhooks.events,
  active: webhooks.active,
  createdAt: webhooks.createdAt,
  updatedAt: webhooks.updatedAt,
};
export type WebhookView = Omit<Webhook, "secret">;

const newSecret = () => `whsec_${randomBytes(32).toString("base64url")}`;
const notFound = () => new ApiError(404, "Webhook not found");
const byId = (id: string) => {
  if (!z.guid().safeParse(id).success) throw notFound();
  return eq(webhooks.id, id);
};

export async function listWebhooks(db: Database): Promise<WebhookView[]> {
  return db.select(visible).from(webhooks).orderBy(asc(webhooks.name), asc(webhooks.createdAt));
}

export async function createWebhook(db: Database, input: Record<string, unknown>): Promise<Webhook> {
  const parsed = webhookSchema.safeParse(input);
  if (!parsed.success) throw new ApiError(422, "Validation failed", zodIssues(parsed.error));
  const [hook] = await db.insert(webhooks).values({ ...parsed.data, secret: newSecret() }).returning();
  return hook;
}

export async function updateWebhook(db: Database, id: string, input: Record<string, unknown>): Promise<WebhookView> {
  const parsed = webhookSchema.partial().safeParse(input);
  if (!parsed.success) throw new ApiError(422, "Validation failed", zodIssues(parsed.error));
  // Zod fills in the defaults of missing fields as well; those keep their value.
  const data = Object.fromEntries(Object.entries(parsed.data).filter(([field]) => field in input));
  const [hook] = await db.update(webhooks).set({ ...data, updatedAt: new Date() }).where(byId(id)).returning(visible);
  if (!hook) throw notFound();
  return hook;
}

/** Replaces the secret; the old one stops working at once. */
export async function renewSecret(db: Database, id: string): Promise<Webhook> {
  const [hook] = await db.update(webhooks).set({ secret: newSecret() }).where(byId(id)).returning();
  if (!hook) throw notFound();
  return hook;
}

export async function deleteWebhook(db: Database, id: string) {
  const deleted = await db.delete(webhooks).where(byId(id)).returning({ id: webhooks.id });
  if (!deleted.length) throw notFound();
}

export interface DeliveryView {
  id: string;
  event: string;
  text: string | null;
  status: "delivered" | "waiting" | "failed";
  attempts: number;
  createdAt: Date;
  deliveredAt: Date | null;
  nextAttemptAt: Date | null;
  lastError: string | null;
}

const deliveryView = ({ id, event, payload, attempts, createdAt, deliveredAt, nextAttemptAt, lastError }: WebhookDelivery): DeliveryView => ({
  id,
  event,
  text: typeof payload.text === "string" ? payload.text : null,
  status: deliveredAt ? "delivered" : nextAttemptAt ? "waiting" : "failed",
  attempts,
  createdAt,
  deliveredAt,
  nextAttemptAt,
  lastError,
});

/** Newest first. */
export async function listDeliveries(db: Database, webhookId: string, limit = 50): Promise<DeliveryView[]> {
  const [hook] = await db.select({ id: webhooks.id }).from(webhooks).where(byId(webhookId));
  if (!hook) throw notFound();
  const rows = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, webhookId)).orderBy(desc(webhookDeliveries.createdAt)).limit(limit);
  return rows.map(deliveryView);
}

/** Sends a test event right away, also to a paused webhook, and reports the outcome. It is not repeated. */
export async function sendTestEvent(db: Database, webhookId: string, person: string): Promise<DeliveryView> {
  const [hook] = await db.select().from(webhooks).where(byId(webhookId));
  if (!hook) throw notFound();
  const payload = { text: `Test event from HorizonEA, sent by ${person}`, at: new Date().toISOString(), by: person };
  const [delivery] = await db.insert(webhookDeliveries).values({ webhookId, event: "webhook.test", payload, attempts: 1, nextAttemptAt: null }).returning();
  const result = await attempt(db, delivery, undefined);
  if (!result) throw notFound();
  return deliveryView(result);
}
