import type { DeltaStatus } from "@/lib/delta";
import type { EolStatus, RiskLevel } from "@/lib/risk";

export const SERIES = Array.from({ length: 8 }, (_, i) => `var(--series-${i + 1})`);
export const NEUTRAL = "var(--status-neutral)";
export const RISK_COLOR: Record<RiskLevel, string> = {
  critical: "var(--status-critical)",
  high: "var(--status-serious)",
  medium: "var(--status-warning)",
  low: "var(--status-info)",
  none: "var(--status-good)",
};
export const LIFECYCLE_COLOR: Record<string, string> = {
  Planned: "var(--status-info)",
  Active: "var(--status-good)",
  "Phase-Out": "var(--status-warning)",
  Retired: NEUTRAL,
};
export const CRITICALITY_COLOR: Record<string, string> = { "Tier 1": "var(--series-7)", "Tier 2": "var(--series-1)", "Tier 3": NEUTRAL };
export const DELTA_COLOR: Record<DeltaStatus, string> = {
  new: "var(--status-good)",
  removed: "var(--status-critical)",
  modified: "var(--status-warning)",
  unchanged: NEUTRAL,
};
/** In front of the label of a line, because colour alone does not tell everybody. */
export const DELTA_SIGN: Record<DeltaStatus, string> = { new: "+ ", removed: "− ", modified: "", unchanged: "" };
export const EOL_COLOR: Record<EolStatus, string> = {
  expired: "var(--status-critical)",
  extended: "var(--status-serious)",
  within6: "var(--status-warning)",
  within12: "var(--status-mild)",
  supported: "var(--status-good)",
  unknown: NEUTRAL,
};
