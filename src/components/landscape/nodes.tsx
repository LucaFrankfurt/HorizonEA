import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { Cloud, Cpu, Database, DoorOpen, ExternalLink, Globe, HelpCircle, Server } from "lucide-react";
import Link from "next/link";
import { SeverityIcon } from "@/components/badges";
import { stepsAway } from "@/components/impact/impact-card";
import { DELTA_META, type DeltaStatus } from "@/lib/delta";
import { isPublic, shortAddress } from "@/lib/place-addresses";
import { cn } from "@/lib/utils";
import { DELTA_COLOR } from "./colors";
import type { MapApp } from "./data";
import { subtitleOf, titleOf, type Place, type Run } from "./physical";

/** React Flow wants a place where edges start and end, although these lines bring their own way. */
const Ends = ({ className }: { className: string }) => (
  <>
    <Handle type="target" position={Position.Left} className={className} />
    <Handle type="source" position={Position.Right} className={className} />
  </>
);
const HIDDEN = "!size-1 !border-0 !bg-transparent";

const DeltaMark = ({ status }: { status: DeltaStatus }) => (
  <span className="ml-auto shrink-0 rounded px-1 text-[10px] font-medium text-foreground" style={{ background: `color-mix(in oklab, ${DELTA_COLOR[status]} 18%, transparent)` }}>
    {DELTA_META[status].label}
  </span>
);

/** Frame of a box: a coloured bar on the left, or the colour of the change all around. Dashed = goes away. */
const frame = (color: string, delta: DeltaStatus | null) => ({
  borderColor: delta ? color : undefined,
  borderWidth: delta ? 2 : 1,
  borderStyle: delta === "removed" ? "dashed" : "solid",
  borderLeftWidth: delta ? 2 : 5,
  borderLeftColor: color,
});

export type AppNodeData = {
  app: MapApp;
  color: string;
  /** Beside the business domain. */
  note: string;
  /** Null outside the delta view. */
  delta: DeltaStatus | null;
  dimmed: boolean;
  distance?: number;
};

export function AppNode({ data: { app, color, note, delta, dimmed, distance }, selected }: NodeProps<Node<AppNodeData, "app">>) {
  return (
    <div
      className={cn(
        "relative flex h-full w-full flex-col justify-center gap-1 rounded-lg border bg-card px-3 py-2 shadow-sm transition-opacity",
        selected && "ring-2 ring-ring",
        dimmed && "opacity-25",
      )}
      style={frame(color, delta)}
    >
      <div className="flex items-center gap-1.5">
        <span className="truncate text-[13px] font-semibold leading-tight" title={app.name}>
          {app.name}
        </span>
        {app.riskLevel !== "none" && <SeverityIcon severity={app.riskLevel} className="ml-auto size-3.5 shrink-0" />}
      </div>
      <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
        <span className="truncate">{app.businessDomain}</span>
        <span>·</span>
        <span className="shrink-0">{note}</span>
        {delta && <DeltaMark status={delta} />}
      </div>
      {distance !== undefined && (
        <span className="absolute -top-2.5 right-2 rounded-full border bg-primary px-1.5 text-[10px] font-semibold leading-4 text-primary-foreground" title={stepsAway(distance)}>
          {distance}
        </span>
      )}
      <Ends className="!size-1.5 !border-0 !bg-[var(--axis)]" />
    </div>
  );
}

export type SmallNodeData = { label: string; sublabel: string; color: string; kind: "tech" | "asset"; dimmed: boolean };

export function SmallNode({ data, selected }: NodeProps<Node<SmallNodeData, "small">>) {
  const Icon = data.kind === "tech" ? Cpu : Server;
  return (
    <div
      className={cn(
        "flex h-full w-full items-center gap-2 rounded-full border bg-muted px-3 text-[11px] shadow-xs transition-opacity",
        selected && "ring-2 ring-ring",
        data.dimmed && "opacity-25",
      )}
    >
      <Ends className={HIDDEN} />
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate" title={data.label}>
        {data.label}
      </span>
      <span className="size-2 shrink-0 rounded-full" style={{ background: data.color }} title={data.sublabel} />
    </div>
  );
}

export function LaneNode({ data }: NodeProps<Node<{ label: string }, "lane">>) {
  return (
    <div className="pointer-events-none h-full w-full rounded-xl border bg-muted/50 px-3.5 py-2.5 text-xs font-semibold text-muted-foreground">
      {data.label}
    </div>
  );
}

const PLACE_ICONS = { front: DoorOpen, external: Cloud, unknown: HelpCircle };

export type PlaceNodeData = { place: Place };

/** A server with the applications on it. */
export function PlaceNode({ data: { place } }: NodeProps<Node<PlaceNodeData, "place">>) {
  const { kind, asset } = place;
  const Icon = kind !== "asset" ? PLACE_ICONS[kind] : asset!.assetType === "Storage" || place.runs.every((run) => run.stores) ? Database : asset!.assetType === "Cloud Account" ? Cloud : Server;
  return (
    <div className={cn("h-full w-full rounded-xl border bg-muted/50 px-4 py-2", kind !== "asset" && "border-dashed")}>
      <Ends className={HIDDEN} />
      <div className="flex items-center gap-1.5 text-[13px] font-semibold">
        <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        {asset ? (
          <Link href={`/assets/${asset.id}`} title={asset.name} className="nopan truncate hover:text-primary hover:underline">
            {asset.name}
          </Link>
        ) : (
          <span className="truncate">{titleOf(place)}</span>
        )}
        {asset && <ExternalLink className="size-3 shrink-0 text-muted-foreground" aria-hidden />}
      </div>
      <p className="truncate text-[11px] text-muted-foreground" title={subtitleOf(place)}>
        {subtitleOf(place)}
      </p>
    </div>
  );
}

export type RunNodeData = { run: Run; delta: DeltaStatus | null; dimmed: boolean };

/** An application on a server, with the address under which it is reached. */
export function RunNode({ data: { run, delta, dimmed }, selected }: NodeProps<Node<RunNodeData, "run">>) {
  const { addresses = [], role } = run.deployment ?? {};
  const open = addresses.some(isPublic);
  const line = addresses.length ? `${shortAddress(addresses[0])}${addresses.length > 1 ? ` +${addresses.length - 1}` : ""}` : (role ?? run.app.businessDomain);
  return (
    <div
      className={cn("flex h-full w-full flex-col justify-center gap-0.5 rounded-lg border bg-card px-2.5 shadow-sm transition-opacity", selected && "ring-2 ring-ring", dimmed && "opacity-25")}
      style={frame(delta ? DELTA_COLOR[delta] : run.stores ? "var(--series-3)" : "var(--series-1)", delta)}
    >
      <Ends className={HIDDEN} />
      <div className="flex items-center gap-1.5">
        {run.stores && <Database className="size-3 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="truncate text-[13px] font-semibold leading-tight" title={run.app.name}>
          {run.app.name}
        </span>
      </div>
      <div className="flex items-center gap-1 text-[11px] leading-tight text-muted-foreground">
        {open && <Globe className="size-3 shrink-0" aria-label="Reachable from the Internet" />}
        <span className="truncate" title={addresses.length ? addresses.join("\n") : line}>
          {line}
        </span>
        {delta && delta !== "unchanged" && <DeltaMark status={delta} />}
      </div>
    </div>
  );
}

export function InternetNode() {
  return (
    <div className="flex h-full w-full items-center justify-center gap-1.5 rounded-full border-2 bg-card text-xs font-semibold shadow-sm">
      <Ends className={HIDDEN} />
      <Globe className="size-4 text-muted-foreground" aria-hidden />
      Internet
    </div>
  );
}

export const nodeTypes = { app: AppNode, small: SmallNode, lane: LaneNode, place: PlaceNode, run: RunNode, internet: InternetNode };
