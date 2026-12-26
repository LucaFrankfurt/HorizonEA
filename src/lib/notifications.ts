import { eq } from "drizzle-orm";
import { eolGapFinder, eolInUse, listEolEntries, usersOf, type EolEntry } from "./data/dashboard";
import { loadModelFrom, type LoadedModel } from "./data/portfolio";
import { addMonths, formatDate } from "./dates";
import type { Database } from "./db/client";
import { notificationLog, webhooks } from "./db/schema";
import { planText } from "./eol-plan";
import { enqueueWebhooks, wakeWebhooks } from "./webhooks";

/** The stage an end of life has reached. Every stage is reported once. */
type Stage = "12 months" | "6 months" | "ended";
const HEADINGS: Record<Stage, string> = { ended: "Support has ended", "6 months": "Support ends within 6 months", "12 months": "Support ends within 12 months" };

export interface DigestEntry {
  stage: Stage;
  kind: EolEntry["kind"];
  id: string;
  name: string;
  date: string;
  applications: { id: string; name: string; owner: string | null }[];
  plan: string;
}
export interface EolDigest {
  today: string;
  entries: DigestEntry[];
  /** The same as plain text; chat systems such as Slack show this field. */
  text: string;
}

const keyOf = (e: DigestEntry) => `eol:${e.kind}:${e.id}:${e.stage}:${e.date}`;

function digestEntries(model: LoadedModel): DigestEntry[] {
  const users = usersOf(model);
  const gapOf = eolGapFinder(model);
  const applications = new Map(model.applications.map((a) => [a.id, a]));
  return listEolEntries(model)
    .filter((e) => eolInUse(e) && e.date <= addMonths(model.today, 12))
    .map((e) => ({
      stage: e.date < model.today ? "ended" : e.date <= addMonths(model.today, 6) ? "6 months" : "12 months",
      kind: e.kind,
      id: e.id,
      name: e.name,
      date: e.date,
      applications: users(e).map((id) => {
        const { name, owner } = applications.get(id)!;
        return { id, name, owner };
      }),
      plan: planText(gapOf(e).plan),
    }));
}

function digestText(entries: DigestEntry[]) {
  const sections = (Object.keys(HEADINGS) as Stage[]).flatMap((stage) => {
    const lines = entries.filter((e) => e.stage === stage).map((e) => {
      const names = e.applications.map((a) => a.name);
      const affected = e.kind === "application" || !names.length ? "" : `, affects ${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`;
      return `• ${e.name}: ${formatDate(e.date)}${affected}; ${e.plan}`;
    });
    return lines.length ? [`${HEADINGS[stage]}:`, ...lines, ""] : [];
  });
  return ["HorizonEA end-of-life digest", "", ...sections].join("\n").trim();
}

/**
 * Reports what has entered the 12 or 6 month window or reached its end of life
 * since the last digest. Runs by itself (see below); calling it more often, or on
 * several replicas, sends nothing twice. Without a webhook that wants the digest
 * nothing is marked as sent, so a new webhook starts with the full picture.
 */
export async function runEolDigest(db: Database, { dryRun = false } = {}): Promise<EolDigest & { sent: boolean }> {
  const nobody = !dryRun && !(await db.select({ events: webhooks.events }).from(webhooks).where(eq(webhooks.active, true))).some(({ events }) => !events.length || events.includes("eol.digest"));
  const model = await loadModelFrom(db);
  const all = nobody ? [] : digestEntries(model);
  const digest = (entries: DigestEntry[]): EolDigest => ({ today: model.today, entries, text: entries.length ? digestText(entries) : "Nothing new" });

  if (dryRun) {
    const known = new Set((await db.select().from(notificationLog)).map((row) => row.key));
    return { ...digest(all.filter((e) => !known.has(keyOf(e)))), sent: false };
  }
  if (!all.length) return { ...digest([]), sent: false };

  const result = await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    // The insert decides who reports an entry: a second replica gets no rows back.
    const fresh = new Set((await tx.insert(notificationLog).values(all.map((e) => ({ key: keyOf(e) }))).onConflictDoNothing().returning()).map((row) => row.key));
    const next = digest(all.filter((e) => fresh.has(keyOf(e))));
    if (next.entries.length) await enqueueWebhooks(tx, "eol.digest", { ...next });
    return { ...next, sent: next.entries.length > 0 };
  });
  if (result.sent) wakeWebhooks();
  return result;
}

const HOUR = 60 * 60 * 1000;

/**
 * Looks for news every hour, starting a minute after the server is up. Nearly
 * every run finds nothing, because an entry is reported once. `openDb` answers
 * undefined while nobody has opened the database. EOL_DIGEST=false switches it off.
 */
export function startEolDigest(openDb: () => Promise<Database | undefined>) {
  if (process.env.EOL_DIGEST?.trim().toLowerCase() === "false") return;
  const run = async () => {
    try {
      const db = await openDb();
      if (!db) return;
      const { sent, entries } = await runEolDigest(db);
      if (sent) console.info(`[horizon-ea] EOL digest sent (${entries.length} entries).`);
    } catch (error) {
      console.error("[horizon-ea] EOL digest failed:", error);
    }
  };
  setTimeout(() => {
    void run();
    setInterval(run, HOUR).unref();
  }, 60_000).unref();
}
