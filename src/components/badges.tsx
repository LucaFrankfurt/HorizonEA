import { CircleAlert, CircleCheck, Info, OctagonAlert, TriangleAlert, UserRound } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { DELTA_META, type DeltaStatus } from "@/lib/delta";
import { CLASSIFICATION_DESCRIPTIONS, type DataClassification } from "@/lib/domain";
import type { InterfaceStatus } from "@/lib/observed";
import { EOL_STATUS_META, RISK_META, type EolStatus, type RiskLevel, type Tone } from "@/lib/risk";
import { formatNumber } from "@/lib/utils";

const CRITICALITY_TONE: Record<string, Tone> = { "Tier 1": "violet", "Tier 2": "blue", "Tier 3": "gray" };
const LIFECYCLE_TONE: Record<string, Tone> = { Planned: "blue", Active: "green", "Phase-Out": "amber", Retired: "gray" };
const STATE_TONE: Record<string, Tone> = { "As-Is": "gray", "To-Be": "violet", Both: "teal" };
const STANDARD_TONE: Record<string, Tone> = { Approved: "green", Containment: "yellow", Sunset: "orange", Prohibited: "red" };
/** For badges, and for whatever else stands for data of this class, e.g. a line on the map. Always together with the word. */
export const CLASSIFICATION_TONE: Record<DataClassification, Tone> = { Public: "green", Internal: "blue", Confidential: "orange", Restricted: "red" };
const INITIATIVE_TONE: Record<string, Tone> = { Backlog: "gray", "In Progress": "blue", Blocked: "red", Completed: "green" };
const PHASE_TONE: Record<string, Tone> = { Planned: "gray", "In Progress": "blue", Completed: "green" };
const STRATEGY_TONE: Record<string, Tone> = {
  Rehost: "blue",
  Replatform: "teal",
  Refactor: "violet",
  Replace: "orange",
  Retire: "red",
  Retain: "gray",
};
const RISK_LEVEL_TONE: Record<string, Tone> = { Low: "green", Medium: "amber", High: "red" };

export const CriticalityBadge = ({ value }: { value: string }) => <Badge tone={CRITICALITY_TONE[value]}>{value}</Badge>;
export const LifecycleBadge = ({ value }: { value: string }) => <Badge tone={LIFECYCLE_TONE[value]}>{value}</Badge>;
export const StateBadge = ({ value }: { value: string }) => <Badge tone={STATE_TONE[value]}>{value}</Badge>;
export const StandardBadge = ({ value }: { value: string }) => <Badge tone={STANDARD_TONE[value]}>{value}</Badge>;
export const InitiativeStatusBadge = ({ value }: { value: string }) => <Badge tone={INITIATIVE_TONE[value]}>{value}</Badge>;
export const PhaseStatusBadge = ({ value }: { value: string }) => <Badge tone={PHASE_TONE[value]}>{value}</Badge>;
export const StrategyBadge = ({ value }: { value: string }) => <Badge tone={STRATEGY_TONE[value]}>{value}</Badge>;
export const RiskLevelBadge = ({ value }: { value: string }) => <Badge tone={RISK_LEVEL_TONE[value]}>{value} risk</Badge>;

export const ClassificationBadge = ({ value }: { value: DataClassification }) => (
  <Badge tone={CLASSIFICATION_TONE[value]} title={CLASSIFICATION_DESCRIPTIONS[value]}>
    {value}
  </Badge>
);

export const PersonalDataBadge = () => (
  <Badge tone="violet" icon={<UserRound className="size-3" aria-hidden />} title="Contains data about people">
    Personal data
  </Badge>
);

/** Leads to the data object. The person marks personal data. */
export function DataObjectBadge({ object }: { object: { id: string; name: string; classification: DataClassification; personalData: boolean } }) {
  const { id, name, classification, personalData } = object;
  return (
    <Link href={`/data-objects/${id}`} className="group inline-flex max-w-full" title={`${name}: ${classification}${personalData ? ", contains personal data" : ""}`}>
      <Badge tone={CLASSIFICATION_TONE[classification]} className="relative group-hover:underline">
        {/* A long name gets shorter, what it means for the data stays. */}
        <span className="flex items-center">
          <span className="min-w-0 truncate">{name}</span>
          <span className="shrink-0 whitespace-pre text-muted-foreground"> · {classification}</span>
          {personalData && (
            <>
              <UserRound className="ml-1 size-3 shrink-0" aria-hidden />
              <span className="sr-only">, contains personal data</span>
            </>
          )}
        </span>
      </Badge>
    </Link>
  );
}

/** How an interface compares with what the connections have seen. */
export const OBSERVED_META: Record<InterfaceStatus, { label: string; tone: Tone; description: string }> = {
  seen: { label: "Seen", tone: "green", description: "calls were recorded within the last 30 days" },
  configured: { label: "Configured", tone: "blue", description: "an address for it is set, but no call was recorded within the last 30 days" },
  "not seen": { label: "Not seen", tone: "amber", description: "the caller is watched, but none of its calls within the last 30 days fits; a hint and no proof, because the call may be rare" },
  "not checked": { label: "Not checked", tone: "gray", description: "nothing that could have seen it is connected, or it is only planned" },
};

export function ObservedBadge({ status, calls }: { status: InterfaceStatus; calls: number | null }) {
  const { label, tone, description } = OBSERVED_META[status];
  return (
    <Badge tone={tone} title={`${label}: ${description}`}>
      {label}
      {calls !== null && <span className="tabular text-muted-foreground"> · {formatNumber(calls)} a day</span>}
    </Badge>
  );
}

export function EolBadge({ status, label }: { status: EolStatus; label?: string }) {
  const meta = EOL_STATUS_META[status];
  return <Badge tone={meta.tone}>{label ?? meta.label}</Badge>;
}

const RISK_ICON = { critical: OctagonAlert, high: TriangleAlert, medium: CircleAlert, low: Info, none: CircleCheck };

export function RiskBadge({ level, score }: { level: RiskLevel; score?: number }) {
  const meta = RISK_META[level];
  const Icon = RISK_ICON[level];
  return (
    <Badge tone={meta.tone} icon={<Icon className="size-3" style={{ color: "var(--tone)" }} aria-hidden />}>
      {meta.label}
      {score !== undefined && score > 0 ? <span className="tabular text-muted-foreground"> · {score}</span> : null}
    </Badge>
  );
}

export function DeltaBadge({ status }: { status: DeltaStatus }) {
  const meta = DELTA_META[status];
  return (
    <Badge tone={meta.tone} title={meta.description}>
      {meta.label}
    </Badge>
  );
}

export function SeverityIcon({ severity, className }: { severity: RiskLevel; className?: string }) {
  const Icon = RISK_ICON[severity];
  const tone = RISK_META[severity].tone;
  const color = { red: "var(--status-critical)", orange: "var(--status-serious)", amber: "var(--status-warning)", blue: "var(--status-info)", green: "var(--status-good)" }[tone as string] ?? "var(--status-neutral)";
  return <Icon className={className ?? "size-4 shrink-0"} style={{ color }} aria-label={RISK_META[severity].label} />;
}
