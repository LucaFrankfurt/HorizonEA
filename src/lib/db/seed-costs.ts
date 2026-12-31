import type { CostCategory } from "../domain";

/** [category, amount per year, valid from, valid to, notes] */
type SeedCost = [CostCategory, number, (string | null)?, (string | null)?, string?];

/**
 * Yearly run costs of the demo applications (fictional, in whole currency
 * units). Old systems end with the initiative that replaces them, their
 * successors start at go-live and cost nothing before. Missing on purpose:
 * Event Streaming Platform (no offer yet), Mobile Driver App and Identity
 * Provider, so the demo shows how gaps are reported.
 */
export const seedCosts: Record<string, SeedCost[]> = {
  // Legacy CRM Replacement: pays back after about four years
  "Siebel CRM": [
    ["Licence", 420_000, null, "2027-09-30", "Siebel and Oracle Database maintenance"],
    ["Infrastructure", 160_000, null, "2027-09-30"],
    ["Operations", 280_000, null, "2027-09-30"],
    ["Support", 130_000, null, "2027-09-30", "External Siebel specialists"],
  ],
  "Customer Service Hub": [
    ["Infrastructure", 35_000, null, "2027-09-30"],
    ["Operations", 210_000, null, "2027-09-30", "In-house development team"],
  ],
  "Salesforce Sales Cloud": [
    ["Subscription", 390_000, "2027-04-01", null, "350 users"],
    ["Support", 60_000, "2027-04-01"],
  ],
  "Salesforce Service Cloud": [
    ["Subscription", 180_000, "2027-07-01", null, "120 agents"],
    ["Support", 25_000, "2027-07-01"],
  ],

  // S/4HANA Transformation: driven by the end of maintenance, run costs rise
  "SAP ECC 6.0": [
    ["Licence", 940_000, "2025-01-01", "2025-12-31", "SAP and database maintenance"],
    ["Licence", 980_000, "2026-01-01", "2027-12-31", "SAP and database maintenance, price increase 2026"],
    ["Infrastructure", 420_000, null, "2027-12-31"],
    ["Operations", 1_150_000, null, "2027-12-31"],
    ["Support", 300_000, null, "2027-12-31"],
  ],
  "SAP S/4HANA Cloud": [
    ["Subscription", 2_600_000, "2027-10-01", null, "RISE with SAP, includes hosting"],
    ["Operations", 720_000, "2027-10-01"],
  ],

  // TMS Mainframe Exit: the clearest business case
  "FreightMaster TMS": [
    ["Licence", 1_350_000, null, "2028-03-31", "z/OS, CICS and Db2, billed by capacity"],
    ["Infrastructure", 620_000, null, "2028-03-31", "Mainframe outsourcing"],
    ["Operations", 780_000, null, "2028-03-31"],
    ["Support", 150_000, null, "2028-03-31"],
  ],
  TransportHub: [
    ["Infrastructure", 540_000, "2027-11-01"],
    ["Operations", 620_000, "2027-11-01"],
    ["Support", 90_000, "2027-11-01"],
  ],

  // HR & Payroll to Workday
  "PeopleSoft HCM": [
    ["Licence", 240_000, null, "2027-12-31"],
    ["Infrastructure", 70_000, null, "2027-12-31"],
    ["Operations", 190_000, null, "2027-12-31"],
  ],
  "Payroll Engine": [
    ["Infrastructure", 30_000, null, "2027-12-31"],
    ["Operations", 160_000, null, "2027-12-31"],
  ],
  "Workday HCM": [
    ["Subscription", 420_000, "2027-12-01", null, "4,200 employees"],
    ["Support", 45_000, "2027-12-01"],
  ],

  // Data Platform Modernization
  "Enterprise Data Warehouse": [
    ["Licence", 130_000, null, "2028-03-31", "SQL Server Enterprise"],
    ["Infrastructure", 90_000, null, "2028-03-31"],
    ["Operations", 210_000, null, "2028-03-31"],
  ],
  "Lakehouse Analytics Platform": [
    ["Subscription", 90_000, "2028-01-01"],
    ["Infrastructure", 100_000, "2028-01-01"],
    ["Operations", 140_000, "2028-01-01"],
  ],

  // Integration Modernization: the target has no costs yet, so there is no payback time
  "Integration Hub (BizTalk)": [
    ["Licence", 95_000, null, "2027-06-30"],
    ["Infrastructure", 60_000, null, "2027-06-30"],
    ["Operations", 240_000, null, "2027-06-30"],
  ],

  // Changed in place: the old line ends with the initiative and a new one follows
  "Billing & Invoicing": [
    ["Licence", 110_000, null, "2027-03-31", "Virtualisation and application server"],
    ["Infrastructure", 130_000, null, "2027-03-31"],
    ["Infrastructure", 85_000, "2027-04-01", null, "Share of the Kubernetes platform"],
    ["Operations", 320_000],
  ],
  "Warehouse Management System": [
    ["Licence", 210_000],
    ["Infrastructure", 120_000, null, "2027-01-12"],
    ["Infrastructure", 95_000, "2027-01-13", null, "Fewer hosts after the rehost"],
    ["Operations", 260_000],
    ["Support", 80_000],
  ],
  "Corporate Website": [
    ["Infrastructure", 38_000, null, "2025-06-30"],
    ["Operations", 22_000, null, "2025-06-30"],
    ["Infrastructure", 9_000, "2025-07-01"],
    ["Operations", 12_000, "2025-07-01"],
  ],
  "Fleet Management": [
    ["Subscription", 85_000, null, null, "Telematics data"],
    ["Infrastructure", 70_000],
    ["Operations", 110_000],
  ],

  // Track & Trace Portal Decommissioning
  "Track & Trace Portal": [
    ["Infrastructure", 28_000, null, "2027-03-31"],
    ["Operations", 64_000, null, "2027-03-31"],
  ],

  // Unaffected by initiatives
  "Treasury Management": [["Subscription", 145_000]],
  "Route Optimization Engine": [
    ["Licence", 60_000, null, null, "Map and traffic data"],
    ["Infrastructure", 95_000],
    ["Operations", 120_000],
  ],
  "Supplier Portal": [
    ["Infrastructure", 45_000],
    ["Operations", 85_000],
  ],
  "Customer Portal": [
    ["Infrastructure", 160_000],
    ["Operations", 340_000],
  ],
  "Power BI": [["Subscription", 96_000, null, null, "800 users"]],
  "API Gateway": [
    ["Subscription", 130_000],
    ["Operations", 90_000],
  ],
  "Content Delivery Network": [["Subscription", 48_000]],
  "ServiceNow ITSM": [
    ["Subscription", 380_000],
    ["Operations", 110_000],
  ],
  "Legacy Intranet": [["Licence", 60_000, null, "2025-06-30"]],
};
