import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { explainEvidence } from "../src/components/data-flows/evidence-text";
import type { InterfaceEvidence, ObservedFlow } from "../src/lib/observed";

const trace = { evidence: "traces" } as ObservedFlow;
const explain = (evidence: Partial<InterfaceEvidence>, mayDecide = true) =>
  explainEvidence({
    iface: { architectureState: "Both" },
    evidence: { status: "not seen", calls: null, lastSeenAt: null, flows: [], undecided: [], ...evidence },
    caller: { name: "Shop", hostingModel: "Cloud" },
    mayDecide,
  });

describe("the words above what was seen of an interface", () => {
  it("name the last call instead of denying it", () => {
    const old = { lastSeenAt: new Date("2026-11-16T15:48:00Z"), flows: [trace] };
    for (const evidence of [{}, { status: "configured" }, { status: "not checked" }, { undecided: ["api.example.com"] }] as Partial<InterfaceEvidence>[]) {
      assert.match(explain({ ...old, ...evidence }), /^The last recorded call was on 16 Nov 2026, more than 30 days ago\./, JSON.stringify(evidence));
    }
    assert.match(explain({ ...old, status: "seen" }), /^These calls really happened within the last 30 days/);
    assert.match(explain({}), /^Shop sends traces, but none of them shows this call/);
  });

  it("say that calls on a shared part of the way prove nothing", () => {
    assert.match(explain({ flows: [trace] }), /^Calls were recorded on a part of the way only/);
  });

  it("send only those to the connections who may open them", () => {
    for (const evidence of [{ status: "not checked" }, { undecided: ["api.example.com"] }] as Partial<InterfaceEvidence>[]) {
      assert.match(explain(evidence), /Settings → Connections/);
      assert.doesNotMatch(explain(evidence, false), /Settings|connect Grafana|Decide/);
      assert.match(explain(evidence, false), /\.$/);
    }
  });
});
