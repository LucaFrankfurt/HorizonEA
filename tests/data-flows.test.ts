import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checksOf, dataFlowsOf, highestClass, holdersOf, isUnencrypted, suggestDataObjects, type CheckModel } from "../src/lib/data-flows";
import type { DataClassification, DataDirection, HostingModel } from "../src/lib/domain";

interface Carrier {
  via?: string;
  protocol?: string;
  text?: string;
}
type Row = [route: string, data?: Record<string, DataDirection>, carrier?: Carrier];

/** "ERP>Billing" is an interface called ERP>Billing with ERP as its source. Everything is known by its name. */
function landscape(rows: Row[], objects: Record<string, { classification?: DataClassification; personalData?: boolean; leading?: string }> = {}, hosting: Record<string, HostingModel> = {}): CheckModel {
  const names = new Set([...Object.keys(objects), ...rows.flatMap(([, data]) => Object.keys(data ?? {}))]);
  const applications = new Set(rows.flatMap(([route, , carrier]) => [...route.split(">"), ...(carrier?.via ? [carrier.via] : [])]));
  return {
    applications: [...applications].map((id) => ({ id, hostingModel: hosting[id] ?? "On-Premises" })),
    interfaces: rows.map(([route, , { via, protocol, text } = {}]) => {
      const [sourceApplicationId, targetApplicationId] = route.split(">");
      return { id: route, name: route, sourceApplicationId, targetApplicationId, viaApplicationId: via ?? null, protocol: protocol ?? null, dataFlow: text ?? null };
    }),
    dataObjects: [...names].map((id) => ({ id, name: id, classification: objects[id]?.classification ?? "Internal", personalData: objects[id]?.personalData ?? false, leadingApplicationId: objects[id]?.leading ?? null })),
    interfaceDataObjects: rows.flatMap(([route, data]) => Object.entries(data ?? {}).map(([dataObjectId, direction]) => ({ id: `${route} ${dataObjectId}`, interfaceId: route, dataObjectId, direction }))),
  };
}

describe("logical data flows", () => {
  it("go in the direction of the data, not of the call", () => {
    // Billing asks the ERP for invoices, and the shop sends it orders.
    const flows = dataFlowsOf(landscape([["Billing>ERP", { Invoice: "Target to source" }], ["Shop>ERP", { Order: "Source to target", Customer: "Both ways" }]]));
    assert.deepEqual(flows.map(({ from, to, dataObjectId, bothWays }) => [from, to, dataObjectId, bothWays]), [
      ["ERP", "Billing", "Invoice", false],
      ["Shop", "ERP", "Order", false],
      ["Shop", "ERP", "Customer", true],
    ]);
  });

  it("leave out links of an interface that is not in the model, e.g. in another architecture state", () => {
    const model = landscape([["Shop>ERP", { Order: "Source to target" }]]);
    assert.deepEqual(dataFlowsOf({ ...model, interfaces: [] }), []);
  });

  it("are as confidential as the most confidential data object", () => {
    assert.equal(highestClass(["Internal", "Restricted", "Public"]), "Restricted");
    assert.equal(highestClass(["Public"]), "Public");
    assert.equal(highestClass([]), null);
  });

  it("tell who holds a data object, the leading application first", () => {
    const model = landscape(
      [["Shop>ERP", { Customer: "Source to target" }], ["ERP>CRM", { Customer: "Both ways" }], ["Billing>ERP", { Customer: "Target to source" }], ["ERP>Archive", { Invoice: "Source to target" }]],
      { Customer: { leading: "CRM" }, Contract: { leading: "Archive" } },
    );
    const roles = (id: string) => holdersOf(model, id).map(({ applicationId, leading, receives, sends }) => [applicationId, [leading && "leading", receives && "receives", sends && "sends"].filter(Boolean).join(" ")]);
    assert.deepEqual(roles("Customer"), [["CRM", "leading receives sends"], ["Shop", "sends"], ["ERP", "receives sends"], ["Billing", "receives"]]);
    assert.deepEqual(roles("Contract"), [["Archive", "leading"]], "without any interface");
    assert.deepEqual(holdersOf(model, "Nothing"), []);
    // The CRM leads and is a holder in any case; the archive exists in the other architecture state only.
    const without = (id: string) => ({ ...model, applications: model.applications.filter((a) => a.id !== id) });
    assert.deepEqual(holdersOf(without("Archive"), "Contract"), []);
    assert.deepEqual(holdersOf(without("CRM"), "Customer").filter((h) => h.leading), []);
  });
});

describe("protocols", () => {
  it("are unencrypted only when they plainly say so", () => {
    for (const open of ["http", "HTTP", "SOAP/HTTP", "HTTP/JSON", "SOAP over HTTP", "FTP (CSV, daily)", "ftp://", "Telnet", "LDAP", "ws", "HTTP (not encrypted)", "HTTP without TLS", "HTTP, no TLS", "HTTP ohne TLS", "HTTP, kein SSL", "FTP, not TLS-encrypted", "HTTP unencrypted", "JAX-WS over HTTP", "gRPC (HTTP/2, no TLS)", "HTTP/2 without TLS", "JDBC without SSL", "MQTT, unencrypted", "TCP, not encrypted", "AMQP unverschlüsselt"]) assert.equal(isUnencrypted(open), true, open);
    for (const other of [null, "", "https", "REST/HTTPS", "HTTP(S)", "HTTP/S", "HTTP over TLS", "HTTP/2", "gRPC/HTTP2", "HTTP through a VPN", "SFTP", "FTP with SSL", "JDBC", "IBM MQ", "CSV via SFTP", "FTPS", "wss", "REST", "Kafka → WebSocket", "IDoc / RFC", "SOAP (WS-Security)", "JAX-WS", "WS-Federation", "WS-*", "FTP(S)", "FTP/S", "LDAP(S)", "ws(s)", "HTTPS, no client TLS", "gRPC, no client TLS", "gRPC without mutual TLS", "TLS 1.3, no TLS 1.0", "JDBC over VPN, no TLS"]) assert.equal(isUnencrypted(other), false, String(other));
  });
});

describe("checks", () => {
  const checks = (model: CheckModel, id: string) => checksOf(model, id).map(({ kind, applicationId, interfaceIds }) => [kind, applicationId, interfaceIds]);

  it("name every SaaS that gets sensitive data, also one that only passes it on", () => {
    const rows: Row[] = [
      ["Shop>Mail", { Customer: "Source to target" }],
      ["Desk>Shop", { Customer: "Target to source" }],
      ["ERP>Desk", { Customer: "Source to target" }],
      ["Shop>ERP", { Customer: "Source to target" }, { via: "Queue" }],
      ["Forms>ERP", { Customer: "Source to target" }],
      ["Sync>ERP", { Customer: "Both ways" }],
    ];
    const hosting: Record<string, HostingModel> = { Mail: "SaaS", Desk: "SaaS", Queue: "SaaS", Forms: "SaaS", Sync: "SaaS", ERP: "Cloud" };
    assert.deepEqual(checks(landscape(rows, { Customer: { personalData: true } }, hosting), "Customer"), [
      ["external", "Mail", ["Shop>Mail"]],
      ["external", "Desk", ["Desk>Shop", "ERP>Desk"]],
      ["external", "Queue", ["Shop>ERP"]],
      // Forms only sends and gets nothing.
      ["external", "Sync", ["Sync>ERP"]],
    ]);
  });

  it("name the interfaces that carry sensitive data without encryption", () => {
    const rows: Row[] = [["Shop>ERP", { Invoice: "Source to target" }, { protocol: "FTP" }], ["ERP>Bank", { Invoice: "Source to target" }, { protocol: "SFTP" }], ["ERP>Archive", { Invoice: "Both ways" }, { protocol: "http" }]];
    assert.deepEqual(checks(landscape(rows, { Invoice: { classification: "Confidential" } }), "Invoice"), [["unencrypted", null, ["Shop>ERP", "ERP>Archive"]]]);
  });

  it("are only about personal, confidential and restricted data", () => {
    const rows: Row[] = [["Shop>Mail", { Data: "Source to target" }, { protocol: "HTTP" }]];
    const kinds = (object: { classification?: DataClassification; personalData?: boolean }) => checks(landscape(rows, { Data: object }, { Mail: "SaaS" }), "Data").map(([kind]) => kind);
    assert.deepEqual(kinds({ classification: "Public" }), []);
    assert.deepEqual(kinds({ classification: "Internal" }), []);
    for (const object of [{ classification: "Confidential" }, { classification: "Restricted" }, { classification: "Public", personalData: true }] as const) assert.deepEqual(kinds(object), ["external", "unencrypted"], JSON.stringify(object));
    assert.deepEqual(checks(landscape(rows), "Unknown"), []);
  });
});

describe("suggested data objects", () => {
  const names = (model: CheckModel) => suggestDataObjects(model).map(({ name, interfaces }) => `${name} ${interfaces.length}`);

  it("come from the free texts, the most frequent first", () => {
    const model = landscape([
      ["A>B", {}, { text: "Orders, deliveries and stock levels" }],
      ["B>C", {}, { text: "stock level; invoices & credit notes." }],
      ["C>D", {}, { text: "Invoices\n- Orders" }],
      ["D>E", {}, { text: "Stock levels (daily, as XML), etc." }],
      ["E>F"],
    ]);
    assert.deepEqual(names(model), ["Stock levels 3", "Invoices 2", "Orders 2", "Credit notes 1", "Deliveries 1"]);
    assert.deepEqual(suggestDataObjects(model)[1].interfaces.map((i) => i.name), ["B>C", "C>D"]);
  });

  it("count a name once per interface and leave out what is no name", () => {
    assert.deepEqual(names(landscape([["A>B", {}, { text: `Order, orders, Orders, x, ${"very ".repeat(20)}long text` }]])), ["Orders 1"]);
  });

  it("keep together what is one name, and leave out examples", () => {
    const parts = (text: string) => suggestDataObjects(landscape([["A>B", {}, { text }]])).map(({ name }) => name);
    assert.deepEqual(parts("Kunden- und Auftragsdaten"), ["Kunden- und Auftragsdaten"]);
    assert.deepEqual(parts("Kunden-, Auftrags- und Rechnungsdaten; Preise und Bestände"), ["Bestände", "Kunden-, Auftrags- und Rechnungsdaten", "Preise"]);
    assert.deepEqual(parts("Pre- and post-trade data, positions"), ["Positions", "Pre- and post-trade data"]);
    assert.deepEqual(parts("1,000 orders,2 price lists"), ["1,000 orders", "2 price lists"]);
    assert.deepEqual(parts("Customers, e.g. for billing, Egg prices"), ["Customers", "Egg prices"]);
    assert.deepEqual(parts("Kunden, z. B. für Rechnungen, z.B. Mahnungen"), ["Kunden"]);
  });

  it("leave out what is linked already, whatever its spelling", () => {
    const model = landscape([["A>B", { Order: "Source to target" }, { text: "orders, Invoices" }], ["B>C", {}, { text: "Orders" }]]);
    const [invoices, orders] = suggestDataObjects(model);
    assert.deepEqual([invoices.name, invoices.dataObjectId, invoices.interfaces.map((i) => i.id)], ["Invoices", null, ["A>B"]]);
    // The object is there and only the link is missing: the suggestion must not lead to a second one.
    assert.deepEqual([orders.name, orders.dataObjectId, orders.interfaces.map((i) => i.id)], ["Order", "Order", ["B>C"]]);
  });

  it("do not come back after people have given the object another name", () => {
    assert.deepEqual(names(landscape([["A>B", { Customer: "Source to target" }, { text: "Master data" }]])), []);
    assert.deepEqual(names(landscape([["A>B", { Customer: "Source to target" }, { text: "Master data, prices" }]])), ["Master data 1", "Prices 1"]);
  });
});
