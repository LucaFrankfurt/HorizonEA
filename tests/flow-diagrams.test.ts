import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { arrowsOf, columnsOf, isReplacement, MAX_COLUMNS, rangeOf } from "../src/components/flows/flow-layout";
import { linesOf, marksOf, rowsOf, spread, wayLayout, type WayBox, type WayLayout } from "../src/components/flows/way-layout";
import { diagramNames, NO_FILTERS, waysIn, waysModel, type WaysModel } from "../src/components/flows/ways";
import type { DeltaStatus } from "../src/lib/delta";
import type { DataDirection } from "../src/lib/domain";
import { wayOf, type FlowStepView } from "../src/lib/flows";
import type { Diagrams } from "./render-diagrams";

// Records are named by their id, which keeps the expectations readable.
type Connection = [from: string, to: string, more?: { via?: string; way?: DataDirection; id?: string }];
/** The way of one data object over these connections. */
function wayThrough(connections: Connection[], leadingApplicationId: string | null = null) {
  const carriers = connections.map(([from, to, more], i) => ({ id: more?.id ?? `${from}-${to}-${i}`, from, to, via: more?.via ?? null, direction: more?.way ?? "Source to target" }));
  const applications = [...new Set([...(leadingApplicationId ? [leadingApplicationId] : []), ...carriers.flatMap(({ from, to, via }) => [from, to, ...(via ? [via] : [])])])].map((id) => ({ id }));
  return wayOf(
    {
      applications,
      interfaces: carriers.map(({ id, from, to, via }) => ({ id, name: id, sourceApplicationId: from, targetApplicationId: to, viaApplicationId: via })),
      dataObjects: [{ id: "order", leadingApplicationId }],
      interfaceDataObjects: carriers.map(({ id, direction }) => ({ id, interfaceId: id, dataObjectId: "order", direction })),
    },
    "order",
  );
}
function layoutOf(connections: Connection[], leading: string | null = null, nameOf = (id: string) => id) {
  const way = wayThrough(connections, leading);
  const all = [...way.applicationIds, ...way.edges.flatMap((edge) => edge.via)];
  return wayLayout(way, Object.fromEntries(all.map((id) => [id, { name: nameOf(id), external: false }])), Object.fromEntries(way.edges.flatMap((edge) => edge.interfaceIds).map((id) => [id, nameOf(id)])));
}
const at = (layout: WayLayout, applicationId: string, broker = false): WayBox => {
  const found = layout.boxes.filter((box) => box.applicationId === applicationId && box.broker === broker);
  assert.equal(found.length, 1, `${applicationId} is drawn ${found.length} times`);
  return found[0];
};
/** Which boxes the arrow heads touch, e.g. ["shop", "billing"] for both ways. */
const pointsAt = (layout: WayLayout, id: string) => {
  const arrow = layout.arrows.find((a) => a.id === id);
  assert.ok(arrow, `no arrow ${id} among ${layout.arrows.map((a) => a.id)}`);
  return arrow.heads.map(({ x, y, towards }) => layout.boxes.find((box) => y > box.y && y < box.y + box.height && x === (towards === "right" ? box.x : box.x + box.width))?.applicationId);
};

type Area = { x: number; y: number; width: number; height: number };
const overlap = (a: Area, b: Area) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Straight pieces of a line. Between them it bends inside the gap in front of the next column. */
const straightsOf = (path: string) => {
  const points = [...path.matchAll(/([MLC])([^MLC]+)/g)].map(([, kind, numbers]) => ({ kind, at: numbers.trim().split(/[ ,]+/).slice(-2).map(Number) }));
  return points.slice(1).flatMap(({ kind, at: [x, y] }, i) => (kind === "L" ? [{ x: points[i].at[0], width: x - points[i].at[0], y, from: points[i].at[1] }] : []));
};

function assertReadable(layout: WayLayout) {
  const labels = layout.arrows.flatMap(({ id, label }) => (label ? [{ id: `the name on ${id}`, ...label }] : []));
  const areas = [...layout.boxes, ...labels];
  for (const [i, a] of areas.entries()) for (const b of areas.slice(i + 1)) assert.ok(!overlap(a, b), `${a.id} covers ${b.id}`);
  for (const area of areas) assert.ok(area.x >= 0 && area.y >= 0 && area.x + area.width <= layout.width && area.y + area.height <= layout.height, `${area.id} is cut off`);
  for (const { id, path, label } of layout.arrows) {
    for (const { x, y, width, from } of straightsOf(path)) {
      assert.equal(y, from, `${id} is not level where it should be`);
      const line = { x, width, y: y - 0.5, height: 1 };
      for (const area of areas) if (area !== label && area.id !== `the name on ${id}`) assert.ok(!overlap(line, area), `${id} runs through ${area.id}`);
    }
  }
}

describe("the picture of a way", () => {
  it("goes from the origin on the left to the last recipient on the right, whoever calls whom", () => {
    const layout = layoutOf([["mail", "billing", { way: "Target to source" }], ["shop", "billing"]]);
    assert.ok(at(layout, "shop").x < at(layout, "billing").x && at(layout, "billing").x < at(layout, "mail").x);
    assert.deepEqual([pointsAt(layout, "shop>billing"), pointsAt(layout, "billing>mail")], [["billing"], ["mail"]]);
    assertReadable(layout);
  });

  it("has two heads for what goes there and back", () => {
    const same = layoutOf([["shop", "billing", { way: "Both ways" }]]);
    assert.deepEqual(pointsAt(same, "shop>billing"), ["shop", "billing"]);
    const over = layoutOf([["shop", "billing"], ["billing", "shop"]]);
    assert.deepEqual(pointsAt(over, "shop>billing"), ["shop", "billing"]);
    assert.equal(over.arrows.length, 1);
  });

  it("does not let the head of one line count for the others that start there", () => {
    const layout = layoutOf([["crm", "shop", { way: "Both ways" }], ["crm", "mail"], ["crm", "archive"]], "crm");
    const startOf = (id: string) => layout.arrows.find((arrow) => arrow.id === id)!.path.split(/[LC]/)[0];
    assert.equal(startOf("crm>mail"), startOf("crm>archive"));
    assert.notEqual(startOf("crm>shop"), startOf("crm>mail"));
  });

  it("starts a circle with the leading application and points back to it", () => {
    const layout = layoutOf([["c", "a"], ["b", "c"], ["a", "b"]], "a");
    assert.deepEqual(["a", "b", "c"].map((id) => at(layout, id).x).sort((x, y) => x - y), ["a", "b", "c"].map((id) => at(layout, id).x));
    assert.deepEqual([pointsAt(layout, "a>b"), pointsAt(layout, "b>c"), pointsAt(layout, "c>a")], [["b"], ["c"], ["a"]]);
    assertReadable(layout);
  });

  it("puts who gives the leading application its data in front of it", () => {
    const layout = layoutOf([["erp", "bi"], ["shop", "erp"]], "erp");
    assert.ok(at(layout, "shop").x < at(layout, "erp").x);
  });

  it("draws a broker in between, once for each sender", () => {
    const layout = layoutOf([["shop", "billing", { via: "broker" }], ["shop", "mail", { via: "broker" }]]);
    const broker = at(layout, "broker", true);
    assert.ok(at(layout, "shop").x < broker.x && broker.x < at(layout, "mail").x);
    assert.equal(layout.arrows.length, 3);
    assert.deepEqual(layout.arrows.filter((arrow) => arrow.label).flatMap((arrow) => arrow.interfaceIds), ["shop-billing-0", "shop-mail-1"]);
    // One box for both senders would say that the data of the first goes to the recipient of the second.
    const apart = layoutOf([["shop", "billing", { via: "broker" }], ["crm", "mail", { via: "broker" }]]);
    assert.equal(apart.boxes.filter((box) => box.broker).length, 2);
    assertReadable(layout);
    assertReadable(apart);
  });

  it("tells apart what goes through a broker and what goes directly", () => {
    const text = (connections: Connection[]) => linesOf(wayThrough(connections)).map(({ from, to, via, back, interfaceIds }) => `${from} ${back ? "<>" : ">"} ${to}${via ? ` via ${via}` : ""}: ${interfaceIds}`);
    assert.deepEqual(text([["shop", "billing", { id: "direct" }], ["shop", "billing", { via: "broker", id: "event" }]]), ["shop > billing: direct", "shop > billing via broker: event"]);
    assert.deepEqual(text([["shop", "billing", { via: "broker", id: "event" }], ["billing", "shop", { id: "answer" }]]), ["shop > billing via broker: event", "billing > shop: answer"]);
    assertReadable(layoutOf([["shop", "billing"], ["shop", "billing", { via: "broker" }], ["billing", "shop"]]));
  });

  it("keeps ten recipients of a hub apart, and a leading application nobody gets it from", () => {
    const layout = layoutOf(Array.from({ length: 10 }, (_, i): Connection => ["hub", `branch ${i}`]), "archive", (id) => `${id} in Garmisch-Partenkirchen und Umgebung`);
    assertReadable(layout);
    assert.equal(new Set(layout.boxes.filter((box) => box.id.startsWith("branch")).map((box) => box.x)).size, 1);
    assert.equal(at(layout, "archive").x, at(layout, "hub").x);
    assert.ok(layout.small);
  });

  it("is as wide as the longest word needs, but not for a word that has to be broken anyway", () => {
    const widthFor = (name: string) => at(layoutOf([["shop", "billing"]], "shop", (id) => (id === "billing" ? name : id)), "billing").width;
    assert.ok(widthFor("Auftragsverwaltung und Disposition") > widthFor("Shop"));
    assert.equal(widthFor("Kundenkommunikationsplattform"), widthFor("Shop"));
    assert.equal(widthFor("Filiale Garmisch-Partenkirchen"), widthFor("Shop"));
  });

  it("is one box when no interface carries the data object", () => {
    const layout = layoutOf([], "archive");
    assert.deepEqual([layout.boxes.map((box) => box.id), layout.arrows], [["archive"], []]);
    assertReadable(layout);
  });

  it("is drawn in no time when everybody gives it to everybody", { timeout: 10_000 }, () => {
    const layout = layoutOf(Array.from({ length: 24 }, (_, i) => Array.from({ length: i }, (__, j): Connection => [`app ${j}`, `app ${i}`])).flat());
    assert.equal(layout.boxes.length, 24);
  });

  it("stays readable whatever goes where", () => {
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    for (let round = 0; round < 150; round++) {
      const size = 2 + random(12);
      const connections = Array.from({ length: 1 + random(2 * size) }, (): Connection => {
        const from = random(size);
        const to = (from + 1 + random(size - 1)) % size;
        const via = random(4) ? undefined : `broker ${random(2)}`;
        return [`app ${from}`, `app ${to}`, { via, way: (["Source to target", "Source to target", "Target to source", "Both ways"] as const)[random(4)] }];
      });
      const layout = layoutOf(connections, random(3) ? `app ${random(size)}` : null, (id) => `${id} ${"Verwaltung der Auftragsbestätigungen ".repeat(random(3))}`.trim());
      assertReadable(layout);
      // Every line points at who gets the data, and only at them.
      for (const { label, heads } of layout.arrows) if (label) assert.equal(heads.length, label.line.back ? 2 : 1);
      for (const line of linesOf(wayThrough(connections))) assert.ok(line.interfaceIds.length);
    }
  });
});

describe("helpers of the layout", () => {
  it("count the rows of a text as a browser wraps it", () => {
    assert.deepEqual(["Shop", "Order Management", "Order Management System", "Kundenkommunikationsplattform"].map((text) => rowsOf(text, 16)), [1, 1, 2, 2]);
    assert.equal(rowsOf("an Kundenkommunikationsplattform", 16), 3);
  });

  it("move boxes as little as possible to keep their distances", () => {
    assert.deepEqual(spread([0, 0, 50], [0, 10, 10]), [-5, 5, 50]);
    assert.deepEqual(spread([5, 0], [0, 10]), [-2.5, 7.5]);
  });

  it("say in words what a box is", () => {
    assert.deepEqual(marksOf({ name: "Mail", external: true, delta: "new" }, { leading: true, broker: false }), ["Leading application", "Outside (SaaS)", "+ Introduced"]);
    assert.deepEqual(marksOf({ name: "Broker", external: false, delta: "unchanged" }, { leading: false, broker: true }), ["Passes it on"]);
  });
});

describe("the picture of a flow", () => {
  const view = (from: string, to: string, more: Partial<FlowStepView> = {}): FlowStepView => ({ step: {} as FlowStepView["step"], number: "1", from, to, bothWays: false, via: null, ...more });

  it("has the applications in the order in which the flow reaches them", () => {
    assert.deepEqual(columnsOf([[view("shop", "shop")], [view("shop", "mail", { via: "broker" }), view("shop", "billing")], [view("billing", "shop")]]), ["shop", "broker", "mail", "billing"]);
    assert.ok(MAX_COLUMNS >= 6 && MAX_COLUMNS <= 8);
  });

  it("points in the direction of the data", () => {
    const columns = ["shop", "billing", "mail"];
    assert.deepEqual(arrowsOf(view("shop", "mail"), columns), [{ start: 0, end: 2, back: false, through: null }]);
    assert.deepEqual(arrowsOf(view("mail", "billing", { bothWays: true }), columns), [{ start: 2, end: 1, back: true, through: null }]);
    assert.deepEqual(arrowsOf(view("shop", "shop"), columns), []);
  });

  it("leads through the broker, wherever its column is", () => {
    const columns = ["shop", "broker", "billing", "mail"];
    assert.deepEqual(arrowsOf(view("mail", "shop", { via: "broker" }), columns), [{ start: 3, end: 0, back: false, through: 1 }]);
    const around = view("billing", "mail", { via: "broker" });
    assert.deepEqual(arrowsOf(around, columns), [{ start: 2, end: 1, back: false, through: null }, { start: 1, end: 3, back: false, through: null }]);
    assert.deepEqual(rangeOf(around, columns), [1, 3]);
  });

  it("knows a step that takes the place of another one from two at the same time", () => {
    const over = (interfaceId: string | null, from: string, to: string) => view(from, to, { step: { interfaceId } as FlowStepView["step"] });
    const changes: Record<string, DeltaStatus> = { shop: "unchanged", oldErp: "removed", newErp: "new", orders: "unchanged", oldOrders: "removed", newOrders: "new" };
    const replaces = (...stage: FlowStepView[]) => isReplacement(stage, (id) => changes[id]);
    const [before, after] = [over("oldOrders", "shop", "mail"), over("newOrders", "shop", "mail")];
    assert.ok(replaces(before, after) && replaces(after, before));
    assert.ok(replaces(over("orders", "shop", "oldErp"), over("orders", "newErp", "shop")), "an interface of both states that leads to an application of one");
    assert.ok(replaces(over(null, "oldErp", "oldErp"), over(null, "newErp", "newErp")), "inside an application");
    assert.ok(!replaces(before, over("orders", "shop", "mail")), "both happen today");
    assert.ok(!replaces(before, after, after), "two of them in the target state");
    assert.ok(!replaces(before, over("orders", "oldErp", "newErp")), "moving the data from the old to the new one is no replacement");
    assert.ok(!isReplacement([before, after], () => undefined), "only the delta view knows");
  });
});

/** The diagrams as a browser gets them: tags for `html`, only the words for `text`. */
function render(diagrams: Diagrams) {
  const root = fileURLToPath(new URL("..", import.meta.url)); // import.meta.dirname needs Node.js 20.11
  const pages: Record<string, string> = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "tests/render-diagrams.tsx"], { cwd: root, input: JSON.stringify(diagrams) }).toString());
  return (name: string) => ({ html: pages[name], text: textOf(pages[name]) });
}
const textOf = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").replaceAll(" ,", ",");
const count = (text: string, part: string) => text.split(part).length - 1;

describe("what the diagrams say", () => {
  const applications = {
    shop: { name: "Shop", external: false }, billing: { name: "Billing", external: false }, mail: { name: "Mail service", external: true }, broker: { name: "Broker", external: false },
    ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`branch${i}`, { name: `Branch ${i}`, external: false }])),
  };
  const objects = { order: { name: "Order", classification: "Confidential" as const, personalData: true } };
  const interfaces = { orders: "Order API", mails: "Mail API" };
  const step = (number: string, name: string, from: string, to: string, more: Partial<FlowStepView> & { interfaceId?: string; dataObjectId?: string } = {}): FlowStepView => {
    const { interfaceId = null, dataObjectId = null, ...view } = more;
    return { step: { id: number, name, interfaceId, dataObjectId } as FlowStepView["step"], number, from, to, bothWays: false, via: null, ...view };
  };
  const stages = [
    [step("1", "Check the cart", "shop", "shop")],
    [step("2a", "Send the order", "shop", "billing", { interfaceId: "orders", dataObjectId: "order" }), step("2b", "Confirm", "shop", "mail", { interfaceId: "mails", via: "broker", bothWays: true })],
  ];
  const hub = (branches: number) => [Array.from({ length: branches }, (_, i) => step(`1${i}`, `Send prices ${i}`, "shop", `branch${i}`))];
  const object = { id: "order", ...objects.order };
  const names = { applications, objects, interfaces };
  const events = wayThrough([["shop", "billing", { id: "orders" }], ["billing", "mail", { id: "mails", via: "broker" }]], "shop");
  const page = render({
    flow: { flow: { stages, ...names, observed: { orders: "seen", mails: "not checked" } } },
    unknown: { flow: { stages, ...names } },
    changed: { flow: { stages, ...names, deltas: { orders: "new", mails: "unchanged" } } },
    replaced: { flow: { stages, ...names, deltas: { orders: "new", mails: "removed" } } },
    eight: { flow: { stages: hub(7), ...names } },
    nine: { flow: { stages: hub(8), ...names } },
    empty: { flow: { stages: [], ...names } },
    way: { way: { way: events, object, applications, interfaces } },
    wayChanged: { way: { way: events, object, applications, interfaces, deltas: { orders: "removed", mails: "unchanged" } } },
    alone: { way: { way: wayThrough([], "shop"), object, applications, interfaces } },
    aside: { way: { way: wayThrough([["billing", "mail", { id: "mails" }]], "shop"), object, applications, interfaces } },
    nobody: { way: { way: wayThrough([]), object, applications, interfaces } },
  });
  /** The picture and the list next to it, of which a page shows one. */
  const partsOf = (name: string) => {
    const [picture, list] = page(name).html.split(/<ol aria-label="Steps" class="flex flex-col gap-2/);
    return { picture: textOf(picture), list: textOf(`<ol ${list}`) };
  };

  it("is the same in the picture of a flow and in the list for a narrow screen", () => {
    const { picture, list } = partsOf("flow");
    for (const part of [picture, list]) {
      for (const words of ["Check the cart", "Send the order", "Confirm", "Order API", "passed on by Broker", "Order · Confidential, contains personal data", "Outside (SaaS)"]) assert.ok(part.includes(words), `${words} is missing in: ${part}`);
      for (const number of ["1", "2a", "2b"]) assert.ok(part.includes(` ${number} `), number);
      assert.equal(count(part, "At the same time"), 1);
    }
    assert.match(picture, /Shop to Billing .*Shop and Mail service, both ways/);
    assert.ok(picture.includes("in Shop") && list.includes("In Shop"));
    assert.ok(picture.includes("Broker Passes it on"));
  });

  it("leads to the interface, the data object and the applications", () => {
    for (const link of ["/interfaces/orders", "/data-objects/order", "/applications/shop", "/applications/broker"]) assert.ok(page("flow").html.includes(`href="${link}"`), link);
    for (const link of ["/interfaces/orders", "/interfaces/mails", "/applications/shop", "/applications/broker"]) assert.ok(page("way").html.includes(`href="${link}"`), link);
  });

  it("mentions calls only when something is known about them", () => {
    assert.deepEqual([partsOf("flow").picture, partsOf("flow").list, page("unknown").text].map((text) => count(text, "Seen")), [1, 1, 0]);
    assert.ok(!/not checked/i.test(page("flow").text));
  });

  it("says what changes, not only in colour", () => {
    assert.deepEqual([partsOf("changed").picture, partsOf("changed").list, page("flow").text].map((text) => count(text, "+ Introduced")), [1, 1, 0]);
    assert.ok(page("wayChanged").text.includes("− Order API (decommissioned)"));
    assert.ok(!page("way").text.includes("decommissioned"));
  });

  it("does not say that a planned step happens at the same time as the one it replaces", () => {
    const { picture, list } = partsOf("replaced");
    for (const part of [picture, list]) assert.deepEqual([count(part, "At the same time"), count(part, "One replaces the other")], [0, 1]);
    assert.ok(page("changed").text.includes("At the same time"), "the other one stays");
  });

  it("lists the steps when there are too many applications to stand next to each other", () => {
    assert.ok(partsOf("eight").picture.includes("Send prices 6"));
    const { picture, list } = partsOf("nine");
    assert.equal(picture.trim(), "This flow goes through 9 applications. That is too many to draw next to each other, so its steps are listed.");
    assert.ok(list.includes("Send prices 7"));
    assert.match(page("empty").text, /no step to draw/);
  });

  it("names every connection of a way with its direction", () => {
    const { text } = page("way");
    for (const words of ["Shop Leading application", "Mail service Outside (SaaS)", "Shop to Billing, over Order API", "Billing to Mail service, passed on by Broker, over Mail API"]) assert.ok(text.includes(words), `${words} is missing in: ${text}`);
    // The list for a narrow screen.
    assert.match(text, /Billing over Order API .*Mail service · Outside \(SaaS\) over Mail API, passed on by Broker/);
  });

  it("explains a data object nobody passes on", () => {
    assert.match(page("alone").text, /Shop Leading application Only Shop has it: no interface carries it/);
    assert.match(page("aside").text, /Shop is the leading application, but no interface carries Order to or from it/);
    assert.match(page("nobody").text, /Nobody has it in this architecture state/);
  });
});

describe("the ways of all data objects", () => {
  const app = (id: string, more: Partial<WaysModel["applications"][number]> = {}) => ({ id, name: `${id} app`, hostingModel: "Cloud" as const, architectureState: "Both" as const, secret: "x", ...more });
  const iface = (id: string, sourceApplicationId: string, targetApplicationId: string, more: Partial<WaysModel["interfaces"][number]> = {}) => ({ id, name: `${id} api`, sourceApplicationId, targetApplicationId, viaApplicationId: null, architectureState: "Both" as const, secret: "x", ...more });
  const object = (id: string, more: Partial<WaysModel["dataObjects"][number]> = {}) => ({ id, name: id, classification: "Internal" as const, personalData: false, leadingApplicationId: null, secret: "x", ...more });
  const link = (interfaceId: string, dataObjectId: string) => ({ id: `${interfaceId}-${dataObjectId}`, interfaceId, dataObjectId, direction: "Source to target" as const, secret: "x" });
  const model = {
    applications: [app("shop"), app("billing"), app("mail", { hostingModel: "SaaS" }), app("gateway", { hostingModel: "SaaS" }), app("old", { architectureState: "As-Is" }), app("unused")],
    interfaces: [iface("bill", "shop", "billing"), iface("news", "shop", "mail"), iface("pay", "billing", "shop", { viaApplicationId: "gateway" }), iface("export", "old", "billing", { architectureState: "As-Is" }), iface("silent", "shop", "unused")],
    dataObjects: [object("Order"), object("Customer", { classification: "Confidential", personalData: true }), object("Payment", { classification: "Restricted" }), object("Stock", { leadingApplicationId: "old" }), object("Idea")],
    interfaceDataObjects: [link("bill", "Order"), link("news", "Customer"), link("pay", "Payment"), link("export", "Stock")],
  };
  const found = (filters: Partial<typeof NO_FILTERS>, mode: Parameters<typeof waysIn>[1] = "as-is") => waysIn(model, mode, { ...NO_FILTERS, ...filters }).map((way) => way.object.name);

  it("can be searched by everything on the way", () => {
    assert.equal(found({}).length, 5);
    assert.deepEqual([found({ q: "order" }), found({ q: "MAIL" }), found({ q: "pay api" }), found({ q: "shop nothing" })], [["Order"], ["Customer"], ["Payment"], []]);
    assert.deepEqual([found({ application: "billing app" }), found({ application: "gateway app" })], [["Order", "Payment", "Stock"], ["Payment"]]);
  });

  it("can be limited to what is confidential, about people, or goes outside", () => {
    assert.deepEqual([found({ classification: "Restricted" }), found({ personal: true })], [["Payment"], ["Customer"]]);
    // To a SaaS, or through one.
    assert.deepEqual(found({ outside: true }), ["Customer", "Payment"]);
  });

  it("follow the architecture state", () => {
    const edges = (mode: Parameters<typeof waysIn>[1]) => waysIn(model, mode).find((way) => way.object.name === "Stock")!.way;
    assert.deepEqual([edges("as-is").edges.length, edges("delta").edges.length, edges("to-be").edges.length], [1, 1, 0]);
    assert.deepEqual(edges("to-be").applicationIds, []);
    assert.deepEqual(found({ application: "old app" }, "to-be"), []);
  });

  it("go only over interfaces of which both ends exist in the architecture state", () => {
    const more = {
      ...model,
      applications: [...model.applications, app("next", { architectureState: "To-Be" })],
      interfaces: [...model.interfaces, iface("sync", "shop", "next"), iface("migration", "old", "next")],
      interfaceDataObjects: [link("sync", "Order"), link("migration", "Stock")],
    };
    const carriers = (mode: Parameters<typeof waysIn>[1]) => waysIn(more, mode).flatMap(({ way }) => way.edges.flatMap((edge) => edge.interfaceIds));
    assert.deepEqual([carriers("as-is"), carriers("to-be"), carriers("delta")], [[], ["sync"], ["sync", "migration"]]);
  });

  it("say what changes in the delta view only", () => {
    assert.deepEqual(diagramNames(model, "as-is").applications.old, { name: "old app", external: false });
    assert.equal(diagramNames(model, "as-is").deltas, undefined);
    const { applications, deltas } = diagramNames(model, "delta");
    assert.deepEqual([applications.old.delta, applications.shop.delta, deltas!.export, deltas!.bill], ["removed", "unchanged", "removed", "unchanged"]);
  });

  it("send the browser no more than the pictures need", () => {
    const all = waysModel(model);
    assert.ok(!JSON.stringify(all).includes("secret"));
    assert.deepEqual([all.applications.map(({ id }) => id), all.interfaces.map(({ id }) => id)], [["shop", "billing", "mail", "gateway", "old"], ["bill", "news", "pay", "export"]]);
    const one = waysModel(model, "Payment");
    assert.deepEqual([one.dataObjects.length, one.interfaces.map(({ id }) => id), one.applications.map(({ id }) => id)], [1, ["pay"], ["shop", "billing", "gateway"]]);
  });
});
