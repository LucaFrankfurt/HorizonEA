"use client";

import type { Edge, Node } from "@xyflow/react";
import { ExternalLink, Globe, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import { DeltaBadge, LifecycleBadge } from "@/components/badges";
import { PlaceState, placeSource } from "@/components/deployments/place-facts";
import { useHasRole } from "@/components/layout/access";
import { EmptyState } from "@/components/layout/page-header";
import { useViewMode } from "@/components/layout/view-mode";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";
import { useUrlState } from "@/components/url-state";
import { DELTA_META, type DeltaStatus } from "@/lib/delta";
import type { Environment } from "@/lib/domain";
import { addressText, isPublic, shortAddress } from "@/lib/place-addresses";
import { pluralize } from "@/lib/utils";
import { arrow, Details, LegendRow, MapCanvas, ROOM_FOR_LINES, sized, useSelection, type RouteEdgeData } from "./canvas";
import { DELTA_COLOR, DELTA_SIGN, NEUTRAL } from "./colors";
import type { LandscapeData } from "./data";
import type { PlaceNodeData, RunNodeData } from "./nodes";
import { edgeLabel, environmentsOf, INTERNET, physicalGraph, subtitleOf, titleOf, type PhysicalEdge, type Reason, type Run } from "./physical";
import { physicalLayout } from "./physical-layout";

const UNENCRYPTED = "var(--status-serious)";

const Unencrypted = () => (
  <Badge tone="orange" icon={<TriangleAlert className="size-3" aria-hidden />} title="The protocol or address names one that does not encrypt. Check whether that is still true, and whether it matters there.">
    Not encrypted – check this
  </Badge>
);

export function PhysicalView({ data }: { data: LandscapeData }) {
  const { mode } = useViewMode();
  const mayConnect = useHasRole("editor");
  const environments = useMemo(() => environmentsOf(data.deployments), [data.deployments]);
  const [environment, setEnvironment] = useUrlState<Environment>("environment", environments[0] ?? "Prod", environments);
  const [selected, setSelected] = useSelection();

  const graph = useMemo(() => physicalGraph(data, { mode, environment }), [data, mode, environment]);
  const layout = useMemo(() => physicalLayout(graph), [graph]);
  const names = useMemo(() => new Map(data.apps.map((a) => [a.id, a.name])), [data.apps]);

  if (!environments.length) {
    return (
      <EmptyState
        title="Nobody has said yet where your applications run"
        description="Connect Coolify, and HorizonEA finds servers, addresses and proxies by itself. Or open an application and link the IT asset it runs on: the server, cluster or cloud account."
        action={
          <span className="flex flex-wrap justify-center gap-2">
            {mayConnect && (
              <Button asChild size="sm">
                <Link href="/settings/connections">Connect Coolify</Link>
              </Button>
            )}
            <Button asChild size="sm" variant="outline">
              <Link href="/applications">Open applications</Link>
            </Button>
          </span>
        }
      />
    );
  }

  const runs = new Map(graph.places.flatMap((place) => place.runs.map((run) => [run.id, run])));
  const places = new Map(graph.places.map((place) => [place.id, place]));
  const own = selected?.type === "app" ? [...runs.values()].filter((run) => run.app.id === selected.id) : [];
  const edge = selected?.type === "way" ? graph.edges.find((e) => e.id === selected.id) : undefined;

  /** Whether a line has to do with the selected application. From the Internet it leads to the server, for each address on it. */
  const concerns = (e: PhysicalEdge) =>
    own.some((run) => run.id === e.source || run.id === e.target) || e.reasons.some((reason) => reason.kind === "address" && reason.applicationId === own[0].app.id);
  const touching = own.length ? graph.edges.filter(concerns) : [];
  const near = new Set([...own.map((run) => run.id), ...touching.flatMap((e) => [e.source, e.target])]);
  const bright = (e: PhysicalEdge) => (own.length ? touching.includes(e) : !edge || edge === e);
  const endName = (id: string) => (id === INTERNET ? "Internet" : (runs.get(id)?.app.name ?? titleOf(places.get(id)!)));

  const nodes: Node[] = [
    ...graph.places.map((place): Node => {
      const box = layout.places.get(place.id)!;
      return { id: place.id, type: "place", position: box, ...sized(box), data: { place } satisfies PlaceNodeData, selectable: false, focusable: false, zIndex: -1 };
    }),
    ...(layout.places.has(INTERNET) ? [{ id: INTERNET, type: "internet", position: layout.places.get(INTERNET)!, ...sized(layout.places.get(INTERNET)!), data: {}, selectable: false, focusable: false }] : []),
    ...[...runs.values()].map(
      (run): Node => ({
        id: run.id,
        type: "run",
        position: layout.runs.get(run.id)!,
        ...sized(layout.runs.get(run.id)!),
        selected: own.includes(run),
        ariaLabel: `${run.app.name} on ${titleOf(places.get(run.place)!)}`,
        data: { run, delta: mode === "delta" ? run.delta : null, dimmed: own.length > 0 && !near.has(run.id) } satisfies RunNodeData,
      }),
    ),
  ];
  const edges = graph.edges.map((e): Edge => {
    const label = edgeLabel(e);
    const color = mode === "delta" ? DELTA_COLOR[e.delta] : e.unencrypted ? UNENCRYPTED : e.source === INTERNET ? "var(--series-1)" : NEUTRAL;
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      type: "route",
      selected: e === edge,
      ariaLabel: `${endName(e.source)} to ${endName(e.target)}${label ? `: ${label}` : ""}${mode === "delta" ? `, ${DELTA_META[e.delta].label}` : ""}`,
      markerEnd: arrow(color),
      style: {
        stroke: color,
        strokeWidth: e === edge ? 3 : own.length && bright(e) ? 2.25 : 1.5,
        strokeDasharray: !e.certain ? "5 4" : e.reasons.every((r) => r.kind === "storage") ? "2 4" : mode === "delta" && e.delta === "removed" ? "9 4" : undefined,
        opacity: bright(e) ? 1 : 0.15,
      },
      data: { points: layout.paths.get(e.id)!, label: label ? { at: layout.labels.get(e.id)!, text: label, color } : null, dimmed: !bright(e) } satisfies RouteEdgeData,
    };
  });

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <NativeSelect value={environment} onChange={(e) => setEnvironment(e.target.value as Environment)} aria-label="Environment" className="w-auto">
          {environments.map((name) => (
            <option key={name} value={name}>
              Environment: {name}
            </option>
          ))}
        </NativeSelect>
        {graph.unplaced.length > 0 && (
          <p className="text-muted-foreground">
            Nobody has said where{" "}
            {graph.unplaced.slice(0, 3).map(({ id, name }, i) => (
              <span key={id}>
                {i > 0 && ", "}
                <Link href={`/applications/${id}`} className="text-foreground underline underline-offset-2 hover:text-primary">
                  {name}
                </Link>
              </span>
            ))}
            {graph.unplaced.length > 3 && ` and ${graph.unplaced.length - 3} more`} {graph.unplaced.length === 1 ? "runs" : "run"}. Link the IT asset on the page of the application, or connect Coolify.
          </p>
        )}
      </div>

      {graph.places.length === 0 ? (
        <EmptyState title={`Nothing runs in ${environment} in this architecture state`} description="Choose another environment, or another architecture state in the header." />
      ) : (
        <MapCanvas
          nodes={nodes}
          edges={edges}
          shape={`${mode}|${environment}`}
          padding={ROOM_FOR_LINES}
          onNode={(node) => setSelected({ type: "app", id: (node.data as RunNodeData).run.app.id })}
          onEdge={(id) => setSelected({ type: "way", id })}
          onClear={() => setSelected(null)}
          legend={
            <>
              <span className="font-semibold text-muted-foreground">
                {environment}: {pluralize(new Set([...runs.values()].filter((run) => run.deployment).map((run) => run.app.id)).size, "application")} in {pluralize(graph.places.filter((place) => place.kind === "asset").length, "place")}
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
                  <LegendRow color={NEUTRAL}>Call, message or file</LegendRow>
                  <LegendRow color="var(--series-1)">From the Internet</LegendRow>
                  <LegendRow color={UNENCRYPTED}>Not encrypted</LegendRow>
                </>
              )}
              <LegendRow color={NEUTRAL} dashed>
                Possible: runs in several places, or none is known here in this architecture state
              </LegendRow>
            </>
          }
        >
          {own.length > 0 && (
            <Details kicker={own[0].app.businessDomain} title={own[0].app.name} onClose={() => setSelected(null)}>
              <div className="flex flex-wrap gap-1">
                <LifecycleBadge value={own[0].app.lifecycleStatus} />
                <Badge>{own[0].app.hostingModel}</Badge>
              </div>
              {own.map((run) => (
                <Place key={run.id} run={run} title={titleOf(places.get(run.place)!)} subtitle={subtitleOf(places.get(run.place)!)} delta={mode === "delta" ? run.delta : null} names={names} />
              ))}
              {touching.some((e) => e.reasons.some((r) => r.kind === "interface")) && (
                <div>
                  <p className="mb-2 text-xs font-medium">Interfaces in {environment}</p>
                  <Reasons reasons={touching.flatMap((e) => e.reasons)} names={names} delta={mode === "delta"} />
                </div>
              )}
              <Button asChild size="sm" variant="outline" className="mt-auto">
                <Link href={`/applications/${own[0].app.id}`}>
                  Open application <ExternalLink />
                </Link>
              </Button>
            </Details>
          )}
          {edge && (
            <Details kicker={environment} title={`${endName(edge.source)} → ${endName(edge.target)}`} onClose={() => setSelected(null)}>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                {[edge.source, edge.target].map((id, i) => {
                  const place = places.get(runs.get(id)?.place ?? id);
                  return (
                    place && (
                      <Fact key={id} term={i ? "To" : "From"}>
                        {titleOf(place)}
                        <span className="block text-muted-foreground">{subtitleOf(place)}</span>
                      </Fact>
                    )
                  );
                })}
              </dl>
              <Addresses edge={edge} names={names} />
              {edge.reasons.some((r) => r.kind === "storage") && <p className="text-xs">{endName(edge.source)} keeps its data there.</p>}
              {edge.reasons.some((r) => r.kind === "entry") && (
                <p className="text-xs">
                  {endName(edge.source)} stands in front of {endName(edge.target)}. To see under which address, enter it on the page of {endName(edge.target)}.
                </p>
              )}
              <Reasons reasons={edge.reasons} names={names} delta={mode === "delta"} />
            </Details>
          )}
        </MapCanvas>
      )}
      <p className="text-xs text-muted-foreground">
        Each box is a server, cluster or cloud account with the applications that run there. The lines are your interfaces as they run in this environment; a globe marks what the Internet reaches. Click an application or a line for addresses, proxies and
        protocols.
      </p>
    </>
  );
}

const Fact = ({ term, children }: { term: string; children: React.ReactNode }) => (
  <>
    <dt className="text-muted-foreground">{term}</dt>
    <dd className="min-w-0 break-words">{children}</dd>
  </>
);

/** One place in which the selected application runs. Leaves out what nobody knows. */
function Place({ run: { deployment }, title, subtitle, delta, names }: { run: Run; title: string; subtitle: string; delta: DeltaStatus | null; names: Map<string, string> }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border p-3">
      <p className="text-sm font-medium">{title}</p>
      <p className="text-xs text-muted-foreground">{subtitle}</p>
      {deployment && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          {deployment.role && <Fact term="Used as">{deployment.role}</Fact>}
          {deployment.addresses.length > 0 && (
            <Fact term={deployment.addresses.length === 1 ? "Address" : "Addresses"}>
              {deployment.addresses.map((address) => (
                <span key={address} className="flex items-center gap-1">
                  {isPublic(address) && <Globe className="size-3 shrink-0" aria-label="Reachable from the Internet" />}
                  <span className="min-w-0 break-all">{shortAddress(address)}</span>
                </span>
              ))}
            </Fact>
          )}
          {deployment.entryApplicationId && <Fact term="In front of it">{names.get(deployment.entryApplicationId)}</Fact>}
        </dl>
      )}
      {deployment && <p className="text-xs text-muted-foreground">{placeSource(deployment)}</p>}
      {delta ? (
        <div>
          <DeltaBadge status={delta} />
        </div>
      ) : (
        deployment && deployment.state !== "Both" && (
          <div>
            <PlaceState state={deployment.state} />
          </div>
        )
      )}
    </div>
  );
}

/** What an application answers to from outside, or behind what stands in front of it. */
function Addresses({ edge, names }: { edge: PhysicalEdge; names: Map<string, string> }) {
  const addresses = edge.reasons.filter((r) => r.kind === "address");
  if (!addresses.length) return null;
  return (
    <ul className="flex flex-col gap-2 text-xs">
      {addresses.map((r) => (
        <li key={`${r.applicationId} ${r.address}`} className="flex flex-col gap-1">
          <span className="break-all text-sm font-medium">{shortAddress(r.address)}</span>
          <span className="text-muted-foreground">leads to {names.get(r.applicationId)}</span>
          {r.unencrypted && (
            <span>
              <Unencrypted />
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The interfaces behind one or several lines, each once. */
function Reasons({ reasons, names, delta }: { reasons: Reason[]; names: Map<string, string>; delta: boolean }) {
  const interfaces = [...new Map(reasons.flatMap((r) => (r.kind === "interface" ? [[r.interface.id, r] as const] : []))).values()];
  if (!interfaces.length) return null;
  return (
    <ul className="flex flex-col gap-3 text-xs">
      {interfaces.map(({ interface: i, protocol, addresses, unencrypted, certain, delta: status }) => (
        <li key={i.id} className="flex flex-col gap-1 border-t pt-2 first:border-0 first:pt-0">
          <Link href={`/interfaces/${i.id}`} className="w-fit text-sm font-medium hover:text-primary hover:underline">
            {i.name}
          </Link>
          <span className="text-muted-foreground">
            {names.get(i.sourceApplicationId)} → {names.get(i.targetApplicationId)}
          </span>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {protocol && <Fact term="Protocol">{protocol}</Fact>}
            {addresses.length > 0 && <Fact term="Reached at">{addressText(addresses)}</Fact>}
            {i.viaApplicationId && <Fact term="Passed on by">{names.get(i.viaApplicationId)}</Fact>}
          </dl>
          {!certain && <p className="text-muted-foreground">Possible: what it leads to runs in several places, or none is known in this environment and architecture state, so nothing says which one answers.</p>}
          {(unencrypted || delta) && (
            <span className="flex flex-wrap gap-1">
              {unencrypted && <Unencrypted />}
              {delta && <DeltaBadge status={status} />}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
