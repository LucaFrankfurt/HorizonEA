"use client";

import "@xyflow/react/dist/style.css";
import { Background, BaseEdge, Controls, EdgeLabelRenderer, MarkerType, ReactFlow, useReactFlow, type Edge, type EdgeProps, type FitViewOptions, type Node } from "@xyflow/react";
import { X } from "lucide-react";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useUrlState } from "@/components/url-state";
import { cn } from "@/lib/utils";
import { svgPath, type Point, type Size } from "./layout";
import { nodeTypes } from "./nodes";

export const arrow = (color: string) => ({ type: MarkerType.ArrowClosed, color, width: 16, height: 16 });

/** Tells React Flow the size of a node. Otherwise it hides it after every change until it has measured it, and a hidden node loses the focus. */
export const sized = ({ width, height }: Size) => ({ width, height, measured: { width, height } });

export interface Selection {
  /** "app" means the same in every view; the others are lines of one of them. */
  type: string;
  id: string;
}

/** What is selected lives in the address as well, so a link shows the same details. */
export function useSelection(): [Selection | null, (next: Selection | null) => void] {
  const [stored, setStored] = useUrlState("selected");
  const selection = useMemo(() => {
    const [type, id] = stored.split(":");
    return id ? { type, id } : null;
  }, [stored]);
  return [selection, useCallback((next) => setStored(next ? `${next.type}:${next.id}` : ""), [setStored])];
}

export type RouteEdgeData = {
  points: Point[];
  label?: { at: Point; text: string; note?: string; icon?: React.ReactNode; color: string } | null;
  dimmed: boolean;
};

/** A line along a way worked out before, with a label where nothing else is. */
function RouteEdge({ id, data, style, markerEnd, markerStart, selected }: EdgeProps<Edge<RouteEdgeData, "route">>) {
  const { points, label, dimmed } = data!;
  return (
    <>
      <BaseEdge id={id} path={svgPath(points)} style={style} markerEnd={markerEnd} markerStart={markerStart} interactionWidth={16} />
      {label && (
        <EdgeLabelRenderer>
          <div
            className={cn("nopan pointer-events-auto absolute cursor-pointer rounded-md border bg-card px-1.5 py-px text-center leading-tight shadow-xs transition-opacity", selected && "ring-2 ring-ring", dimmed && "opacity-25")}
            style={{ transform: `translate(-50%, -50%) translate(${label.at.x}px, ${label.at.y}px)`, borderColor: label.color }}
            data-edge={id}
          >
            {label.text && <p className="whitespace-nowrap text-[11px] font-medium">{label.text}</p>}
            {label.note && (
              <p className="flex items-center justify-center gap-1 whitespace-nowrap text-[10px] text-muted-foreground">
                {label.icon}
                {label.note}
              </p>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const edgeTypes = { route: RouteEdge };
type Padding = FitViewOptions["padding"];
/** For lines that go round the boxes on the right, which React Flow does not count in. */
export const ROOM_FOR_LINES: Padding = { y: "4%", left: "4%", right: "8%" };

/** Everything at once; on a phone only as much as can still be read. */
const fit = (padding: Padding) => ({ padding, maxZoom: 1.1, minZoom: window.innerWidth < 640 ? 0.5 : undefined });

export function MapCanvas({
  nodes,
  edges,
  shape,
  padding = 0.08,
  legend,
  onNode,
  onEdge,
  onClear,
  children,
}: {
  nodes: Node[];
  edges: Edge[];
  /** Changes when other things are drawn, and not when something is selected: then the map is fitted in again. */
  shape: string;
  padding?: Padding;
  legend: React.ReactNode;
  onNode: (node: Node) => void;
  onEdge: (id: string) => void;
  onClear: () => void;
  /** Details of the selection. */
  children?: React.ReactNode;
}) {
  const { resolvedTheme } = useTheme();
  const { fitView } = useReactFlow();
  useEffect(() => {
    const timer = setTimeout(() => fitView({ ...fit(padding), duration: 300 }), 50);
    return () => clearTimeout(timer);
  }, [shape, padding, fitView]);

  return (
    <div className="overflow-hidden rounded-xl border bg-card" onKeyDown={(event) => event.key === "Escape" && onClear()}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-3 py-2 text-[11px]">{legend}</div>
      <div className="relative h-[calc(100dvh-19rem)] min-h-[520px]">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          colorMode={resolvedTheme === "dark" ? "dark" : "light"}
          fitView
          fitViewOptions={fit(padding)}
          minZoom={0.15}
          maxZoom={2}
          nodesConnectable={false}
          nodesDraggable={false}
          deleteKeyCode={null}
          selectNodesOnDrag={false}
          ariaLabelConfig={{ "node.a11yDescription.default": "Press Enter to see the details, Escape to close them.", "edge.a11yDescription.default": "Press Enter to see the details, Escape to close them." }}
          onPaneClick={onClear}
          onNodeClick={(_, node) => node.selectable === false && onClear()}
          // A click and Enter on something focused both arrive here.
          onNodesChange={(changes) => {
            const picked = changes.find((change) => change.type === "select" && change.selected);
            const node = picked?.type === "select" && nodes.find(({ id }) => id === picked.id);
            if (node) onNode(node);
          }}
          onEdgesChange={(changes) => {
            const picked = changes.find((change) => change.type === "select" && change.selected);
            if (picked?.type === "select") onEdge(picked.id);
          }}
        >
          <Background gap={20} size={1} color="var(--grid)" />
          <Controls showInteractive={false} />
        </ReactFlow>
        {children}
      </div>
    </div>
  );
}

export const LegendRow = ({ color, dashed, children }: { color: string; dashed?: boolean; children: React.ReactNode }) => (
  <span className="flex items-center gap-1.5">
    <svg width="22" height="6" aria-hidden className="shrink-0">
      <line x1="0" y1="3" x2="22" y2="3" stroke={color} strokeWidth="2" strokeDasharray={dashed ? "5 3" : undefined} />
    </svg>
    {children}
  </span>
);

/** The coloured edge of a box. */
export const LegendBar = ({ color, children }: { color: string; children: React.ReactNode }) => (
  <span className="flex items-center gap-1.5">
    <span className="h-2.5 w-1 rounded-sm" style={{ background: color }} />
    {children}
  </span>
);

const FOCUSED = ".react-flow__node:focus-visible, .react-flow__edge:focus-visible";

/** Beside the map. Opened with the keyboard it takes the focus, and gives it back when it closes. */
export function Details({ kicker, title, onClose, children }: { kicker: string; title: React.ReactNode; onClose: () => void; children: React.ReactNode }) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    if (!opener?.matches(FOCUSED)) return;
    panel.current?.focus();
    // Only when the focus went away with the panel.
    return () => {
      if (document.activeElement === document.body) (opener as HTMLElement).focus();
    };
  }, []);
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Details"
      className="absolute inset-y-3 right-3 z-10 flex w-[min(340px,calc(100%-1.5rem))] flex-col gap-3 overflow-y-auto rounded-xl border bg-card p-4 shadow-xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <button onClick={onClose} className="absolute right-2 top-2 rounded-md p-1 text-muted-foreground hover:bg-muted" aria-label="Close details">
        <X className="size-4" />
      </button>
      <div className="pr-6">
        <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{kicker}</p>
        <h2 className="break-words text-base font-semibold">{title}</h2>
      </div>
      {children}
    </aside>
  );
}
