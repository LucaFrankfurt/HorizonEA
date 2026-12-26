import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { eq } from "drizzle-orm";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "true";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const schema = await import("../src/lib/db/schema");
const { eolGapFinder, gapText, listEolEntries, listEolGaps } = await import("../src/lib/data/dashboard");
const { loadModelFrom } = await import("../src/lib/data/portfolio");
const { planIndex, planText } = await import("../src/lib/eol-plan");
const { digestEntries, runEolDigest } = await import("../src/lib/notifications");
const { assessPortfolio } = await import("../src/lib/risk");
import type { LoadedModel } from "../src/lib/data/portfolio";
import type { Initiative, InitiativeItem } from "../src/lib/db/schema";

const initiative = (id: string, over: Partial<Initiative> = {}) => ({ id, name: id, status: "In Progress", strategy: "Replace", targetDate: "2027-01-01", ...over }) as Initiative;
const item = (initiativeId: string, over: Partial<InitiativeItem>) => ({ initiativeId, sourceTechnologyId: null, targetTechnologyId: null, sourceApplicationId: null, targetApplicationId: null, ...over }) as InitiativeItem;
const TODAY = "2026-12-26";

describe("plans for an end of life", () => {
  const plan = (initiatives: Initiative[], supportEnd = "2027-03-01") =>
    planIndex({ initiatives, initiativeItems: initiatives.map((i) => item(i.id, { sourceTechnologyId: "t" })) }, TODAY).technology("t", supportEnd);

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

  it("does not trust a target date that has passed", () => {
    const overdue = initiative("overdue", { targetDate: "2026-12-16", status: "Blocked" });
    assert.equal(planText(plan([overdue])), "planned, but 10 days overdue, currently blocked");
    assert.equal(plan([overdue, initiative("next", { targetDate: "2027-06-01" })]).initiative?.name, "next", "another initiative counts instead");
  });

  it("counts a replacement only for the applications the initiative names", () => {
    const plans = planIndex({ initiatives: [initiative("i")], initiativeItems: [item("i", { sourceTechnologyId: "t" }), item("i", { sourceApplicationId: "in", targetApplicationId: "in" }), item("i", { sourceApplicationId: "old", targetApplicationId: "new" })] }, TODAY);
    const status = (id: string) => [plans.technology("t", "2027-03-01", id).status, plans.application(id, "2027-03-01").status];
    assert.deepEqual([status("in"), status("old"), status("other")], [["in-time", "in-time"], ["in-time", "in-time"], ["none", "none"]]);
    assert.equal(plans.technology("other", "2027-03-01", "in").status, "none");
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
    const [finding] = assessPortfolio(model as never, TODAY).get("a")!.findings;
    assert.deepEqual([finding.plan?.technology?.status, finding.plan?.application.status], ["in-time", "none"], "technology and application are judged separately");
  });
});

describe("EOL gaps", () => {
  const technology = (id: string, eolDate: string, extendedSupportEndDate: string | null = null) => ({ id, name: id, version: "", eolDate, extendedSupportEndDate, standardizationStatus: "Approved" });
  const app = (id: string) => ({ id, name: id, criticality: "Tier 2", lifecycleStatus: "Active", plannedEolDate: null });
  const model = (over: object, today = TODAY) => ({ today, applications: [app("a"), app("b")], technologies: [], applicationTechnologies: [], assets: [], applicationAssets: [], interfaces: [], initiatives: [], initiativeItems: [], ...over }) as unknown as LoadedModel;
  const uses = (applicationId: string, technologyId: string) => ({ applicationId, technologyId });

  it("list a technology while one application is not covered, and say so", () => {
    const base = { technologies: [technology("lib", "2027-03-01")], applicationTechnologies: [uses("a", "lib"), uses("b", "lib")], initiatives: [initiative("i"), initiative("exit")] };
    const [gap] = listEolGaps(model({ ...base, initiativeItems: [item("i", { sourceTechnologyId: "lib" }), item("i", { sourceApplicationId: "a", targetApplicationId: "a" })] }));
    assert.equal(gapText(gap), "no plan (1 of 2 applications)");
    assert.deepEqual(gap.uncovered.map((u) => [u.name, u.plan.status]), [["b", "none"]]);
    // The other application leaves by itself, so everything is covered.
    assert.deepEqual(listEolGaps(model({ ...base, initiativeItems: [item("i", { sourceTechnologyId: "lib" }), item("i", { sourceApplicationId: "a", targetApplicationId: "a" }), item("exit", { sourceApplicationId: "b" })] })), []);
  });

  it("tell a replacement from applications that leave", () => {
    const base = { technologies: [technology("lib", "2027-03-01")], applicationTechnologies: [uses("a", "lib")] };
    const gapOf = (targetDate: string) => {
      const m = model({ ...base, initiatives: [initiative("exit", { targetDate })], initiativeItems: [item("exit", { sourceApplicationId: "a" })] });
      return eolGapFinder(m)(listEolEntries(m)[0]);
    };
    const [late, inTime] = [gapOf("2027-04-30"), gapOf("2027-01-01")];
    assert.deepEqual([late.planOf, late.plan.status, gapText(late)], ["replacement", "none", "no replacement, but the applications leave: planned late, 60 days after support ends"]);
    assert.deepEqual([inTime.planOf, gapText(inTime)], ["applications", "planned in time, 59 days to spare"]);
  });

  it("show the longest delay for hardware", () => {
    const [gap] = listEolGaps(
      model({
        assets: [{ id: "host", name: "host", eolDate: "2026-12-31", operatingSystemId: null }],
        applicationAssets: [{ applicationId: "a", assetId: "host" }, { applicationId: "b", assetId: "host" }],
        initiatives: [initiative("soon", { targetDate: "2027-02-01" }), initiative("later", { targetDate: "2027-12-31" })],
        initiativeItems: [item("soon", { sourceApplicationId: "a" }), item("later", { sourceApplicationId: "b" })],
      }),
    );
    assert.deepEqual([gap.plan.initiative?.name, gap.plan.gapDays], ["later", 365]);
  });
});

describe("digest stages", () => {
  it("run up to the end of standard support, and again up to the end of extended support", () => {
    const stage = (today: string, extendedSupportEndDate: string | null) => {
      const model = {
        today,
        applications: [{ id: "a", name: "A", lifecycleStatus: "Active", owner: null, plannedEolDate: null }],
        technologies: [{ id: "t", name: "T", version: "1", eolDate: "2027-01-31", extendedSupportEndDate }],
        applicationTechnologies: [{ applicationId: "a", technologyId: "t" }],
        assets: [], applicationAssets: [], interfaces: [], initiatives: [], initiativeItems: [],
      } as unknown as LoadedModel;
      return digestEntries(model).map((e) => `${e.stage} ${e.date}`).join();
    };
    assert.deepEqual(["2025-12-01", "2026-03-01", "2026-12-01", "2027-02-01"].map((day) => stage(day, null)), ["", "12 months 2027-01-31", "6 months 2027-01-31", "ended 2027-01-31"]);
    // Paid support is often sold year by year.
    assert.deepEqual(["2026-12-01", "2027-02-01", "2027-10-01", "2028-02-01"].map((day) => stage(day, "2028-01-31")), ["6 months 2027-01-31", "extended 2027-01-31,12 months 2028-01-31", "extended 2027-01-31,6 months 2028-01-31", "ended 2028-01-31"]);
    assert.deepEqual(
      ["2026-12-01", "2027-02-01", "2028-06-01", "2028-12-01", "2029-02-01"].map((day) => stage(day, "2029-01-31")),
      ["6 months 2027-01-31", "extended 2027-01-31", "extended 2027-01-31,12 months 2029-01-31", "extended 2027-01-31,6 months 2029-01-31", "ended 2029-01-31"],
    );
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
    const today = TODAY;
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
