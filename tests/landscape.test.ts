import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applicationGraph, dependencyLayout, focusOn, laneLayout, type ApplicationFilters } from "../src/components/landscape/applications";
import { columnsOf } from "../src/components/landscape/columns";
import { landscapeData, type LandscapeData, type MapApp, type MapInterface } from "../src/components/landscape/data";
import { curve, labelSize, placeLabels, ports, svgPath, type Box, type Point, type Size } from "../src/components/landscape/layout";
import { labelOf, logicalGraph, type LogicalFilters } from "../src/components/landscape/logical";
import { logicalLayout } from "../src/components/landscape/logical-layout";
import { edgeLabel, environmentsOf, INTERNET, physicalGraph, subtitleOf, titleOf, type PhysicalGraph } from "../src/components/landscape/physical";
import { physicalLayout } from "../src/components/landscape/physical-layout";
import type { LoadedModel } from "../src/lib/data/portfolio";
import type { ViewMode } from "../src/lib/delta";
import type { DataDirection, Environment } from "../src/lib/domain";
import { pathsOf, type Deployment } from "../src/lib/runtime";

// Records are named by their id, which keeps the expectations readable.
const app = (id: string, more: Partial<MapApp> = {}): MapApp => ({
  id,
  name: id,
  businessDomain: "Sales",
  criticality: "Tier 2",
  lifecycleStatus: "Active",
  architectureState: "Both",
  hostingModel: "Cloud",
  riskLevel: "none",
  riskScore: 0,
  delta: more.architectureState === "To-Be" ? "new" : more.architectureState === "As-Is" ? "removed" : "unchanged",
  findings: [],
  ...more,
});
const iface = (id: string, sourceApplicationId: string, targetApplicationId: string, more: Partial<MapInterface> = {}): MapInterface => ({
  id,
  name: id,
  sourceApplicationId,
  targetApplicationId,
  viaApplicationId: null,
  protocol: null,
  integrationPattern: "Synchronous API",
  direction: "Unidirectional",
  architectureState: "Both",
  dataFlow: null,
  ...more,
});
const asset = (id: string, assetType: LandscapeData["assets"][number]["assetType"] = "Server") => ({ id, name: id, assetType, environment: "Prod" as const, location: null });
const hosted = (applicationId: string, assetId: string, more: Partial<LandscapeData["applicationAssets"][number]> = {}): LandscapeData["applicationAssets"][number] => ({ id: `${applicationId}-${assetId}`, applicationId, assetId, role: null, environment: "Prod", entryApplicationId: null, architectureState: "Both", ...more });
const runs = (applicationId: string, assetId: string | null, more: Partial<Deployment> = {}): Deployment => ({
  applicationId,
  assetId,
  environment: "Prod",
  state: "Both",
  role: null,
  addresses: [],
  entryApplicationId: null,
  proxy: null,
  found: false,
  ...more,
});
const data = (more: Partial<LandscapeData>): LandscapeData => ({
  apps: [],
  interfaces: [],
  technologies: [],
  assets: [],
  applicationTechnologies: [],
  applicationAssets: [],
  dataObjects: [],
  interfaceDataObjects: [],
  deployments: [],
  domains: [],
  ...more,
});

const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const assertApart = (boxes: Map<string, Box>) => {
  const all = [...boxes];
  for (const [i, [a, first]] of all.entries()) for (const [b, second] of all.slice(i + 1)) assert.ok(!overlap(first, second), `${a} covers ${b}`);
};
const sized = (positions: Map<string, Point>, size: (id: string) => Size) => new Map([...positions].map(([id, { x, y }]): [string, Box] => [id, { x, y, ...size(id) }]));

describe("the view of applications", () => {
  const model = data({
    apps: [app("shop"), app("erp", { businessDomain: "Finance", criticality: "Tier 1", riskLevel: "high" }), app("old", { lifecycleStatus: "Retired" }), app("next", { architectureState: "To-Be", lifecycleStatus: "Planned" }), app("crm", { architectureState: "As-Is" })],
    interfaces: [iface("shop-erp", "shop", "erp"), iface("shop-old", "shop", "old"), iface("next-erp", "next", "erp"), iface("crm-erp", "crm", "erp"), iface("later", "shop", "erp", { architectureState: "To-Be" })],
    technologies: [{ id: "node", label: "Node.js 22", standardizationStatus: "Approved", eol: "supported" }, { id: "java", label: "Java 8", standardizationStatus: "Sunset", eol: "expired" }],
    applicationTechnologies: [{ applicationId: "shop", technologyId: "node" }, { applicationId: "old", technologyId: "java" }],
    assets: [asset("web-1")],
    applicationAssets: [hosted("shop", "web-1"), hosted("shop", "web-1", { environment: "Dev" })],
    domains: ["Sales", "Finance"],
  });
  const filters: ApplicationFilters = { mode: "as-is", domain: "", criticality: "", lifecycle: "operational", highRisk: false, technologies: false, assets: false };
  const shown = (more: Partial<ApplicationFilters>) => {
    const graph = applicationGraph(model, { ...filters, ...more });
    return [graph.apps.map((a) => a.id).join(" "), graph.interfaces.map((i) => i.id).join(" ")];
  };

  it("shows one architecture state, or both, and only interfaces with both ends", () => {
    assert.deepEqual(shown({}), ["shop erp crm", "shop-erp crm-erp"]);
    assert.deepEqual(shown({ mode: "to-be" }), ["shop erp next", "shop-erp next-erp later"]);
    assert.deepEqual(shown({ mode: "delta" }), ["shop erp next crm", "shop-erp next-erp crm-erp later"]);
  });

  it("filters", () => {
    assert.deepEqual(shown({ lifecycle: "all" }), ["shop erp old crm", "shop-erp shop-old crm-erp"]);
    assert.deepEqual(shown({ lifecycle: "Retired" }), ["old", ""]);
    assert.deepEqual(shown({ domain: "Finance" }), ["erp", ""]);
    assert.deepEqual(shown({ criticality: "Tier 2" }), ["shop crm", ""]);
    assert.deepEqual(shown({ highRisk: true }), ["erp", ""]);
  });

  it("adds technologies and assets of the applications shown, each line once", () => {
    const graph = applicationGraph(model, { ...filters, technologies: true, assets: true });
    assert.deepEqual([graph.technologies.map((t) => t.id), graph.assets.map((a) => a.id)], [["node"], ["web-1"]]);
    // On the same server in two environments is still one line.
    assert.deepEqual(graph.uses.map((use) => use.id), ["at:shop:node", "aa:shop:web-1"]);
  });

  it("lays out along the interfaces, or in a lane per domain", () => {
    const graph = applicationGraph(model, { ...filters, technologies: true });
    const size = (id: string) => (id.startsWith("tech:") ? { width: 170, height: 34 } : { width: 210, height: 64 });
    const positions = dependencyLayout(graph);
    assert.ok(positions.get("shop")!.x < positions.get("erp")!.x, "from left to right");
    assertApart(sized(positions, size));

    const { positions: inLanes, lanes } = laneLayout(graph, model.domains);
    assert.deepEqual(lanes.map((lane) => lane.label), ["Sales", "Finance", "Technologies"]);
    assert.equal(inLanes.get("shop")!.x, inLanes.get("crm")!.x);
    assert.ok(inLanes.get("crm")!.y < inLanes.get("shop")!.y, "by name");
    assertApart(sized(inLanes, size));
  });

  it("keeps the surroundings of the selection bright", () => {
    const graph = applicationGraph(model, filters);
    const focus = focusOn(graph, { type: "app", id: "shop" }, null, true);
    assert.deepEqual([[...focus!.nodes!].sort(), [...focus!.edges]], [["erp", "shop"], ["shop-erp"]]);
    assert.deepEqual(focusOn(graph, { type: "interface", id: "crm-erp" }, null, false), { nodes: null, edges: new Set(["crm-erp"]) });
    assert.equal(focusOn(graph, { type: "app", id: "old" }, null, true), null, "not on the map");
    const affected = [{ id: "crm", path: [{ id: "crm-erp" }] }] as unknown as Parameters<typeof focusOn>[2];
    assert.deepEqual([...focusOn(graph, { type: "app", id: "erp" }, affected, true)!.nodes!], ["erp", "crm"]);
    assert.ok(focusOn(graph, { type: "app", id: "old" }, affected, true), "what only a filter hides still has an impact");
    assert.equal(focusOn(graph, { type: "app", id: "next" }, affected, false), null);
  });
});

describe("the logical view", () => {
  const objects = [
    { id: "customer", name: "Customer", classification: "Confidential" as const, personalData: true },
    { id: "order", name: "Order", classification: "Internal" as const, personalData: false },
    { id: "price", name: "Price", classification: "Public" as const, personalData: false },
    { id: "card", name: "Card", classification: "Restricted" as const, personalData: true },
  ];
  const carries = (interfaceId: string, dataObjectId: string, direction: DataDirection = "Source to target") => ({ id: `${interfaceId}:${dataObjectId}`, interfaceId, dataObjectId, direction });
  const all: LogicalFilters = { mode: "as-is", dataObject: "", classification: "", personalData: false, undescribed: true };
  const model = (interfaces: MapInterface[], links: LandscapeData["interfaceDataObjects"], apps = ["shop", "erp", "crm"].map((id) => app(id))) =>
    data({ apps, interfaces, dataObjects: objects, interfaceDataObjects: links });
  const lines = (source: LandscapeData, more: Partial<LogicalFilters> = {}) => logicalGraph(source, { ...all, ...more }).edges.map((e) => `${e.from}${e.bothWays ? "<>" : e.classification ? ">" : "-"}${e.to}: ${e.carried.map((c) => c.object.id).join(" ")}`);

  it("draws one arrow per pair and direction, where the data goes and not where the call goes", () => {
    const source = model([iface("a", "shop", "erp"), iface("b", "shop", "erp"), iface("c", "erp", "shop")], [carries("a", "order"), carries("a", "customer", "Target to source"), carries("b", "price"), carries("c", "card")]);
    assert.deepEqual(lines(source), ["shop>erp: order price", "erp>shop: card customer"]);
    const [there, back] = logicalGraph(source, all).edges;
    assert.deepEqual(there.interfaces.map((i) => i.id), ["a", "b"]);
    assert.deepEqual([there.classification, there.personalData, back.classification, back.personalData], ["Internal", false, "Restricted", true]);
    assert.deepEqual(back.carried.map((c) => [c.object.id, c.interfaces.map((i) => i.id)]), [["card", ["c"]], ["customer", ["a"]]]);
  });

  it("draws the same data in both directions as one line, and otherwise says for each direction what goes there", () => {
    assert.deepEqual(lines(model([iface("a", "shop", "erp")], [carries("a", "order", "Both ways")])), ["erp<>shop: order"]);
    assert.deepEqual(lines(model([iface("a", "shop", "erp")], [carries("a", "order", "Both ways"), carries("a", "price")])), ["shop>erp: order price", "erp>shop: order"]);
  });

  it("names the two most confidential objects and counts the rest", () => {
    const [edge] = logicalGraph(model([iface("a", "shop", "erp")], ["price", "order", "customer", "card"].map((id) => carries("a", id))), all).edges;
    assert.deepEqual(labelOf(edge), { text: "Card, Customer +2", note: "Restricted · personal data" });
    assert.deepEqual(labelOf(logicalGraph(model([iface("a", "shop", "erp")], [carries("a", "order")]), all).edges[0]), { text: "Order", note: "Internal" });
  });

  it("shows interfaces that do not say what they carry, until they are switched off or a filter asks for certain data", () => {
    const source = model([iface("a", "shop", "erp"), iface("b", "shop", "crm"), iface("c", "crm", "shop")], [carries("a", "order")]);
    assert.deepEqual(lines(source), ["shop>erp: order", "shop-crm: "]);
    assert.equal(labelOf(logicalGraph(source, all).edges[1]), null);
    for (const more of [{ undescribed: false }, { dataObject: "order" }, { classification: "Internal" }]) assert.deepEqual(lines(source, more), ["shop>erp: order"]);
    const hidden = logicalGraph(source, { ...all, undescribed: false });
    assert.deepEqual([hidden.undescribed, hidden.apps.map((a) => a.id)], [2, ["shop", "erp"]]);
  });

  it("filters by data object, classification and personal data", () => {
    const source = model([iface("a", "shop", "erp"), iface("b", "erp", "crm")], [carries("a", "order"), carries("a", "customer"), carries("b", "card"), carries("b", "price")]);
    assert.deepEqual(lines(source, { dataObject: "customer" }), ["shop>erp: customer"]);
    assert.deepEqual(lines(source, { classification: "Public" }), ["erp>crm: price"]);
    assert.deepEqual(lines(source, { personalData: true }), ["shop>erp: customer", "erp>crm: card"]);
    assert.deepEqual(lines(source, { personalData: true, classification: "Internal" }), []);
  });

  it("follows the architecture state", () => {
    const apps = [app("shop"), app("erp"), app("crm", { architectureState: "To-Be" }), app("old", { lifecycleStatus: "Retired" })];
    const source = model(
      [iface("now", "shop", "erp", { architectureState: "As-Is" }), iface("then", "shop", "erp", { architectureState: "To-Be" }), iface("new", "erp", "crm", { architectureState: "To-Be" }), iface("gone", "erp", "shop", { architectureState: "As-Is" }), iface("off", "shop", "old")],
      [carries("now", "order"), carries("then", "customer"), carries("new", "price"), carries("gone", "price"), carries("off", "price")],
      apps,
    );
    assert.deepEqual(lines(source), ["shop>erp: order", "erp>shop: price"]);
    assert.deepEqual(lines(source, { mode: "to-be" }), ["shop>erp: customer", "erp>crm: price"]);
    const delta = logicalGraph(source, { ...all, mode: "delta" }).edges;
    assert.deepEqual(delta.map((e) => [e.id, e.delta, labelOf(e)!.text]), [["shop>erp", "modified", "Customer, Order"], ["erp>crm", "new", "+ Price"], ["erp>shop", "removed", "− Price"]]);
    assert.ok(logicalGraph(source, all).edges.every((e) => e.delta === "unchanged"), "outside the delta view nothing is a change");
  });
});

describe("the physical view", () => {
  const show = (source: LandscapeData, mode: ViewMode = "as-is", environment: Environment = "Prod") => physicalGraph(source, { mode, environment });
  const placed = ({ places }: PhysicalGraph) => Object.fromEntries(places.map((place) => [titleOf(place), place.runs.map((run) => run.app.id).join(" ")]));
  const named = ({ edges }: PhysicalGraph) => edges.map((e) => `${e.id.replace(">", " > ")}${edgeLabel(e) ? `: ${edgeLabel(e)}` : ""}`).sort();
  const servers = [asset("web-1"), asset("web-2"), asset("db-1", "Storage")];

  it("groups by server; an application can be on several", () => {
    const graph = show(data({ apps: [app("shop"), app("erp")], assets: servers, deployments: [runs("shop", "web-1", { proxy: "Traefik 3" }), runs("shop", "web-2"), runs("erp", "web-1")] }));
    assert.deepEqual(placed(graph), { "web-1": "erp shop", "web-2": "shop" });
    assert.deepEqual(graph.places.map((place) => place.proxy), ["Traefik 3", null]);
  });

  it("shows one environment at a time, production first", () => {
    const source = data({
      apps: [app("shop"), app("erp")],
      assets: servers,
      interfaces: [iface("orders", "shop", "erp")],
      deployments: [runs("shop", "web-2", { environment: "Dev" }), runs("shop", "web-1"), runs("erp", "web-1"), runs("erp", "web-2", { environment: "Dev" })],
    });
    assert.deepEqual(environmentsOf(source.deployments), ["Prod", "Dev"]);
    assert.deepEqual(named(show(source)), ["shop@web-1 > erp@web-1"]);
    assert.deepEqual(named(show(source, "as-is", "Dev")), ["shop@web-2 > erp@web-2"]);
    assert.deepEqual(show(source, "as-is", "Staging").places, []);
  });

  it("keeps apart who runs elsewhere and of whom nobody has said it", () => {
    const graph = show(
      data({
        apps: [app("shop"), app("mail", { hostingModel: "SaaS" }), app("crm"), app("lonely"), app("off", { lifecycleStatus: "Retired" })],
        assets: servers,
        interfaces: [iface("mails", "shop", "mail"), iface("export", "crm", "shop")],
        deployments: [runs("shop", "web-1")],
      }),
    );
    assert.deepEqual(placed(graph), { "web-1": "shop", "External services": "mail", "Server not known": "crm" });
    assert.deepEqual(graph.unplaced.map((a) => a.id), ["crm", "lonely"], "neither SaaS nor what is switched off");
  });

  it("leads from the Internet to the server of a public address, or first to what stands in front", () => {
    const graph = show(
      data({
        apps: [app("shop"), app("api"), app("db"), app("cdn", { hostingModel: "SaaS" })],
        assets: servers,
        deployments: [
          runs("shop", "web-1", { addresses: ["https://shop.example.com"], entryApplicationId: "cdn" }),
          runs("api", "web-1", { addresses: ["http://api.example.com", "https://api.example.com"] }),
          runs("db", "web-2", { addresses: ["db.internal:5432"] }),
        ],
      }),
    );
    assert.deepEqual(named(graph), ["cdn@front > shop@web-1", "internet > cdn@front: shop.example.com", "internet > web-1: 2 addresses · not encrypted"]);
    assert.deepEqual(placed(graph), { "In front": "cdn", "web-1": "api shop", "web-2": "db" });
  });

  it("draws a line from what stands in front also when nobody has entered an address", () => {
    const graph = show(data({ apps: [app("shop"), app("cdn", { hostingModel: "SaaS" })], assets: servers, deployments: [runs("shop", "web-1", { entryApplicationId: "cdn" })] }));
    assert.deepEqual([named(graph), graph.edges[0].reasons.map((r) => r.kind)], [["cdn@front > shop@web-1"], ["entry"]], "none from the Internet, because no public address is known");
  });

  it("leaves names inside a cluster to the inside", () => {
    const graph = show(data({ apps: [app("billing")], assets: servers, deployments: [runs("billing", "web-1", { addresses: ["http://billing.prod.svc:8080"] })] }));
    assert.deepEqual(graph.edges, []);
  });

  it("uses the place of what stands in front when it is known", () => {
    const deployments = [runs("shop", "web-1", { addresses: ["shop.example.com"], entryApplicationId: "gateway" }), runs("gateway", "web-2")];
    assert.deepEqual(named(show(data({ apps: [app("shop"), app("gateway")], assets: servers, deployments }))), ["gateway@web-2 > shop@web-1", "internet > gateway@web-2: shop.example.com"]);
  });

  it("says when a call is only possible, passed on or not encrypted", () => {
    const source = data({
      apps: [app("shop"), app("erp"), app("broker")],
      assets: servers,
      interfaces: [iface("orders", "shop", "erp", { protocol: "HTTP" }), iface("events", "erp", "shop", { protocol: "AMQP", viaApplicationId: "broker" })],
      deployments: [runs("shop", "web-1"), runs("erp", "web-1"), runs("erp", "web-2"), runs("broker", "web-2")],
    });
    const graph = show(source);
    assert.deepEqual(named(graph), [
      "broker@web-2 > shop@web-1: AMQP",
      "erp@web-1 > broker@web-2: AMQP",
      "erp@web-2 > broker@web-2: AMQP",
      "shop@web-1 > erp@web-1: HTTP · not encrypted · possible",
      "shop@web-1 > erp@web-2: HTTP · not encrypted · possible",
    ]);
    assert.deepEqual(graph.edges.filter((e) => !e.certain).map((e) => e.target), ["erp@web-1", "erp@web-2"]);
  });

  it("is not sure either when what passes it on runs in several places, and never leads through its database", () => {
    const source = (broker: Deployment[]) =>
      data({ apps: [app("shop"), app("erp"), app("broker")], assets: servers, interfaces: [iface("events", "erp", "shop", { viaApplicationId: "broker" })], deployments: [runs("shop", "web-1"), runs("erp", "web-1"), ...broker] });
    const lines = (from: LandscapeData) => show(from).edges.filter((e) => e.reasons.some((r) => r.kind === "interface")).map((e) => `${e.id} ${e.certain}`).sort();
    assert.deepEqual(lines(source([runs("broker", "web-2"), runs("broker", "db-1", { role: "Database" })])), ["broker@web-2>shop@web-1 true", "erp@web-1>broker@web-2 true"]);
    assert.deepEqual(lines(source([runs("broker", "web-1"), runs("broker", "web-2")])), ["broker@web-1>shop@web-1 false", "broker@web-2>shop@web-1 false", "erp@web-1>broker@web-1 false", "erp@web-1>broker@web-2 false"]);
    const twoShops = source([runs("broker", "web-2")]);
    twoShops.deployments.push(runs("shop", "web-2"));
    assert.deepEqual(lines(twoShops), ["broker@web-2>shop@web-1 false", "broker@web-2>shop@web-2 false", "erp@web-1>broker@web-2 true"]);
  });

  it("is as sure as the page of the interface when the other end runs only in other environments", () => {
    const apps = [app("shop"), app("erp"), app("mail", { hostingModel: "SaaS" })];
    const interfaces = [iface("orders", "shop", "erp"), iface("mails", "shop", "mail")];
    const deployments = [runs("shop", "web-1"), runs("shop", "web-1", { environment: "Staging" }), runs("erp", "web-2")];
    assert.deepEqual(named(show(data({ apps, assets: servers, interfaces, deployments }), "as-is", "Staging")), ["shop@web-1 > erp@unknown: possible", "shop@web-1 > mail@external"], "nobody knows which ERP the staging copy calls");
    // The same holds for a place that is only planned, but not for one that is known in both landscapes.
    const known = deployments.map((d) => (d.applicationId === "erp" ? { ...d, state: "To-Be" as const } : d));
    assert.deepEqual(named(show(data({ apps, assets: servers, interfaces, deployments: known }))), ["shop@web-1 > erp@unknown: possible", "shop@web-1 > mail@external"]);
    assert.deepEqual(named(show(data({ apps, assets: servers, interfaces, deployments: known }), "to-be")), ["shop@web-1 > erp@web-2", "shop@web-1 > mail@external"]);
    // A second place that is only planned leaves the way of today certain, on both.
    const second = [...deployments, runs("erp", "web-1", { state: "To-Be" })];
    for (const [mode, environment, planned] of [["as-is", "Prod", known], ["as-is", "Staging", known], ["to-be", "Prod", known], ["as-is", "Prod", second], ["to-be", "Prod", second]] as const) {
      const onPage = pathsOf({ interfaces }, planned).filter((path) => path.environment === environment && path.state !== (mode === "as-is" ? "To-Be" : "As-Is")).map((path) => `${path.interfaceId} ${path.certain}`);
      const onMap = show(data({ apps, assets: servers, interfaces, deployments: planned }), mode, environment).edges.flatMap((e) => e.reasons.flatMap((r) => (r.kind === "interface" ? [`${r.interface.id} ${r.certain}`] : [])));
      assert.deepEqual(onMap.sort(), onPage.sort(), `${mode} ${environment}`);
    }
  });

  it("says that a place is not known here in this architecture state, because it can be known in the other one", () => {
    const { places } = show(data({ apps: [app("shop"), app("erp")], assets: servers, interfaces: [iface("orders", "shop", "erp")], deployments: [runs("shop", "web-1"), runs("erp", "web-2", { state: "To-Be" })] }));
    assert.equal(subtitleOf(places.find((place) => place.kind === "unknown")!), "No IT asset known in this environment and architecture state");
  });

  it("shows an application on a network device without leading calls or data there", () => {
    const deployments = [runs("shop", "web-1"), runs("shop", "fw-1", { role: "Load balancer", serves: "network" }), runs("shop", "db-1", { role: "File share", serves: "data" }), runs("broker", "web-2"), runs("broker", "fw-1", { serves: "network" })];
    const graph = show(data({ apps: [app("shop"), app("broker"), app("erp")], assets: [...servers, asset("fw-1", "Network Device")], interfaces: [iface("i", "erp", "shop", { viaApplicationId: "broker" })], deployments }));
    assert.deepEqual(named(graph), ["broker@web-2 > shop@web-1", "erp@unknown > broker@web-2", "shop@web-1 > shop@db-1"]);
    assert.equal(placed(graph)["fw-1"], "broker shop");
  });

  it("draws several interfaces between two places as one line", () => {
    const [edge] = show(data({ apps: [app("shop"), app("erp")], assets: servers, interfaces: ["HTTPS", "SFTP", "gRPC", "HTTPS"].map((protocol, i) => iface(`i${i}`, "shop", "erp", { protocol })), deployments: [runs("shop", "web-1"), runs("erp", "web-2")] })).edges;
    assert.deepEqual([edge.reasons.length, edgeLabel(edge)], [4, "HTTPS, SFTP +1"]);
  });

  it("shows databases where the data is, and leads calls to the application", () => {
    const source = data({
      apps: [app("shop"), app("erp"), app("bi")],
      assets: servers,
      interfaces: [iface("orders", "shop", "erp"), iface("extract", "erp", "bi", { integrationPattern: "Database Integration" })],
      deployments: [runs("shop", "web-1"), runs("erp", "web-2"), runs("erp", "db-1", { role: "Database" }), runs("bi", "web-1", { role: "Database" })],
    });
    const graph = show(source);
    assert.deepEqual(named(graph), ["erp@db-1 > bi@web-1", "erp@web-2 > erp@db-1", "shop@web-1 > erp@web-2"]);
    assert.deepEqual(graph.edges.find((e) => e.target === "erp@db-1")!.reasons.map((r) => r.kind), ["storage"]);
    // Nothing else of it runs anywhere, so this is the application itself.
    assert.deepEqual(graph.places.flatMap((place) => place.runs.filter((run) => run.stores).map((run) => run.id)), ["erp@db-1"]);
  });

  it("shows a move in the state it belongs to, and both ends of it as a change", () => {
    const source = data({
      apps: [app("shop"), app("erp"), app("next", { architectureState: "To-Be" })],
      assets: servers,
      interfaces: [iface("orders", "shop", "erp"), iface("new", "erp", "next", { architectureState: "To-Be" })],
      deployments: [runs("shop", "web-1"), runs("erp", "web-1", { state: "As-Is" }), runs("erp", "web-2", { state: "To-Be" }), runs("next", "web-2", { state: "To-Be" })],
    });
    assert.deepEqual(named(show(source)), ["shop@web-1 > erp@web-1"]);
    assert.deepEqual(named(show(source, "to-be")), ["erp@web-2 > next@web-2", "shop@web-1 > erp@web-2"]);
    const delta = show(source, "delta");
    assert.deepEqual(Object.fromEntries(delta.places.flatMap((place) => place.runs.map((run) => [run.id, run.delta]))), { "shop@web-1": "unchanged", "erp@web-1": "removed", "erp@web-2": "new", "next@web-2": "new" });
    assert.deepEqual(delta.edges.map((e) => [e.id, e.delta, e.certain]).sort(), [["erp@web-2>next@web-2", "new", true], ["shop@web-1>erp@web-1", "removed", true], ["shop@web-1>erp@web-2", "new", true]], "each state on its own is certain");
    assert.ok(show(source).edges.every((e) => e.delta === "unchanged"));
  });

  it("marks a line as modified when only a part of it changes", () => {
    const [edge] = show(data({ apps: [app("shop"), app("erp")], assets: servers, interfaces: [iface("a", "shop", "erp"), iface("b", "shop", "erp", { architectureState: "To-Be" })], deployments: [runs("shop", "web-1"), runs("erp", "web-2")] }), "delta").edges;
    assert.deepEqual([edge.delta, edge.reasons.map((r) => r.delta)], ["modified", ["unchanged", "new"]]);
  });

  it("takes two entries about the same place as one", () => {
    const deployments = [runs("shop", "web-1", { addresses: ["shop.example.com"] }), runs("shop", "web-1", { addresses: ["shop.internal"], entryApplicationId: "cdn", role: "Web shop" })];
    const graph = show(data({ apps: [app("shop"), app("cdn", { hostingModel: "SaaS" })], assets: servers, deployments }));
    const { addresses, role } = graph.places.find((place) => place.id === "web-1")!.runs[0].deployment!;
    assert.deepEqual([addresses, role], [["shop.example.com", "shop.internal"], "Web shop"]);
    assert.deepEqual(graph.edges.map((e) => e.id).sort(), ["cdn@front>shop@web-1", "internet>cdn@front"]);
  });

  it("does not stumble over records that are gone or not part of the state", () => {
    const source = data({
      apps: [app("shop"), app("erp"), app("cdn", { architectureState: "To-Be" })],
      assets: servers,
      interfaces: [iface("orders", "shop", "erp", { viaApplicationId: "cdn" })],
      deployments: [runs("shop", "web-1", { addresses: ["shop.example.com"], entryApplicationId: "cdn" }), runs("erp", "unknown asset"), runs("nobody", "web-1")],
    });
    assert.deepEqual(named(show(source)), ["internet > web-1: shop.example.com", "shop@web-1 > erp@unknown asset"], "without the CDN that does not exist yet");
    assert.deepEqual(placed(show(source)), { "web-1": "shop", "Server not known": "erp" });
  });

  it("names the address that is called, whatever way the data goes", () => {
    const reached = (more: Partial<MapInterface>) => {
      const deployments = [runs("shop", "web-1", { addresses: ["shop.example.com", "shop.internal:5432"] }), runs("erp", "web-2", { addresses: ["https://erp.example.com"] }), runs("broker", "db-1", { addresses: ["broker.internal:9092"] })];
      const { edges } = show(data({ apps: [app("shop"), app("erp"), app("broker")], assets: servers, interfaces: [iface("i", "shop", "erp", more)], deployments }));
      return edges.flatMap((e) => e.reasons.flatMap((r) => (r.kind === "interface" ? [`${e.id.replace(/@[^>]*/g, "")} ${r.addresses.join()} ${r.protocol}`] : []))).sort();
    };
    assert.deepEqual(reached({ protocol: null }), ["shop>erp https://erp.example.com https"]);
    assert.deepEqual(reached({ protocol: null, integrationPattern: "Database Integration" }), ["shop>erp shop.internal:5432 null"], "the reader calls the database, not the website");
    assert.deepEqual(reached({ protocol: null, integrationPattern: "Event Streaming", viaApplicationId: "broker" }), ["broker>erp  null", "shop>broker broker.internal:9092 null"], "the target fetches from the broker");
    assert.deepEqual(reached({ protocol: null, integrationPattern: "Event Streaming", viaApplicationId: "gone" }), ["shop>erp https://erp.example.com https"]);
    // So the website of a receiver never makes a line look unencrypted that does not lead there.
    const deployments = [runs("shop", "web-1"), runs("erp", "web-2", { addresses: ["http://erp.lan"] }), runs("broker", "db-1")];
    const warned = (more: Partial<MapInterface>) => named(show(data({ apps: [app("shop"), app("erp"), app("broker")], assets: servers, interfaces: [iface("i", "shop", "erp", more)], deployments }))).filter((line) => /not encrypted/.test(line)).length;
    assert.deepEqual([warned({}), warned({ integrationPattern: "Database Integration" }), warned({ integrationPattern: "Event Streaming", viaApplicationId: "broker" })], [1, 0, 0]);
  });
});

/** 60 applications and 100 interfaces with four that everybody uses, on 14 servers. */
function largeLandscape(): LandscapeData {
  let seed = 7;
  const random = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const apps = Array.from({ length: 60 }, (_, i) => app(`app-${i}`, { businessDomain: `Domain ${i % 6}`, hostingModel: i % 9 === 8 ? "SaaS" : "Cloud" }));
  const interfaces = Array.from({ length: 100 }, (_, i) => {
    const source = random(60);
    const target = i % 5 < 2 ? [11, 50, 2, 40][random(4)] : random(60);
    return iface(`i-${i}`, `app-${source}`, `app-${target === source ? (target + 1) % 60 : target}`, { protocol: ["HTTPS", "HTTP", "AMQP", null][i % 4] });
  });
  const names = ["Customer", "Order", "Invoice", "Payment", "Product"];
  return data({
    apps,
    interfaces,
    assets: Array.from({ length: 14 }, (_, i) => asset(`srv-${i}`)),
    deployments: apps.flatMap((a, i) =>
      a.hostingModel === "SaaS" ? [] : [runs(a.id, `srv-${i % 12}`, i % 4 ? {} : { addresses: [`${a.id}.example.com`] }), ...(i % 5 ? [] : [runs(a.id, `srv-${12 + (i % 2)}`, { role: "Database" })])],
    ),
    dataObjects: names.map((name, i) => ({ id: name, name, classification: (["Public", "Internal", "Confidential", "Restricted"] as const)[i % 4], personalData: i === 0 })),
    interfaceDataObjects: interfaces.flatMap((i, n) => names.slice(0, n % 4).map((name) => ({ id: `${i.id} ${name}`, interfaceId: i.id, dataObjectId: name, direction: (["Source to target", "Target to source", "Both ways"] as const)[n % 3] }))),
  });
}

describe("the layout", () => {
  const near = (a: Point, box: Box) => a.x >= box.x - 0.01 && a.x <= box.x + box.width + 0.01 && a.y >= box.y - 0.01 && a.y <= box.y + box.height + 0.01;
  const extent = (boxes: Iterable<Box>) => {
    const all = [...boxes];
    return { width: Math.max(...all.map((b) => b.x + b.width)) - Math.min(...all.map((b) => b.x)), height: Math.max(...all.map((b) => b.y + b.height)) - Math.min(...all.map((b) => b.y)) };
  };

  it("counts the steps from the first box, with callers in front, and ends in spite of circles", () => {
    const link = (text: string) => ({ source: text[0], target: text[1] });
    assert.deepEqual([...columnsOf(["a", "b", "c", "d"], ["ab", "bc", "cb", "dc"].map(link))].sort(), [["a", 0], ["b", 1], ["c", 2], ["d", 1]]);
    assert.deepEqual([...columnsOf(["a", "b", "c"], ["ab", "bc", "ca"].map(link)).values()], [0, 1, 2], "nobody is first");
    assert.deepEqual([...columnsOf(["a", "b", "c", "d"], ["ab", "cd", "dc", "db"].map(link))].sort(), [["a", 0], ["b", 1], ["c", 1], ["d", 0]], "d calls b, so it comes before c");
    assert.deepEqual([...columnsOf(["a", "b"], [])], [["a", 0], ["b", 0]]);
  });

  it("spreads lines over the side of a box in the order in which they come", () => {
    const box = { x: 0, y: 0, width: 10, height: 40 };
    const heights = ports([{ line: "low", box, side: "right", towards: 500 }, { line: "high", box, side: "right", towards: -500 }, { line: "alone", box, side: "left", towards: 0 }]);
    assert.ok(heights[1] < heights[0] && heights[2] === 20);
    assert.ok(heights.every((y) => y > 0 && y < 40));
  });

  it("draws a curve from the first to the last point", () => {
    const points = [{ x: 0, y: 0 }, { x: 50, y: 80 }, { x: 100, y: 10 }];
    const pieces = curve(points);
    assert.deepEqual([pieces[0][0], pieces[pieces.length - 1][3]].map(({ x, y }) => [Math.round(x), Math.round(y)]), [[0, 0], [100, 10]]);
    assert.match(svgPath(points), /^M0,0C.* 100,10$/);
  });

  it("puts labels beside boxes and other labels", () => {
    const points = [{ x: 0, y: 0 }, { x: 400, y: 0 }];
    const taken = { x: 160, y: -20, width: 80, height: 40 };
    const labels = placeLabels(["a", "b"].map((id) => ({ id, points, width: 60, height: 20 })), [taken]);
    const boxes = [...labels.values()].map(({ x, y }) => ({ x: x - 30, y: y - 10, width: 60, height: 20 }));
    assert.ok(!overlap(boxes[0], boxes[1]) && boxes.every((box) => !overlap(box, taken)));
  });

  const large = largeLandscape();
  const maps = {
    logical: () => {
      const graph = logicalGraph(large, { mode: "as-is", dataObject: "", classification: "", personalData: false, undescribed: true });
      const { boxes, paths, labels } = logicalLayout(graph);
      return { boxes, ends: boxes, paths, labels, edges: graph.edges.map((e) => ({ id: e.id, source: e.from, target: e.to })) };
    },
    physical: () => {
      const graph = physicalGraph(large, { mode: "as-is", environment: "Prod" });
      const { places, runs: docks, paths, labels } = physicalLayout(graph);
      const boxOfRuns = new Map(graph.places.flatMap((place) => place.runs.map((run): [string, Box] => [run.id, docks.get(run.id)!])));
      assertApart(boxOfRuns);
      for (const place of graph.places) for (const run of place.runs) assert.ok(near(docks.get(run.id)!, places.get(place.id)!), `${run.id} is inside of its place`);
      return { boxes: places, ends: docks, paths, labels, edges: graph.edges };
    },
  };
  for (const [name, draw] of Object.entries(maps)) {
    it(`keeps a large landscape readable and fast (${name})`, () => {
      const started = performance.now();
      const { boxes, ends, paths, labels, edges } = draw();
      const time = performance.now() - started;
      assert.ok(edges.length > 60, String(edges.length));
      assertApart(boxes);
      for (const { id, source, target } of edges) {
        const points = paths.get(id)!;
        assert.ok(near(points[0], ends.get(source)!) && near(points[points.length - 1], ends.get(target)!), `${id} leads from one end to the other`);
        assert.ok(points.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)), id);
      }
      assert.ok(labels.size > 0);
      // Fits a screen of 1150 × 600 at a size at which names can still be made out.
      const { width, height } = extent(boxes.values());
      assert.ok(Math.min(1150 / width, 600 / height) > 0.3, `${Math.round(width)} × ${Math.round(height)}`);
      assert.ok(time < 1000, `${Math.round(time)} ms`);
    });
  }

  it("lays out nothing, and places without any line", () => {
    assert.equal(logicalLayout({ apps: [], edges: [], undescribed: 0 }).boxes.size, 0);
    assert.equal(physicalLayout({ places: [], edges: [], unplaced: [] }).places.size, 0);
    const graph = physicalGraph(data({ apps: Array.from({ length: 20 }, (_, i) => app(`a${i}`)), assets: Array.from({ length: 20 }, (_, i) => asset(`s${i}`)), deployments: Array.from({ length: 20 }, (_, i) => runs(`a${i}`, `s${i}`)) }), { mode: "as-is", environment: "Prod" });
    const { places } = physicalLayout(graph);
    assertApart(places);
    const { width, height } = extent(places.values());
    assert.ok(width < 2000 && height < 1000, `in rows: ${width} × ${height}`);
    assert.ok(!places.has(INTERNET));
  });

  it("reserves enough room for a label", () => assert.ok(labelSize("Customer, Invoice +2", "Confidential · personal data").width >= 160));
});

it("sends the browser only what the map shows", () => {
  const secret = "only for the pages of the records";
  const record = { id: "x", name: "x", description: secret, owner: secret, notes: secret, businessDomain: "Sales" };
  const model = {
    ...Object.fromEntries(["applications", "assets", "interfaces", "dataObjects", "technologies", "interfaceDataObjects", "applicationAssets", "applicationTechnologies"].map((key) => [key, [record]])),
    risks: new Map([["x", { level: "high", score: 5, findings: Array.from({ length: 9 }, () => ({ severity: "high", message: "m", refName: secret })) }]]),
    deltas: new Map([["x", "unchanged"]]),
    today: "2026-01-01",
  } as unknown as LoadedModel;
  const sent = landscapeData(model, [runs("x", "x")]);
  assert.ok(!JSON.stringify(sent).includes(secret));
  assert.equal(sent.apps[0].findings.length, 4);
  assert.deepEqual([sent.domains, sent.deployments.length], [["Sales"], 1]);
});
