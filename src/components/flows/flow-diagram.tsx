import { ArrowLeftRight, ArrowRight } from "lucide-react";
import Link from "next/link";
import { CLASSIFICATION_TONE, DataObjectBadge, ObservedBadge } from "@/components/badges";
import { DELTA_COLOR, DELTA_SIGN } from "@/components/landscape/colors";
import { TONE_VAR } from "@/components/ui/badge";
import type { DataObject } from "@/lib/db/schema";
import { DELTA_META, type DeltaStatus } from "@/lib/delta";
import type { FlowStage, FlowStepView } from "@/lib/flows";
import type { InterfaceStatus } from "@/lib/observed";
import { cn } from "@/lib/utils";
import { arrowsOf, columnsOf, isReplacement, MAX_COLUMNS, rangeOf } from "./flow-layout";
import { ApplicationLink, IN_TEXT, Marks, OUTSIDE } from "./way-diagram";
import { marksOf, type DiagramApplication } from "./way-layout";

interface Names {
  /** Also those of the other architecture state: what passes an interface on can be from there. */
  applications: Record<string, DiagramApplication>;
  objects: Record<string, Pick<DataObject, "name" | "classification" | "personalData">>;
  /** Names. */
  interfaces: Record<string, string>;
  /** By interface: whether a real call was seen. */
  observed?: Record<string, InterfaceStatus>;
  /** By interface, only in the delta view: what changes is marked. */
  deltas?: Record<string, DeltaStatus>;
}

/** From how much room on the picture is drawn, by the number of applications. Class names have to be written out to be found. */
const ROOM = [
  { columns: 3, picture: "@xl:block", list: "@xl:hidden" },
  { columns: 5, picture: "@3xl:block", list: "@3xl:hidden" },
  { columns: 6, picture: "@4xl:block", list: "@4xl:hidden" },
  { columns: 7, picture: "@min-[58rem]:block", list: "@min-[58rem]:hidden" },
  { columns: MAX_COLUMNS, picture: "@min-[66rem]:block", list: "@min-[66rem]:hidden" },
];

/**
 * The steps of a flow, one below the other, between the applications next to
 * each other. With too many applications, or too little room, the same steps are
 * a list of cards.
 */
export function FlowDiagram({ stages, ...names }: Names & { stages: FlowStage[] }) {
  const columns = columnsOf(stages);
  if (!columns.length) return <p className="text-sm text-muted-foreground">There is no step to draw in this architecture state.</p>;
  const room = ROOM.find((step) => columns.length <= step.columns);
  return (
    <div className="@container">
      {room ? (
        <div className={cn("hidden", room.picture)}>
          <Picture stages={stages} columns={columns} {...names} />
        </div>
      ) : (
        <p className="mb-3 text-xs text-muted-foreground">This flow goes through {columns.length} applications. That is too many to draw next to each other, so its steps are listed.</p>
      )}
      <ol aria-label="Steps" className={cn("flex flex-col gap-2", room?.list)}>
        {stages.map((stage) => (
          <li key={stage[0].step.id} className={cn(stage.length > 1 && "rounded-xl border-l-4 bg-muted/50 p-2")}>
            {stage.length > 1 && <p className="mb-1.5 text-xs font-medium text-muted-foreground">{togetherOf(stage, names)}</p>}
            <ol className="flex flex-col gap-2">
              {stage.map((view) => (
                <StepCard key={view.step.id} view={view} {...names} />
              ))}
            </ol>
          </li>
        ))}
      </ol>
    </div>
  );
}

const StepNumber = ({ children }: { children: string }) => <span className="mr-1.5 inline-grid h-5 min-w-6 place-items-center rounded-full border border-foreground/60 px-1 text-[11px] font-semibold leading-none tabular">{children}</span>;

/** Stands in the middle and covers the dashed lines behind it. */
const ON_LINES = "justify-center gap-x-1 text-center *:rounded-md *:bg-card *:px-1";

/** What joins steps at the same place. */
const togetherOf = (stage: FlowStage, { applications, deltas }: Names) => (isReplacement(stage, (id) => deltas?.[id] ?? applications[id]?.delta) ? "One replaces the other" : "At the same time");

const isInside = ({ from, to }: FlowStepView) => from === to;

/** Which data it is, over which interface it goes, and whether that was seen. */
function StepFacts({ view: { step, via }, applications, objects, interfaces, observed, deltas, className }: Names & { view: FlowStepView; className?: string }) {
  const object = step.dataObjectId ? objects[step.dataObjectId] : undefined;
  const status = step.interfaceId ? observed?.[step.interfaceId] : undefined;
  const change = step.interfaceId ? deltas?.[step.interfaceId] : undefined;
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground empty:hidden", className)}>
      {object && (
        <span className="inline-flex max-w-full">
          <DataObjectBadge object={{ id: step.dataObjectId!, ...object }} />
        </span>
      )}
      {step.interfaceId && (
        <span className="[overflow-wrap:anywhere]">
          over{" "}
          <Link href={`/interfaces/${step.interfaceId}`} className={cn(IN_TEXT, "hover:text-primary")}>
            {interfaces[step.interfaceId]}
          </Link>
          {via && (
            <>
              , passed on by <ApplicationLink id={via} name={applications[via].name} className={IN_TEXT} />
            </>
          )}
        </span>
      )}
      {change && DELTA_SIGN[change] && (
        <span className="whitespace-nowrap text-foreground">
          {DELTA_SIGN[change]}
          {DELTA_META[change].label}
        </span>
      )}
      {status && status !== "not checked" && (
        <span className="inline-flex">
          <ObservedBadge status={status} calls={null} />
        </span>
      )}
    </div>
  );
}

function StepCard({ view, ...names }: Names & { view: FlowStepView }) {
  const { step, number, from, to, bothWays } = view;
  const { applications } = names;
  const Arrow = bothWays ? ArrowLeftRight : ArrowRight;
  const place = (id: string) => (
    <>
      <ApplicationLink id={id} name={applications[id].name} />
      <Marks marks={marksOf(applications[id], { broker: false, leading: false })} />
    </>
  );
  return (
    <li className="flex break-inside-avoid gap-1 rounded-lg border bg-card p-3 text-sm">
      <span className="shrink-0">
        <StepNumber>{number}</StepNumber>
      </span>
      <div className="grid min-w-0 flex-1 gap-x-4 gap-y-1.5 [overflow-wrap:anywhere] @3xl:items-start @3xl:grid-cols-[4fr_5fr_6fr]">
        <p className="font-medium">{step.name}</p>
        <p>
          {isInside(view) && <span className="text-muted-foreground">In </span>}
          {place(from)}
          {!isInside(view) && (
            <>
              <Arrow aria-label={bothWays ? "and back" : "to"} className="mx-1.5 inline size-3.5 text-muted-foreground" />
              {place(to)}
            </>
          )}
        </p>
        <StepFacts view={view} {...names} />
      </div>
    </li>
  );
}

function Picture({ stages, columns, ...names }: Names & { stages: FlowStage[]; columns: string[] }) {
  const { applications } = names;
  const share = (part: number) => `${(100 * part) / columns.length}%`;
  const lifelines = (
    <div aria-hidden className="absolute inset-0">
      {columns.map((id, i) => (
        <div key={id} className="absolute inset-y-0" style={{ left: share(i), width: share(1), ...(applications[id].external && { background: `color-mix(in oklab, ${OUTSIDE} 6%, transparent)` }) }}>
          <div className="mx-auto h-full w-0 border-l border-dashed border-[var(--axis)]" />
        </div>
      ))}
    </div>
  );
  const passesOnly = (id: string) => !stages.flat().some(({ from, to }) => from === id || to === id);
  return (
    // On paper a table: only the head of a table is repeated on every page, and only when it is not split itself.
    <div className="print:table print:w-full print:table-fixed" style={{ maxWidth: `${columns.length * 18}rem` }}>
      <div className="contents print:table-header-group print:break-inside-avoid">
        {/* Below the bar of the app, which is 3.5rem high. */}
        <ul aria-label="Applications, in the order in which the flow reaches them" className="sticky top-14 z-10 flex items-stretch bg-card pb-px pt-1 print:static">
          {columns.map((id) => {
            const application = applications[id];
            return (
              <li key={id} className="flex min-w-0 flex-1 px-1">
                <div className={cn("flex w-full min-w-0 flex-col justify-center rounded-lg border bg-card px-1 py-1.5 text-center shadow-xs", passesOnly(id) && "border-dashed")} style={application.external ? { borderColor: OUTSIDE } : undefined}>
                  <ApplicationLink id={id} name={application.name} className={cn("font-semibold leading-tight tracking-tight [overflow-wrap:anywhere]", columns.length > 6 ? "text-xs" : "text-[13px]")} />
                  {marksOf(application, { broker: passesOnly(id), leading: false }).map((mark) => (
                    <span key={mark} className="text-[10.5px] leading-tight text-muted-foreground">
                      {mark}
                    </span>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="contents print:table-row-group">
        <div className="relative pb-4 pt-3">
          {lifelines}
          <ol aria-label="Steps" className="relative flex flex-col gap-5">
            {stages.map((stage) => (
              <li key={stage[0].step.id} className={cn(stage.length > 1 && "relative -mx-2 rounded-xl border-2 border-dotted border-[var(--axis)] px-[6px] pb-3 pt-7")}>
                {stage.length > 1 && <p className="absolute left-3 top-1.5 bg-card px-1 text-xs font-medium text-muted-foreground">{togetherOf(stage, names)}</p>}
                <ol className="flex flex-col gap-4">
                  {stage.map((view) => (
                    <Row key={view.step.id} view={view} columns={columns} share={share} {...names} />
                  ))}
                </ol>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

function Row({ view, columns, share, ...names }: Names & { view: FlowStepView; columns: string[]; share: (part: number) => string }) {
  const { step, number, from, to, bothWays, via } = view;
  const { applications, objects, deltas } = names;
  const [first, last] = rangeOf(view, columns);
  const place = { marginLeft: share(first), width: share(last - first + 1) };
  const change = step.interfaceId ? deltas?.[step.interfaceId] : undefined;
  const object = step.dataObjectId ? objects[step.dataObjectId] : undefined;
  const color = change ? DELTA_COLOR[change] : object ? TONE_VAR[CLASSIFICATION_TONE[object.classification]] : "var(--status-neutral)";
  const title = (
    <>
      <StepNumber>{number}</StepNumber>
      {step.name}
    </>
  );
  if (isInside(view)) {
    return (
      <li className="break-inside-avoid px-1" style={place}>
        <div className="flex flex-col items-center gap-1 rounded-lg border bg-card px-1 py-1.5 text-center shadow-xs">
          <p className="text-sm font-medium leading-snug [overflow-wrap:anywhere]">{title}</p>
          <span className="sr-only">in {applications[from].name}</span>
          <StepFacts view={view} {...names} className={ON_LINES} />
        </div>
      </li>
    );
  }
  return (
    <li className="break-inside-avoid">
      <div className="flex justify-center px-2" style={place}>
        <p className="bg-card px-1.5 text-center text-sm font-medium leading-snug [overflow-wrap:anywhere]">{title}</p>
      </div>
      <span className="sr-only">
        {applications[from].name} {bothWays ? "and" : "to"} {applications[to].name}
        {bothWays && ", both ways"}
      </span>
      <div aria-hidden className="relative my-1" style={{ color }}>
        {arrowsOf(view, columns).map(({ start, end, back, through }, i) => (
          <div key={i} className={cn("relative h-3", i > 0 && "mt-2")}>
            <span className="absolute top-1/2 -mt-px border-t-2" style={{ left: share(Math.min(start, end) + 0.5), width: share(Math.abs(end - start)), borderColor: "currentColor", borderStyle: change === "removed" ? "dashed" : "solid" }} />
            <Head at={share(end + 0.5)} towards={end > start ? "right" : "left"} />
            {back && <Head at={share(start + 0.5)} towards={end > start ? "left" : "right"} />}
            {through !== null && <span className="absolute top-0 size-3 -translate-x-1/2 rounded-full border-2 bg-card" style={{ left: share(through + 0.5), borderColor: "currentColor" }} />}
            {i > 0 && <span className="absolute -top-3.5 h-5 border-l-2" style={{ left: share(columns.indexOf(via!) + 0.5), marginLeft: -1, borderColor: "currentColor" }} />}
          </div>
        ))}
      </div>
      <div className="flex justify-center px-2" style={place}>
        <StepFacts view={view} {...names} className={ON_LINES} />
      </div>
    </li>
  );
}

const Head = ({ at, towards }: { at: string; towards: "left" | "right" }) => (
  <svg viewBox="0 0 10 12" className={cn("absolute top-0 h-3 w-2.5 fill-current", towards === "right" ? "-translate-x-full" : "rotate-180")} style={{ left: at }}>
    <path d="M0,0L10,6L0,12z" />
  </svg>
);
