import { eq } from "drizzle-orm";
import { eolGapFinder, eolInUse, gapText, listEolEntries, usersOf, type EolEntry } from "./data/dashboard";
import { loadModelFrom, type LoadedModel } from "./data/portfolio";
import { addMonths, formatDate } from "./dates";
import type { Database } from "./db/client";
import { notificationLog, webhooks } from "./db/schema";
import { enqueueWebhooks, wakeWebhooks } from "./webhooks";

/**
 * The stage an end of life has reached. Every stage is reported once. With
 * extended support the stages run twice: up to the end of standard support, and
 * then up to the end of the extended one. "extended" is the moment between them,
 * from which on support has to be paid for.
 */
type Stage = "12 months" | "6 months" | "extended" | "ended";
const HEADINGS: Record<Stage, string> = {
  ended: "Support has ended",
  extended: "Standard support has ended, extended support goes on",
  "6 months": "Support ends within 6 months",
  "12 months": "Support ends within 12 months",
};

export interface DigestEntry {
  stage: Stage;
  kind: EolEntry["kind"];
  id: string;
  name: string;
  /** The date the stage refers to. */
  date: string;
  /** Until when support can be bought after `date`. The plan is measured against it. */
  extendedUntil: string | null;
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

export function digestEntries(model: LoadedModel): DigestEntry[] {
  const users = usersOf(model);
  const gapOf = eolGapFinder(model);
  const applications = new Map(model.applications.map((a) => [a.id, a]));
  const { today } = model;
  const stageOf = (date: string): Stage => (date < today ? "ended" : date <= addMonths(today, 6) ? "6 months" : "12 months");
  return listEolEntries(model)
    .filter((e) => eolInUse(e) && e.date <= addMonths(today, 12))
    .flatMap((e) => {
      const gap = gapOf(e);
      const entry = (stage: Stage, date: string): DigestEntry => ({
        stage,
        kind: e.kind,
        id: e.id,
        name: e.name,
        date,
        extendedUntil: date < gap.supportEnd ? gap.supportEnd : null,
        applications: users(e).map((id) => {
          const { name, owner } = applications.get(id)!;
          return { id, name, owner };
        }),
        plan: gapText(gap),
      });
      if (e.date >= today || e.date === gap.supportEnd) return [entry(stageOf(e.date), e.date)];
      // Standard support is over, so the end of the extended one is what counts now.
      return [
        ...(gap.supportEnd >= today ? [entry("extended", e.date)] : []),
        ...(gap.supportEnd <= addMonths(today, 12) ? [entry(stageOf(gap.supportEnd), gap.supportEnd)] : []),
      ];
    });
}

function digestText(entries: DigestEntry[]) {
  const sections = (Object.keys(HEADINGS) as Stage[]).flatMap((stage) => {
    const lines = entries.filter((e) => e.stage === stage).map((e) => {
      const names = e.applications.map((a) => a.name);
      const affected = e.kind === "application" || !names.length ? "" : `, affects ${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`;
      const extended = e.extendedUntil ? ` (extended support until ${formatDate(e.extendedUntil)})` : "";
      return `• ${e.name}: ${formatDate(e.date)}${extended}${affected}; ${e.plan}`;
    });
    return lines.length ? [`${HEADINGS[stage]}:`, ...lines, ""] : [];
  });
  return ["HorizonEA end-of-life digest", "", ...sections].join("\n").trim();
}

/**
 * Reports what has entered the 12 or 6 month window or reached an end of support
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
