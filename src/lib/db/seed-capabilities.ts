import type { SupportLevel } from "../domain";

export interface SeedCapability {
  name: string;
  description?: string;
  /** Supporting applications of the demo landscape. */
  apps?: Record<string, SupportLevel>;
  children?: SeedCapability[];
}

/** Capability map of the fictional logistics group. Some gaps and overlaps are there on purpose. */
export const seedCapabilities: SeedCapability[] = [
  {
    name: "Customer Management",
    description: "Win customers and keep them",
    children: [
      {
        name: "Sales Management",
        children: [
          { name: "Account & Opportunity Management", apps: { "Siebel CRM": "Full", "Salesforce Sales Cloud": "Full" } },
          { name: "Quoting & Contracts", apps: { "Siebel CRM": "Partial", "Salesforce Sales Cloud": "Full", "SAP ECC 6.0": "Partial" } },
          { name: "Partner & Tender Management", description: "Answer large tenders together with partners" },
        ],
      },
      { name: "Customer Service", description: "Cases, complaints and claims", apps: { "Customer Service Hub": "Full", "Siebel CRM": "Partial", "Salesforce Service Cloud": "Full" } },
      { name: "Digital Self-Service", apps: { "Customer Portal": "Full" } },
      { name: "Marketing & Communication", apps: { "Corporate Website": "Partial" } },
    ],
  },
  {
    name: "Transport Management",
    description: "Move freight from A to B",
    children: [
      { name: "Order Capture", apps: { "FreightMaster TMS": "Full", TransportHub: "Full", "Customer Portal": "Partial" } },
      { name: "Transport Planning", apps: { "FreightMaster TMS": "Full", TransportHub: "Full", "Route Optimization Engine": "Partial" } },
      { name: "Carrier Management", apps: { "Supplier Portal": "Full" } },
      {
        name: "Transport Execution",
        children: [
          { name: "Fleet Operations", apps: { "Fleet Management": "Full" } },
          { name: "Proof of Delivery", apps: { "Mobile Driver App": "Full" } },
          { name: "Shipment Tracking", apps: { "Track & Trace Portal": "Full", "Customer Portal": "Partial" } },
        ],
      },
      { name: "Customs & Trade Compliance", description: "Customs declarations and sanctions checks" },
    ],
  },
  {
    name: "Warehouse Management",
    children: [
      { name: "Inbound & Storage", apps: { "Warehouse Management System": "Full" } },
      { name: "Picking & Packing", apps: { "Warehouse Management System": "Full" } },
      { name: "Returns Handling", apps: { "Warehouse Management System": "Partial" } },
    ],
  },
  {
    name: "Finance",
    children: [
      { name: "Accounting & Controlling", apps: { "SAP ECC 6.0": "Full", "SAP S/4HANA Cloud": "Full" } },
      { name: "Freight Billing", apps: { "Billing & Invoicing": "Full", "SAP ECC 6.0": "Partial" } },
      { name: "Treasury", apps: { "Treasury Management": "Full" } },
      { name: "Procurement", apps: { "SAP ECC 6.0": "Full", "SAP S/4HANA Cloud": "Full", "Supplier Portal": "Partial" } },
    ],
  },
  {
    name: "People",
    children: [
      { name: "HR Administration", apps: { "PeopleSoft HCM": "Full", "Workday HCM": "Full" } },
      { name: "Payroll", apps: { "Payroll Engine": "Full", "Workday HCM": "Full" } },
      { name: "Learning & Development", description: "Training, driver qualification and certificates", apps: { "Workday HCM": "Partial" } },
    ],
  },
  {
    name: "Data & Technology",
    children: [
      { name: "Reporting & Analytics", apps: { "Enterprise Data Warehouse": "Full", "Power BI": "Partial", "Lakehouse Analytics Platform": "Full" } },
      { name: "Application Integration", apps: { "Integration Hub (BizTalk)": "Full", "API Gateway": "Partial", "Event Streaming Platform": "Full" } },
      { name: "Identity & Access", apps: { "Identity Provider": "Full" } },
      { name: "IT Service Management", apps: { "ServiceNow ITSM": "Full" } },
    ],
  },
];
