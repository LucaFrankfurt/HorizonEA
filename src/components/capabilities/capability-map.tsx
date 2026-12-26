"use client";

import Link from "next/link";
import { useMemo } from "react";
import { FilterSelect, SearchInput } from "@/components/data-table-tools";
import type { Option } from "@/components/forms/entity-form";
import { EmptyState } from "@/components/layout/page-header";
import { useViewMode } from "@/components/layout/view-mode";
import { TONE_VAR } from "@/components/ui/badge";
import { useUrlState } from "@/components/url-state";
import { capabilityTree, filterTree, flatten, type CapabilityInput, type CapabilityNode } from "@/lib/capabilities";
import { RISK_META, type ApplicationRisk, type RiskLevel } from "@/lib/risk";
import { cn, pluralize } from "@/lib/utils";
import { NewCapabilityButton } from "./capability-actions";

type ColorBy = "risk" | "coverage";
const COVERAGE = {
  "Without an application": (n: CapabilityNode) => n.coverage === "gap",
  "Several applications": (n: CapabilityNode) => n.coverage === "overlap",
};
const RISKS: RiskLevel[] = ["critical", "high", "medium", "low", "none"];

/** Colour of a box, always repeated in its text. */
const toneOf = (node: CapabilityNode, colorBy: ColorBy) =>
  node.coverage === "gap" ? "gray" : colorBy === "risk" ? RISK_META[node.worstRisk].tone : node.coverage === "overlap" ? "amber" : "blue";

function describe(node: CapabilityNode) {
  if (node.coverage === "gap") return "No application";
  const risk = node.worstRisk === "none" ? "no risk" : `${RISK_META[node.worstRisk].label.toLowerCase()} risk`;
  return `${pluralize(node.applicationCount, "application")}, ${risk}`;
}

function Box({ node, colorBy, level }: { node: CapabilityNode; colorBy: ColorBy; level: number }) {
  const Heading = level === 0 ? "h2" : level === 1 ? "h3" : "h4";
  return (
    <section
      className={cn("flex flex-col gap-2 rounded-lg border p-3", level === 0 && "bg-card", node.coverage === "gap" && "border-dashed")}
      style={level === 0 ? undefined : { ["--tone" as string]: TONE_VAR[toneOf(node, colorBy)], background: "color-mix(in oklab, var(--tone) 13%, var(--card))", borderColor: "color-mix(in oklab, var(--tone) 45%, transparent)" }}
    >
      <div>
        <Heading className={level === 0 ? "text-base font-semibold" : "text-sm font-medium"}>
          <Link href={`/capabilities/${node.id}`} className="hover:underline">
            {node.name}
          </Link>
        </Heading>
        <p className="text-xs text-foreground/75">{describe(node)}</p>
      </div>
      {node.children.length > 0 && (
        <div className={cn("grid gap-2", level === 0 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1")}>
          {node.children.map((child) => (
            <Box key={child.id} node={child} colorBy={colorBy} level={level + 1} />
          ))}
        </div>
      )}
    </section>
  );
}

/** Nested boxes: what the business does, and how well applications support it in the selected architecture state. */
export function CapabilityMap({ model, risks, parents }: { model: Omit<CapabilityInput, "risks">; risks: Record<string, ApplicationRisk>; parents: Option[] }) {
  const { mode } = useViewMode();
  const [q, setQ] = useUrlState("q");
  const [coverage, setCoverage] = useUrlState<string>("coverage", "", Object.keys(COVERAGE));
  const [risk, setRisk] = useUrlState("risk");
  const [colorBy, setColorBy] = useUrlState<ColorBy>("color", "risk", ["risk", "coverage"]);

  const tree = useMemo(() => capabilityTree({ ...model, risks: new Map(Object.entries(risks)) }, mode), [model, risks, mode]);
  const all = flatten(tree);
  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle && !coverage && !risk) return tree;
    return filterTree(
      tree,
      (n) =>
        (!needle || `${n.name} ${n.applications.map((a) => a.name).join(" ")}`.toLowerCase().includes(needle)) &&
        (!coverage || COVERAGE[coverage as keyof typeof COVERAGE](n)) &&
        (!risk || (n.coverage !== "gap" && RISK_META[n.worstRisk].label === risk)),
    );
  }, [tree, q, coverage, risk]);

  if (!all.length) {
    return (
      <EmptyState
        title="No capabilities yet"
        description="Describe what your business does, from the top level down, and link the applications that support it."
        action={<NewCapabilityButton parents={parents} />}
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        {pluralize(all.length, "capability", "capabilities")}: {all.filter(COVERAGE["Without an application"]).length} without an application,{" "}
        {all.filter(COVERAGE["Several applications"]).length} supported by several.
      </p>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <SearchInput value={q} onChange={setQ} placeholder="Search capabilities or applications…" />
        <FilterSelect label="Coverage" value={coverage} onChange={setCoverage} options={Object.keys(COVERAGE)} />
        <FilterSelect label="Risks" value={risk} onChange={setRisk} options={RISKS.map((r) => RISK_META[r].label)} />
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={colorBy === "coverage"} onChange={(e) => setColorBy(e.target.checked ? "coverage" : "risk")} className="size-4 accent-[var(--primary)]" />
          Highlight overlaps instead of risks
        </label>
        <div className="sm:ml-auto">
          <NewCapabilityButton parents={parents} />
        </div>
      </div>
      {visible.length ? (
        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
          {visible.map((node) => (
            <Box key={node.id} node={node} colorBy={colorBy} level={0} />
          ))}
        </div>
      ) : (
        <EmptyState title="No capabilities match" />
      )}
    </div>
  );
}
