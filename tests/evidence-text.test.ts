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

  it("name an undecided address first, because the calls may go there by now", () => {
    const undecided = ["new.example.com"];
    const hint = "But Shop also calls new.example.com, and nobody has said what answers there. It may be this interface. Decide about it under Settings → Connections.";
    const old = { lastSeenAt: new Date("2026-11-16T15:48:00Z"), flows: [trace] };
    assert.equal(explain({ ...old, undecided }), `The last recorded call was on 16 Nov 2026, more than 30 days ago. ${hint}`);
    assert.equal(explain({ flows: [trace], undecided }), `Calls were recorded on a part of the way only, and other interfaces take that part as well. So nothing shows that this one is used. ${hint}`);
    assert.equal(explain({ undecided }), `None of the recorded calls fits yet. ${hint}`);
    assert.match(explain({ ...old, undecided: [...undecided, "x.example.com"] }), /new\.example\.com and 1 other address, .* One of them may be this interface\. Decide about them/);
    for (const evidence of [old, { flows: [trace] }]) assert.match(explain(evidence), /ask the owner before you remove/);
  });

  it("send only those to the connections who may open them", () => {
    const old = { lastSeenAt: new Date("2026-11-16T15:48:00Z") };
    for (const evidence of [{ status: "not checked" }, { undecided: ["api.example.com"] }, { ...old, undecided: ["api.example.com"] }] as Partial<InterfaceEvidence>[]) {
      assert.match(explain(evidence), /Settings → Connections/);
      assert.doesNotMatch(explain(evidence, false), /Settings|connect Grafana|Decide/);
      assert.match(explain(evidence, false), /\.$/);
    }
  });
});
