"use client";

import type { Edge, Node } from "@xyflow/react";
import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { CriticalityBadge, DeltaBadge, LifecycleBadge, RiskBadge, SeverityIcon, StateBadge } from "@/components/badges";
import { FilterSelect } from "@/components/data-table-tools";
import { PossibleBadge, stepsAway } from "@/components/impact/impact-card";
import { EmptyState } from "@/components/layout/page-header";
import { useViewMode } from "@/components/layout/view-mode";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";
import { useUrlFlag, useUrlState } from "@/components/url-state";
import { DELTA_META, interfaceDelta, visibleInMode, type DeltaStatus } from "@/lib/delta";
import { CRITICALITIES, LIFECYCLE_STATUSES } from "@/lib/domain";
import { analyzeImpact, impactInView } from "@/lib/impact";
import { EOL_STATUS_META, RISK_META, type RiskLevel } from "@/lib/risk";
import { pluralize } from "@/lib/utils";
import { APP_SIZE, applicationGraph, dependencyLayout, focusOn, laneLayout, SMALL_SIZE, type ApplicationSelection } from "./applications";
import { arrow, Details, LegendBar, LegendRow, MapCanvas, sized, useSelection } from "./canvas";
import { CRITICALITY_COLOR, DELTA_COLOR, EOL_COLOR, LIFECYCLE_COLOR, NEUTRAL, RISK_COLOR, SERIES } from "./colors";
import type { LandscapeData, MapApp } from "./data";
import { Switches } from "./filters";
import type { AppNodeData, SmallNodeData } from "./nodes";

type ColorBy = "domain" | "risk" | "lifecycle" | "criticality";

export function ApplicationsView({ data }: { data: LandscapeData }) {
  const { mode } = useViewMode();
  const router = useRouter();
  const [domain, setDomain] = useUrlState("domain");
  const [criticality, setCriticality] = useUrlState("criticality");
  const [lifecycle, setLifecycle] = useUrlState<string>("lifecycle", "operational");
  const [colorBy, setColorBy] = useUrlState<ColorBy>("color", "domain", ["domain", "risk", "lifecycle", "criticality"]);
  const [layout, setLayout] = useUrlState<"flow" | "lanes">("layout", "flow", ["flow", "lanes"]);
  const [technologies, setTechnologies] = useUrlFlag("technologies");
  const [assets, setAssets] = useUrlFlag("assets");
  const [showLabels, setShowLabels] = useUrlFlag("labels");
  const [highRisk, setHighRisk] = useUrlFlag("highRisk");
  const [showImpact, setShowImpact] = useUrlFlag("impact");
  const [selected, setSelected] = useSelection();
  const selection = selected?.type === "app" || selected?.type === "interface" ? (selected as ApplicationSelection) : null;

  const appById = useMemo(() => new Map(data.apps.map((a) => [a.id, a])), [data.apps]);
  const domainColor = useMemo(() => new Map(data.domains.map((d, i) => [d, SERIES[i] ?? NEUTRAL])), [data.domains]);
  const selectedApp = selection?.type === "app" ? appById.get(selection.id) : undefined;
  const selectedInterface = selection?.type === "interface" ? data.interfaces.find((i) => i.id === selection.id) : undefined;

  // Over the whole landscape: what the filters hide still passes an outage on.
  const impact = useMemo(
    () => (showImpact && selectedApp ? impactInView(mode, (landscape) => analyzeImpact({ applications: data.apps, interfaces: data.interfaces, assets: data.assets, applicationAssets: data.applicationAssets }, { type: "application", id: selectedApp.id }, landscape)) : null),
    [showImpact, selectedApp, data, mode],
  );

  const graph = useMemo(() => applicationGraph(data, { mode, domain, criticality, lifecycle, highRisk, technologies, assets }), [data, mode, domain, criticality, lifecycle, highRisk, technologies, assets]);
  const { positions, lanes } = useMemo(() => (layout === "flow" ? { positions: dependencyLayout(graph), lanes: [] } : laneLayout(graph, data.domains)), [graph, layout, data.domains]);

  const colorOf = (app: MapApp) => {
    if (mode === "delta") return DELTA_COLOR[app.delta];
    if (colorBy === "risk") return RISK_COLOR[app.riskLevel];
    if (colorBy === "lifecycle") return LIFECYCLE_COLOR[app.lifecycleStatus];
    if (colorBy === "criticality") return CRITICALITY_COLOR[app.criticality];
    return domainColor.get(app.businessDomain) ?? NEUTRAL;
  };

  const focus = focusOn(graph, selection, impact, !!selectedApp && visibleInMode(selectedApp.architectureState, mode));
  const dimmed = (id: string) => !!focus?.nodes && !focus.nodes.has(id);
  const distances = new Map(impact?.map((row) => [row.id, row.distance]));
  const small = (id: string, label: string, sublabel: string, color: string, kind: "tech" | "asset"): Node => ({
    id,
    type: "small",
    position: positions.get(id)!,
    ...sized(SMALL_SIZE),
    ariaLabel: `${label}, ${sublabel}`,
    data: { label, sublabel, color, kind, dimmed: dimmed(id) } satisfies SmallNodeData,
  });
  const nodes: Node[] = [
    ...lanes.map(({ label, x, y, width, height }): Node => ({ id: `lane:${label}`, type: "lane", position: { x, y }, ...sized({ width, height }), data: { label }, selectable: false, focusable: false, zIndex: -1 })),
    ...graph.apps.map((app): Node => ({
      id: app.id,
      type: "app",
      position: positions.get(app.id)!,
      ...sized(APP_SIZE),
      selected: app.id === selectedApp?.id,
      ariaLabel: app.name,
      data: { app, color: colorOf(app), note: app.criticality, delta: mode === "delta" ? app.delta : null, dimmed: dimmed(app.id), distance: distances.get(app.id) } satisfies AppNodeData,
    })),
    ...graph.technologies.map((t) => small(`tech:${t.id}`, t.label, `${EOL_STATUS_META[t.eol].label} · ${t.standardizationStatus}`, EOL_COLOR[t.eol], "tech")),
    ...graph.assets.map((a) => small(`asset:${a.id}`, a.name, `${a.assetType} · ${a.environment}`, NEUTRAL, "asset")),
  ];
  const edges: Edge[] = [
    ...graph.interfaces.map((i): Edge => {
      const status = interfaceDelta(i);
      const stroke = mode === "delta" ? DELTA_COLOR[status] : i.integrationPattern === "Event Streaming" ? "var(--series-7)" : "var(--axis)";
      const active = !!focus?.edges.has(i.id);
      const own = selectedApp && (i.sourceApplicationId === selectedApp.id || i.targetApplicationId === selectedApp.id);
      return {
        id: i.id,
        source: i.sourceApplicationId,
        target: i.targetApplicationId,
        type: "smoothstep",
        label: showLabels || (active && (own || !impact)) ? i.name : undefined,
        ariaLabel: `${i.name}: ${appById.get(i.sourceApplicationId)?.name} to ${appById.get(i.targetApplicationId)?.name}`,
        animated: i.integrationPattern === "Event Streaming" || i.integrationPattern === "Asynchronous Messaging",
        markerEnd: arrow(stroke),
        markerStart: i.direction === "Bidirectional" ? arrow(stroke) : undefined,
        style: {
          stroke,
          strokeWidth: active ? 2.5 : mode === "delta" && status !== "unchanged" ? 2 : 1.5,
          strokeDasharray: mode === "delta" && status === "removed" ? "6 4" : undefined,
          opacity: focus && !active ? 0.15 : 1,
        },
      };
    }),
    ...graph.uses.map(({ id, source, target, kind }): Edge => ({
      id,
      source,
      target,
      type: "default",
      style: { stroke: "var(--axis)", strokeDasharray: kind === "tech" ? "3 3" : "1 3", opacity: focus?.nodes && source !== selectedApp?.id ? 0.1 : 0.7 },
      selectable: false,
      focusable: false,
    })),
  ];

  const legend: [label: string, color: string][] =
    mode === "delta"
      ? (Object.keys(DELTA_META) as DeltaStatus[]).map((k) => [DELTA_META[k].label, DELTA_COLOR[k]])
      : colorBy === "risk"
        ? (Object.keys(RISK_META) as RiskLevel[]).map((k) => [RISK_META[k].label, RISK_COLOR[k]])
        : colorBy === "lifecycle"
          ? LIFECYCLE_STATUSES.map((k) => [k, LIFECYCLE_COLOR[k]])
          : colorBy === "criticality"
            ? CRITICALITIES.map((k) => [k, CRITICALITY_COLOR[k]])
            : data.domains.map((d, i) => [i < SERIES.length ? d : `${d} (other)`, domainColor.get(d)!]);

  return (
    <>
      <div className="flex flex-col gap-2 xl:flex-row xl:flex-wrap xl:items-center">
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <FilterSelect label="Domains" value={domain} onChange={setDomain} options={data.domains} />
          <FilterSelect label="Criticalities" value={criticality} onChange={setCriticality} options={CRITICALITIES} />
          <NativeSelect value={lifecycle} onChange={(e) => setLifecycle(e.target.value)} aria-label="Lifecycle" className="w-full sm:w-auto">
            <option value="operational">All except retired</option>
            <option value="all">All lifecycles</option>
            {LIFECYCLE_STATUSES.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            value={colorBy}
            onChange={(e) => setColorBy(e.target.value as ColorBy)}
            aria-label="Colour by"
            disabled={mode === "delta"}
            className="w-full sm:w-auto"
            title={mode === "delta" ? "Delta view colours by change type" : undefined}
          >
            <option value="domain">Colour: business domain</option>
            <option value="risk">Colour: risk level</option>
            <option value="lifecycle">Colour: lifecycle</option>
            <option value="criticality">Colour: criticality</option>
          </NativeSelect>
          <NativeSelect value={layout} onChange={(e) => setLayout(e.target.value as "flow" | "lanes")} aria-label="Layout" className="w-full sm:w-auto">
            <option value="flow">Layout: dependencies</option>
            <option value="lanes">Layout: domain lanes</option>
          </NativeSelect>
        </div>
        <Switches
          items={[
            ["Technologies", technologies, setTechnologies],
            ["IT assets", assets, setAssets],
            ["Interface labels", showLabels, setShowLabels],
            ["High risk only", highRisk, setHighRisk],
            ["Impact of the selected application", showImpact, setShowImpact],
          ]}
        />
      </div>

      {graph.apps.length === 0 ? (
        <EmptyState
          title={data.apps.length ? "No application matches these filters" : "No applications yet"}
          description={data.apps.length ? "Choose other filters, or another architecture state in the header." : "Add your applications and the interfaces between them, and they appear here."}
          action={!data.apps.length && <Button asChild variant="outline" size="sm"><Link href="/applications">Open applications</Link></Button>}
        />
      ) : (
      <MapCanvas
        nodes={nodes}
        edges={edges}
        shape={`${mode}|${domain}|${criticality}|${lifecycle}|${highRisk}|${layout}|${technologies}|${assets}`}
        onNode={(node) => {
          const [type, id] = node.id.split(":");
          if (node.type === "app") setSelected({ type: "app", id: node.id });
          else if (type === "tech") router.push(`/technologies/${id}`);
          else if (type === "asset") router.push(`/assets/${id}`);
        }}
        onEdge={(id) => setSelected({ type: "interface", id })}
        onClear={() => setSelected(null)}
        legend={
          <>
            <span className="font-semibold text-muted-foreground">
              {pluralize(graph.apps.length, "application")} · {pluralize(graph.interfaces.length, "interface")}
            </span>
            {legend.map(([label, color]) => (
              <LegendBar key={label} color={color}>
                {label}
              </LegendBar>
            ))}
            <LegendRow color="var(--series-7)" dashed>
              Async / event flow (animated)
            </LegendRow>
          </>
        }
      >
        {selectedApp && (
          <Details kicker={selectedApp.businessDomain} title={selectedApp.name} onClose={() => setSelected(null)}>
            <div className="flex flex-wrap gap-1">
              <CriticalityBadge value={selectedApp.criticality} />
              <LifecycleBadge value={selectedApp.lifecycleStatus} />
              <StateBadge value={selectedApp.architectureState} />
              {mode === "delta" && <DeltaBadge status={selectedApp.delta} />}
              <RiskBadge level={selectedApp.riskLevel} score={selectedApp.riskScore} />
            </div>
            {selectedApp.findings.length > 0 && (
              <ul className="flex flex-col gap-1.5">
                {selectedApp.findings.map((f, i) => (
                  <li key={i} className="flex gap-2 text-xs">
                    <SeverityIcon severity={f.severity} className="mt-px size-3.5 shrink-0" />
                    {f.message}
                  </li>
                ))}
              </ul>
            )}
            {impact && (
              <div className="text-xs">
                <p className="mb-1 font-medium">
                  {!visibleInMode(selectedApp.architectureState, mode) ? "Not part of this architecture state" : impact.length ? `Affected if it goes away (${impact.length})` : "No application depends on it"}
                </p>
                <ol className="flex flex-col gap-1">
                  {impact.map((row) => (
                    <li key={row.id} className="flex items-baseline justify-between gap-2">
                      <span>
                        {row.name} {!row.certain && <PossibleBadge />}
                      </span>
                      <span className="shrink-0 text-muted-foreground">{stepsAway(row.distance)}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            <div className="text-xs text-muted-foreground">
              <p className="mb-1 font-medium text-foreground">Interfaces in this view</p>
              {graph.interfaces
                .filter((i) => i.sourceApplicationId === selectedApp.id || i.targetApplicationId === selectedApp.id)
                .map((i) => {
                  const outbound = i.sourceApplicationId === selectedApp.id;
                  return (
                    <p key={i.id}>
                      {outbound ? "→" : "←"} {appById.get(outbound ? i.targetApplicationId : i.sourceApplicationId)?.name} ({i.name})
                    </p>
                  );
                })}
            </div>
            <Button asChild size="sm" variant="outline" className="mt-auto">
              <Link href={`/applications/${selectedApp.id}`}>
                Open application <ExternalLink />
              </Link>
            </Button>
          </Details>
        )}
        {selectedInterface && (
          <Details kicker="Interface" title={selectedInterface.name} onClose={() => setSelected(null)}>
            <div className="flex flex-wrap gap-1">
              <StateBadge value={selectedInterface.architectureState} />
              {mode === "delta" && <DeltaBadge status={interfaceDelta(selectedInterface)} />}
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
              {[
                ["From", appById.get(selectedInterface.sourceApplicationId)?.name],
                ["To", appById.get(selectedInterface.targetApplicationId)?.name],
                ["Pattern", selectedInterface.integrationPattern],
                ["Protocol", selectedInterface.protocol],
                ["Direction", selectedInterface.direction],
                ["Data flow", selectedInterface.dataFlow],
              ].map(([term, value]) => (
                <div key={term} className="contents">
                  <dt className="text-muted-foreground">{term}</dt>
                  <dd>{value ?? "—"}</dd>
                </div>
              ))}
            </dl>
            <Button asChild size="sm" variant="outline" className="mt-auto">
              <Link href={`/interfaces/${selectedInterface.id}`}>
                Open interface <ExternalLink />
              </Link>
            </Button>
          </Details>
        )}
      </MapCanvas>
      )}
      {graph.apps.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Click an application to highlight its neighbourhood – or, with the impact option, everything affected if it goes away and how many steps away it is. Click an interface for its details, or a technology / asset to open it.
          The global architecture state switcher controls which systems and interfaces are shown.
        </p>
      )}
    </>
  );
}
