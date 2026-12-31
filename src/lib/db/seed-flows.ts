import type { DataDirection } from "../domain";

export interface SeedFlowStep {
  name: string;
  position: number;
  /** Over an interface, or inside an application. */
  over?: string;
  in?: string;
  object?: string;
  direction?: DataDirection;
  notes?: string;
}

export interface SeedFlow {
  name: string;
  description: string;
  trigger: string;
  owner: string;
  steps: SeedFlowStep[];
}

const BACK = "Target to source";

/**
 * Three flows over the interfaces of the demo landscape. "Goods to the customer"
 * goes through a broker, "New employee starts" does several things at once, and
 * "Invoice to payment" is partly planned: the new finance system takes over the
 * steps of the old one. Nobody has planned yet how the other two go on.
 */
export const seedFlows: SeedFlow[] = [
  {
    name: "Goods to the customer",
    description: "From the confirmed order to the milestones the customer sees on the tracking page.",
    trigger: "A customer places an order",
    owner: "Head of Logistics",
    steps: [
      { position: 1, in: "SAP ECC 6.0", object: "Sales order", name: "Check the credit limit and confirm the order" },
      { position: 2, over: "Sales orders (IDoc)", object: "Sales order", name: "Pass the order on" },
      { position: 3, over: "Freight orders", object: "Transport order", name: "Order the transport", notes: "The hub makes one transport order for each delivery address." },
      { position: 4, over: "Fleet positions batch", object: "Vehicle position", name: "Report where the truck is", notes: "Every hour until the goods have arrived." },
      { position: 5, over: "Shipment status file", object: "Shipment status", name: "Publish the milestones" },
    ],
  },
  {
    name: "Invoice to payment",
    description: "From the invoice to the payment that settles it. The customer can look the invoice up at any time.",
    trigger: "Goods have been delivered",
    owner: "Head of Accounting",
    steps: [
      { position: 1, in: "Billing & Invoicing", object: "Invoice", name: "Create the invoice" },
      { position: 2, over: "AR postings", object: "Invoice", name: "Post the invoice" },
      { position: 2, over: "AR postings (S/4)", object: "Invoice", name: "Post the invoice" },
      { position: 3, over: "Customer APIs", name: "Ask for the open invoices" },
      { position: 4, over: "Invoice API", object: "Invoice", direction: BACK, name: "Fetch the open invoices" },
      { position: 5, over: "Customer APIs", object: "Invoice", direction: BACK, name: "Show the invoices to the customer" },
      { position: 6, over: "Bank statements & payments", object: "Payment", name: "Bring in the bank statement" },
      { position: 6, over: "Bank statements & payments (S/4)", object: "Payment", name: "Bring in the bank statement" },
      { position: 7, over: "Financial events", object: "Invoice", name: "Tell the others that the invoice is paid", notes: "New with SAP S/4HANA. Until then, sales asks accounting." },
    ],
  },
  {
    name: "New employee starts",
    description: "What has to be ready on the first day: an account, and a salary at the end of the month.",
    trigger: "A contract has been signed",
    owner: "Head of Human Resources",
    steps: [
      { position: 1, in: "PeopleSoft HCM", object: "Employee", name: "Enter the contract" },
      { position: 2, over: "Joiner/Mover/Leaver feed", object: "Employee", name: "Create the account" },
      { position: 2, over: "Employee master", object: "Employee", name: "Set up the salary" },
      { position: 3, over: "Payroll journal", object: "Financial posting", name: "Post the first payroll" },
    ],
  },
];
