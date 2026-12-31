import type { DataClassification, DataDirection } from "../domain";

export interface SeedDataObject {
  name: string;
  description: string;
  classification: DataClassification;
  personalData?: boolean;
  /** Application with the leading copy. */
  leading: string;
  owner: string;
  /** The interfaces that carry it: [interface, which way, notes] */
  interfaces: [string, DataDirection, string?][];
}

const [THERE, BACK, BOTH] = ["Source to target", "Target to source", "Both ways"] as const;

/**
 * What the interfaces of the demo landscape carry. For a synchronous call the
 * data often comes back to the caller. Left out on purpose, so the demo shows
 * suggestions and interfaces nobody has described yet: Pipeline extract, Route
 * plans, the two single sign-on interfaces and the feed to the retired intranet.
 */
export const seedDataObjects: SeedDataObject[] = [
  {
    name: "Customer",
    description: "Business customers with their contacts, addresses and credit limits.",
    classification: "Confidential",
    personalData: true,
    leading: "Siebel CRM",
    owner: "Head of Sales",
    interfaces: [
      ["Customer master sync", BOTH],
      ["Customer 360 lookup", BACK],
      ["Customer & order events", THERE],
      ["Financial events", THERE, "Only the credit status"],
      ["CRM data products", THERE],
      ["Customer 360", BOTH],
    ],
  },
  {
    name: "Sales order",
    description: "What a customer has ordered, with prices and delivery dates.",
    classification: "Internal",
    leading: "SAP ECC 6.0",
    owner: "Head of Sales",
    interfaces: [
      ["Sales orders (IDoc)", THERE],
      ["Customer APIs", THERE, "Bookings made in the portal"],
      ["Customer & order events", THERE],
      ["Order events to ERP", THERE],
    ],
  },
  {
    name: "Transport order",
    description: "Order to move goods from one place to another, with route, weight and time window.",
    classification: "Internal",
    leading: "FreightMaster TMS",
    owner: "Head of Logistics",
    interfaces: [
      ["Freight orders", THERE],
      ["Driver APIs", BACK, "The tours of the day"],
      ["Shipment orders", THERE],
    ],
  },
  {
    name: "Shipment status",
    description: "Milestones of a shipment, as the public tracking page shows them.",
    classification: "Public",
    leading: "FreightMaster TMS",
    owner: "Head of Logistics",
    interfaces: [
      ["Shipment status file", THERE],
      ["Shipment status events", THERE],
      ["Live tracking updates", THERE],
    ],
  },
  {
    name: "Proof of delivery",
    description: "Name and signature of the person who has accepted a shipment, with photos and scans.",
    classification: "Internal",
    personalData: true,
    leading: "Mobile Driver App",
    owner: "Head of Logistics",
    interfaces: [["Driver APIs", THERE]],
  },
  {
    name: "Vehicle position",
    description: "Where a vehicle is, and with it its driver.",
    classification: "Confidential",
    personalData: true,
    leading: "Fleet Management",
    owner: "Fleet Manager",
    interfaces: [
      ["Fleet positions batch", THERE],
      ["Fleet APIs", BACK],
      ["Fleet telemetry events", THERE],
    ],
  },
  {
    name: "Stock level",
    description: "Quantities by warehouse and article, with every goods movement.",
    classification: "Internal",
    leading: "Warehouse Management System",
    owner: "Head of Logistics",
    interfaces: [
      ["Stock levels", THERE],
      ["Inventory postings", THERE],
      ["Inventory events", THERE],
    ],
  },
  {
    name: "Invoice",
    description: "Invoices and credit notes to customers, with what is still open.",
    classification: "Confidential",
    leading: "Billing & Invoicing",
    owner: "Head of Accounting",
    interfaces: [
      ["Invoice API", BACK],
      ["Customer APIs", BACK],
      ["AR postings", THERE],
      ["AR postings (S/4)", THERE],
      ["Financial events", THERE],
    ],
  },
  {
    name: "Carrier invoice",
    description: "What carriers and suppliers charge.",
    classification: "Confidential",
    leading: "Supplier Portal",
    owner: "Head of Procurement",
    interfaces: [
      ["Carrier invoices (EDI)", THERE],
      ["Carrier invoices (API)", THERE],
    ],
  },
  {
    name: "Payment",
    description: "Payment orders and bank statements with account numbers.",
    classification: "Restricted",
    leading: "Treasury Management",
    owner: "Head of Treasury",
    interfaces: [
      ["Bank statements & payments", BOTH, "SAP sends payment orders, bank statements come back"],
      ["Bank statements & payments (S/4)", BOTH, "SAP sends payment orders, bank statements come back"],
    ],
  },
  {
    name: "Financial posting",
    description: "Entries in the general ledger and the reports made from them. Payroll appears in totals only.",
    classification: "Confidential",
    leading: "SAP ECC 6.0",
    owner: "Head of Accounting",
    interfaces: [
      ["Payroll journal", THERE, "Totals by cost centre"],
      ["Finance actuals", THERE],
      ["Reporting datasets", THERE],
      ["Payroll postings", THERE, "Totals by cost centre"],
      ["Finance data products", THERE],
      ["Semantic models", THERE],
    ],
  },
  {
    name: "Employee",
    description: "Master data of the people who work here: contract, salary, absences, account.",
    classification: "Restricted",
    personalData: true,
    leading: "PeopleSoft HCM",
    owner: "Head of Human Resources",
    interfaces: [
      ["Employee master", THERE],
      ["Joiner/Mover/Leaver feed", THERE, "Name, department and account only"],
      ["Identity provisioning", THERE, "Name, department and account only"],
    ],
  },
];
