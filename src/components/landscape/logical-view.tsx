"use client";

import type { Edge, Node } from "@xyflow/react";
import { ExternalLink, UserRound } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import { CLASSIFICATION_TONE, ClassificationBadge, DeltaBadge, LifecycleBadge, StateBadge } from "@/components/badges";
import { EmptyState } from "@/components/layout/page-header";
import { useViewMode } from "@/components/layout/view-mode";
import { Badge, TONE_VAR } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";
import { setUrlParams, useUrlFlag, useUrlState } from "@/components/url-state";
import { DELTA_META, type DeltaStatus } from "@/lib/delta";
import { DATA_CLASSIFICATIONS } from "@/lib/domain";
import { pluralize } from "@/lib/utils";
import { APP_SIZE } from "./applications";
import { arrow, Details, LegendBar, LegendRow, MapCanvas, ROOM_FOR_LINES, sized, useSelection, type RouteEdgeData } from "./canvas";
import { DELTA_COLOR, DELTA_SIGN, NEUTRAL } from "./colors";
import type { LandscapeData, MapDataObject } from "./data";
import { Switches, type Switch } from "./filters";
import { labelOf, logicalGraph, type LogicalEdge } from "./logical";
import { logicalLayout } from "./logical-layout";
import type { AppNodeData } from "./nodes";

const EXTERNAL = "var(--series-7)";

const PersonalBadge = () => (
  <Badge tone="violet" icon={<UserRound className="size-3" aria-hidden />}>
    Personal data
  </Badge>
);

const ObjectLine = ({ object, children }: { object: MapDataObject; children?: React.ReactNode }) => (
  <li className="flex flex-col gap-1 border-t pt-2 first:border-0 first:pt-0">
    <Link href={`/data-objects/${object.id}`} className="w-fit text-sm font-medium hover:text-primary hover:underline">
      {object.name}
    </Link>
    <span className="flex flex-wrap gap-1">
      <ClassificationBadge value={object.classification} />
      {object.personalData && <PersonalBadge />}
    </span>
    {children}
  </li>
);

export function LogicalView({ data }: { data: LandscapeData }) {
  const { mode } = useViewMode();
  const [storedObject, setDataObject] = useUrlState("object");
  const dataObject = data.dataObjects.some((object) => object.id === storedObject) ? storedObject : "";
  const [classification, setClassification] = useUrlState<string>("classification", "", ["", ...DATA_CLASSIFICATIONS]);
  const [personalData, setPersonalData] = useUrlFlag("personal");
  const [undescribed, setUndescribed] = useUrlFlag("undescribed", true);
  const [selected, setSelected] = useSelection();

  const graph = useMemo(() => logicalGraph(data, { mode, dataObject, classification, personalData, undescribed }), [data, mode, dataObject, classification, personalData, undescribed]);
  const { boxes, paths, labels } = useMemo(() => logicalLayout(graph), [graph]);
  const names = useMemo(() => new Map(data.apps.map((a) => [a.id, a.name])), [data.apps]);

  const app = selected?.type === "app" ? graph.apps.find((a) => a.id === selected.id) : undefined;
  const edge = selected?.type === "flow" ? graph.edges.find((e) => e.id === selected.id) : undefined;
  const own = app ? graph.edges.filter((e) => e.from === app.id || e.to === app.id) : [];
  const near = new Set(own.flatMap((e) => [e.from, e.to]));
  const bright = ({ id }: LogicalEdge) => (app ? own.some((e) => e.id === id) : !edge || edge.id === id);

  const nodes = graph.apps.map((a): Node => ({
    id: a.id,
    type: "app",
    position: boxes.get(a.id)!,
    ...sized(APP_SIZE),
    selected: a.id === app?.id,
    ariaLabel: a.name,
    data: {
      app: a,
      color: mode === "delta" ? DELTA_COLOR[a.delta] : a.hostingModel === "SaaS" ? EXTERNAL : "var(--axis)",
      note: a.hostingModel === "SaaS" ? "SaaS" : a.criticality,
      delta: mode === "delta" ? a.delta : null,
      dimmed: !!app && !near.has(a.id),
    } satisfies AppNodeData,
  }));
  const edges = graph.edges.map((e): Edge => {
    const label = labelOf(e);
    const color = mode === "delta" ? DELTA_COLOR[e.delta] : e.classification ? TONE_VAR[CLASSIFICATION_TONE[e.classification]] : NEUTRAL;
    return {
      id: e.id,
      source: e.from,
      target: e.to,
      type: "route",
      selected: e.id === edge?.id,
      ariaLabel: label ? `${names.get(e.from)} to ${names.get(e.to)}: ${label.text}, ${label.note}` : `${names.get(e.from)} and ${names.get(e.to)}: nobody has said which data`,
      markerEnd: label ? arrow(color) : undefined,
      markerStart: e.bothWays ? arrow(color) : undefined,
      style: {
        stroke: color,
        strokeWidth: e.id === edge?.id ? 3 : label ? 1.75 : 1,
        strokeDasharray: !label || (mode === "delta" && e.delta === "removed") ? "5 4" : undefined,
        opacity: bright(e) ? 1 : 0.15,
      },
      data: {
        points: paths.get(e.id)!,
        label: label && {
          at: labels.get(e.id)!,
          text: label.text,
          note: label.note,
          icon: e.personalData && <UserRound className="size-2.5 shrink-0" aria-hidden />,
          color,
        },
        dimmed: !bright(e),
      } satisfies RouteEdgeData,
    };
  });

  const filtered = !!(dataObject || classification || personalData);
  const described = graph.edges.filter((e) => e.classification);
  /** What an application gets (or gives away), with whom. */
  const exchange = (incoming: boolean) => {
    const byObject = new Map<string, { object: MapDataObject; others: Set<string> }>();
    for (const e of own) {
      if (!e.bothWays && (e.to === app!.id) !== incoming) continue;
      for (const { object } of e.carried) {
        const entry = byObject.get(object.id) ?? { object, others: new Set() };
        entry.others.add(names.get(e.from === app!.id ? e.to : e.from)!);
        byObject.set(object.id, entry);
      }
    }
    return [...byObject.values()];
  };

  return (
    <>
      <div className="flex flex-col gap-2 xl:flex-row xl:flex-wrap xl:items-center">
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <NativeSelect value={dataObject} onChange={(e) => setDataObject(e.target.value)} aria-label="Data object" className="w-full sm:w-auto sm:min-w-36">
            <option value="">All data objects</option>
            {data.dataObjects.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect value={classification} onChange={(e) => setClassification(e.target.value)} aria-label="Classification" className="w-full sm:w-auto sm:min-w-36">
            <option value="">All classifications</option>
            {DATA_CLASSIFICATIONS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Switches
          items={[
            ["Personal data only", personalData, setPersonalData],
            // They do not say whether they match a filter, and are left out then.
            ...(filtered ? [] : [["Interfaces without data objects", undescribed, setUndescribed] as Switch]),
          ]}
        />
      </div>

      {data.dataObjects.length === 0 && graph.undescribed > 0 && (
        <p className="rounded-lg border border-dashed px-4 py-3 text-sm">
          The dashed lines are your interfaces. To see which data goes there, name it once as a data object, e.g. “Customer” or “Invoice”, and add it to the interfaces that carry it.{" "}
          <Link href="/data-objects" className="font-medium text-primary hover:underline">
            Add data objects
          </Link>
        </p>
      )}

      {graph.edges.length === 0 ? (
        filtered || (graph.undescribed > 0 && !undescribed) ? (
          <EmptyState
            title={filtered ? "No data flow matches these filters" : "No interface says yet which data it carries"}
            description={filtered ? "Nothing with this data goes from one application to another in this architecture state." : "Show the interfaces without data objects to see what is still open."}
            action={
              <Button variant="outline" size="sm" onClick={() => setUrlParams({ object: null, classification: null, personal: null, undescribed: null })}>
                {filtered ? "Clear the filters" : "Show them"}
              </Button>
            }
          />
        ) : (
          <EmptyState title="No interfaces in this architecture state" description="Data flows come from interfaces. Open an application and add an interface to the application it exchanges data with." action={<Button asChild variant="outline" size="sm"><Link href="/applications">Open applications</Link></Button>} />
        )
      ) : (
        <MapCanvas
          nodes={nodes}
          edges={edges}
          shape={`${mode}|${dataObject}|${classification}|${personalData}|${undescribed}`}
          padding={ROOM_FOR_LINES}
          onNode={(node) => setSelected({ type: "app", id: node.id })}
          onEdge={(id) => setSelected({ type: "flow", id })}
          onClear={() => setSelected(null)}
          legend={
            <>
              <span className="font-semibold text-muted-foreground">
                {pluralize(graph.apps.length, "application")} · {pluralize(described.length, "data flow")}
              </span>
              {mode === "delta" ? (
                (Object.keys(DELTA_META) as DeltaStatus[]).map((k) => (
                  <LegendRow key={k} color={DELTA_COLOR[k]} dashed={k === "removed"}>
                    {DELTA_SIGN[k]}
                    {DELTA_META[k].label}
                  </LegendRow>
                ))
              ) : (
                <>
                  {DATA_CLASSIFICATIONS.map((c) => (
                    <LegendRow key={c} color={TONE_VAR[CLASSIFICATION_TONE[c]]}>
                      {c}
                    </LegendRow>
                  ))}
                  <LegendBar color={EXTERNAL}>Run by somebody else (SaaS)</LegendBar>
                </>
              )}
              <span className="flex items-center gap-1.5">
                <UserRound className="size-3" aria-hidden />
                Personal data
              </span>
              {graph.undescribed > 0 && !filtered && (
                <LegendRow color={NEUTRAL} dashed>
                  {pluralize(graph.undescribed, "interface does", "interfaces do")} not say which data
                </LegendRow>
              )}
            </>
          }
        >
          {app && (
            <Details kicker={app.businessDomain} title={app.name} onClose={() => setSelected(null)}>
              <div className="flex flex-wrap gap-1">
                <LifecycleBadge value={app.lifecycleStatus} />
                {mode === "delta" ? <DeltaBadge status={app.delta} /> : <StateBadge value={app.architectureState} />}
                <Badge>{app.hostingModel}</Badge>
              </div>
              {(["Gets", "Gives away"] as const).map((title) => {
                const rows = exchange(title === "Gets");
                return (
                  rows.length > 0 && (
                    <div key={title}>
                      <p className="mb-2 text-xs font-medium">{title}</p>
                      <ul className="flex flex-col gap-2">
                        {rows.map(({ object, others }) => (
                          <ObjectLine key={object.id} object={object}>
                            <span className="text-xs text-muted-foreground">
                              {title === "Gets" ? "from" : "to"} {[...others].join(", ")}
                            </span>
                          </ObjectLine>
                        ))}
                      </ul>
                    </div>
                  )
                );
              })}
              {own.some((e) => !e.classification) && <Silent edges={own.filter((e) => !e.classification)} />}
              <Button asChild size="sm" variant="outline" className="mt-auto">
                <Link href={`/applications/${app.id}`}>
                  Open application <ExternalLink />
                </Link>
              </Button>
            </Details>
          )}
          {edge && (
            <Details
              kicker={edge.classification ? "Data flow" : "Data not described"}
              title={`${names.get(edge.from)} ${edge.bothWays ? "↔" : edge.classification ? "→" : "–"} ${names.get(edge.to)}`}
              onClose={() => setSelected(null)}
            >
              {mode === "delta" && (
                <div>
                  <DeltaBadge status={edge.delta} />
                </div>
              )}
              {edge.classification ? (
                <>
                  <p className="text-xs text-muted-foreground">
                    {edge.bothWays ? `${names.get(edge.from)} and ${names.get(edge.to)} exchange` : `${names.get(edge.to)} gets from ${names.get(edge.from)}`}:
                  </p>
                  <ul className="flex flex-col gap-3">
                    {edge.carried.map(({ object, interfaces }) => (
                      <ObjectLine key={object.id} object={object}>
                        <span className="text-xs text-muted-foreground">
                          through{" "}
                          {interfaces.map((i, index) => (
                            <span key={i.id}>
                              {index > 0 && ", "}
                              <Link href={`/interfaces/${i.id}`} className="text-foreground hover:text-primary hover:underline">
                                {i.name}
                              </Link>
                            </span>
                          ))}
                        </span>
                      </ObjectLine>
                    ))}
                  </ul>
                </>
              ) : (
                <Silent edges={[edge]} />
              )}
            </Details>
          )}
        </MapCanvas>
      )}
      {graph.edges.length > 0 && (
        <p className="text-xs text-muted-foreground">
          An arrow points where the data goes, no matter which side starts the call. It has the colour of the most confidential data on it. Click it to see all of that data and the interfaces that carry it, or click an application to see what it gets
          and gives away.
        </p>
      )}
    </>
  );
}

/** Interfaces that still have to be described. The free text is often enough to do it. */
const Silent = ({ edges }: { edges: LogicalEdge[] }) => (
  <div className="flex flex-col gap-2 text-xs">
    <p className="text-muted-foreground">Nobody has said yet which data goes there. Open an interface and add its data objects:</p>
    <ul className="flex flex-col gap-2">
      {edges
        .flatMap((edge) => edge.interfaces)
        .map((i) => (
          <li key={i.id}>
            <Link href={`/interfaces/${i.id}`} className="text-sm font-medium hover:text-primary hover:underline">
              {i.name}
            </Link>
            {i.dataFlow && <p className="text-muted-foreground">{i.dataFlow}</p>}
          </li>
        ))}
    </ul>
  </div>
);
