import { formatDate, isISODate } from "./dates";
import type { Tone } from "./risk";
import { formatCurrency } from "./utils";

/** Texts of the change history. No server code in here: client components use them as well. */
export const AUDIT_ACTIONS = ["create", "update", "delete", "restore", "import", "seed", "clear"] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const ACTION_META: Record<AuditAction, { label: string; tone: Tone }> = {
  create: { label: "Added", tone: "green" },
  update: { label: "Changed", tone: "blue" },
  delete: { label: "Deleted", tone: "red" },
  restore: { label: "Restored", tone: "teal" },
  import: { label: "Replaced by import", tone: "amber" },
  seed: { label: "Demo data loaded", tone: "amber" },
  clear: { label: "Everything cleared", tone: "red" },
};

/** Whether the address leads to an architecture record, which can be restored. Accounts, tokens, webhooks and connections cannot. */
export const isInHistory = (url: string) =>
  /^\/api\/(applications|technologies|assets|interfaces|data-objects|flows|initiatives|capabilities|(application|interface|initiative|flow)-[a-z-]+)\//.test(url);

export const SOURCE_LABELS: Record<string, string> = { ui: "web app", api: "REST API", mcp: "MCP", import: "import", connection: "connection", system: "system" };

/** Fields whose name says less than what the forms call them. */
const FORM_LABELS: Record<string, string> = { viaApplicationId: "Passed on by", entryApplicationId: "In front of it" };

/** Readable field name, e.g. "plannedEolDate" → "Planned EOL date", "sourceApplicationId" → "Source application". */
export function fieldLabel(field: string): string {
  if (field in FORM_LABELS) return FORM_LABELS[field];
  const words = field
    .replace(/Id$/, "")
    .replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)
    .replace(/\beol\b/, "EOL");
  return words[0].toUpperCase() + words.slice(1);
}

const MONEY = new Set(["budget", "annualAmount"]);

export function fieldValue(field: string, value: unknown, name?: string | null): string {
  if (value === null || value === undefined || value === "") return "—";
  if (name !== undefined) return name ?? "a deleted record";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (MONEY.has(field) && typeof value === "number") return formatCurrency(value);
  return /(Date|^valid(From|To))$/.test(field) && isISODate(String(value)) ? formatDate(String(value)) : String(value);
}
