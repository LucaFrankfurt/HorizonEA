import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { eq } from "drizzle-orm";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "true";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const schema = await import("../src/lib/db/schema");
const { listEolGaps } = await import("../src/lib/data/dashboard");
const { loadModelFrom } = await import("../src/lib/data/portfolio");
const { planIndex, planText } = await import("../src/lib/eol-plan");
const { runEolDigest } = await import("../src/lib/notifications");
const { assessPortfolio } = await import("../src/lib/risk");
import type { Initiative, InitiativeItem } from "../src/lib/db/schema";

const initiative = (id: string, over: Partial<Initiative> = {}) => ({ id, name: id, status: "In Progress", strategy: "Replace", targetDate: "2027-01-01", ...over }) as Initiative;
const item = (initiativeId: string, over: Partial<InitiativeItem>) => ({ initiativeId, sourceTechnologyId: null, sourceApplicationId: null, ...over }) as InitiativeItem;

describe("plans for an end of life", () => {
  const plan = (initiatives: Initiative[], supportEnd = "2027-03-01") =>
    planIndex({ initiatives, initiativeItems: initiatives.map((i) => item(i.id, { sourceTechnologyId: "t" })) }).technology("t", supportEnd);

  it("compares the target date with the end of support", () => {
    assert.equal(planText(plan([])), "no plan");
    assert.equal(planText(plan([initiative("a")])), "planned in time, 59 days to spare");
    assert.equal(planText(plan([initiative("a", { targetDate: "2027-03-01" })])), "planned in time, on the last day");
    assert.equal(planText(plan([initiative("a", { targetDate: "2027-03-02", status: "Blocked" })])), "planned late, 1 day after support ends, currently blocked");
    assert.equal(planText(plan([initiative("a", { targetDate: null })])), "planned without a target date");
  });

  it("counts open initiatives that change something, and the earliest of them", () => {
    assert.equal(plan([initiative("a", { status: "Completed" }), initiative("b", { strategy: "Retain" })]).status, "none");
    assert.equal(plan([initiative("late", { targetDate: "2028-01-01" }), initiative("undated", { targetDate: null }), initiative("soon")]).initiative?.name, "soon");
  });

  it("uses the end of extended support when there is one", () => {
    const technology = { id: "t", name: "T", version: "", eolDate: "2026-06-01", extendedSupportEndDate: "2027-03-01", standardizationStatus: "Approved" };
    const model = {
      applications: [{ id: "a", name: "A", criticality: "Tier 2", lifecycleStatus: "Active" }],
      technologies: [technology],
      applicationTechnologies: [{ applicationId: "a", technologyId: "t" }],
      assets: [], interfaces: [], applicationAssets: [],
      initiatives: [initiative("i")],
      initiativeItems: [item("i", { sourceTechnologyId: "t" })],
    };
    const [finding] = assessPortfolio(model as never, "2026-12-26").get("a")!.findings;
    assert.deepEqual([finding.plan?.technology?.status, finding.plan?.application.status], ["in-time", "none"], "technology and application are judged separately");
  });
});

describe("EOL gaps and digest of the demo landscape", () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  before(async () => {
    db = await getDb();
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });
  /** The demo dates are fixed, so the comparison is too. */
  const demo = async () => {
    const model = await loadModelFrom(db);
    const today = "2026-12-26";
    return { ...model, today, risks: assessPortfolio(model, today) };
  };

  it("finds the BizTalk replacement that comes 170 days too late", async () => {
    const model = await demo();
    const gap = listEolGaps(model).find((g) => g.name.includes("BizTalk"))!;
    assert.equal(planText(gap.plan), "planned late, 170 days after support ends, currently blocked");
    assert.equal(gap.plan.initiative?.name, "Integration Modernization");
    const finding = [...model.risks.values()].flatMap((r) => r.findings).find((f) => f.message.includes("BizTalk") && f.plan)!;
    assert.equal(finding.plan!.technology!.gapDays, 170);
  });

  it("separates the missing plan for vSphere from the late plans of its applications", async () => {
    const gap = listEolGaps(await demo()).find((g) => g.name === "VMware vSphere 7.0")!;
    assert.equal(gap.plan.status, "none");
    assert.deepEqual([gap.uncovered.length, [...new Set(gap.uncovered.map((a) => a.plan.status))]], [3, ["late"]]);
  });

  it("sends every stage once, to webhooks that want the digest", async () => {
    const deliveries = () => db.select().from(schema.webhookDeliveries);
    const preview = await runEolDigest(db, { dryRun: true });
    assert.ok(preview.entries.length > 5);
    assert.match(preview.text, /Support has ended:\n• .+: \d\d \w+ \d{4}, affects .+; /);
    assert.deepEqual([(await runEolDigest(db)).sent, (await deliveries()).length], [false, 0], "no webhook, nothing sent and nothing marked as sent");

    await db.insert(schema.webhooks).values([
      { name: "chat", url: "https://chat.example", secret: "s", events: ["eol.digest"] },
      { name: "cmdb", url: "https://cmdb.example", secret: "s", events: ["record.changed"] },
      { name: "paused", url: "https://paused.example", secret: "s", active: false },
    ]);
    const parallel = await Promise.all([runEolDigest(db), runEolDigest(db)]);
    assert.deepEqual(parallel.map((d) => d.sent).sort(), [false, true], "two replicas send it once");
    const [delivery, ...others] = await deliveries();
    assert.equal(others.length, 0);
    assert.deepEqual([delivery.event, (delivery.payload.entries as unknown[]).length], ["eol.digest", preview.entries.length]);
    assert.equal((await runEolDigest(db)).entries.length, 0);

    // A new date is a new event for the same technology.
    const entry = preview.entries.find((e) => e.kind === "technology" && e.stage === "ended")!;
    await db.update(schema.technologies).set({ eolDate: "2025-02-03", extendedSupportEndDate: null, releaseDate: null }).where(eq(schema.technologies.id, entry.id));
    assert.deepEqual((await runEolDigest(db)).entries.map((e) => [e.name, e.date]), [[entry.name, "2025-02-03"]]);
  });
});
