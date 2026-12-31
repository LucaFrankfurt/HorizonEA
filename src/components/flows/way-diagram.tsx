import { ArrowLeftRight, ArrowRight } from "lucide-react";
import Link from "next/link";
import { Fragment } from "react";
import { CLASSIFICATION_TONE } from "@/components/badges";
import { DELTA_COLOR, DELTA_SIGN } from "@/components/landscape/colors";
import { TONE_VAR } from "@/components/ui/badge";
import type { DataObject } from "@/lib/db/schema";
import { commonDelta, DELTA_META, type DeltaStatus } from "@/lib/delta";
import type { Way } from "@/lib/flows";
import { cn } from "@/lib/utils";
import { linesOf, marksOf, wayLayout, type DiagramApplication, type WayLine } from "./way-layout";

export type { DiagramApplication } from "./way-layout";

/** SaaS, as on the landscape map. */
export const OUTSIDE = "var(--series-7)";

/** Fades at the side on which there is more to see: the covers in front move along with the content. */
const SCROLL_HINT = {
  background: [
    "linear-gradient(to right, var(--card) 40%, transparent) 0 0 / 40px 100% no-repeat local",
    "linear-gradient(to left, var(--card) 40%, transparent) 100% 0 / 40px 100% no-repeat local",
    "linear-gradient(to right, color-mix(in oklab, var(--foreground) 14%, transparent), transparent) 0 0 / 18px 100% no-repeat scroll",
    "linear-gradient(to left, color-mix(in oklab, var(--foreground) 14%, transparent), transparent) 100% 0 / 18px 100% no-repeat scroll",
  ].join(", "),
};

const percent = (part: number, whole: number) => `${(100 * part) / whole}%`;

/** For links in the middle of a sentence. */
export const IN_TEXT = "text-foreground underline underline-offset-4";

export const ApplicationLink = ({ id, name, className }: { id: string; name: string; className?: string }) => (
  <Link href={`/applications/${id}`} title={name} className={cn("hover:text-primary hover:underline", className)}>
    {name}
  </Link>
);

/** With the sign of the change in front, and in words for those who cannot see it. */
const InterfaceLink = ({ id, label, delta, className }: { id: string; label: string; delta?: DeltaStatus; className?: string }) => (
  <Link href={`/interfaces/${id}`} title={label} className={cn("hover:text-primary hover:underline", className)}>
    {label}
    {delta && DELTA_SIGN[delta] && <span className="sr-only"> ({DELTA_META[delta].label.toLowerCase()})</span>}
  </Link>
);

/**
 * The way of a data object from left to right. Where that is too wide, e.g. on a
 * phone or on paper, the same as a list of who gives it to whom.
 */
export function WayDiagram({
  way,
  object,
  applications,
  interfaces,
  deltas,
}: {
  way: Way;
  object: Pick<DataObject, "id" | "name" | "classification" | "personalData">;
  /** Also those of the other architecture state: what passes an interface on can be from there. */
  applications: Record<string, DiagramApplication>;
  /** Names. */
  interfaces: Record<string, string>;
  /** By interface, only in the delta view: the lines then show what changes. */
  deltas?: Record<string, DeltaStatus>;
}) {
  const leading = way.leadingApplicationId;
  if (!way.applicationIds.length) return <p className="text-sm text-muted-foreground">Nobody has it in this architecture state.</p>;

  const labels = Object.fromEntries(way.edges.flatMap((edge) => edge.interfaceIds).map((id) => [id, `${deltas ? DELTA_SIGN[deltas[id]] : ""}${interfaces[id]}`]));
  const { width, maxWidth, height, small, boxes, arrows } = wayLayout(way, applications, labels);
  /** As one reads the picture: also the order for the keyboard and for screen readers. */
  const inOrder = [...boxes].sort((a, b) => a.x - b.x || a.y - b.y);
  const names = arrows.flatMap(({ id, label }) => (label ? [{ id, ...label }] : [])).sort((a, b) => a.x - b.x || a.y - b.y);
  const lines = linesOf(way);
  const changeOf = (interfaceIds: string[]) => (deltas ? commonDelta(interfaceIds.map((id) => deltas[id])) : null);
  const colorOf = (interfaceIds: string[]) => (deltas ? DELTA_COLOR[changeOf(interfaceIds)!] : TONE_VAR[CLASSIFICATION_TONE[object.classification]]);
  const nameOf = (id: string) => applications[id].name;
  const betweenOf = ({ from, to, via, back }: WayLine) => `${nameOf(from)} ${back ? "and" : "to"} ${nameOf(to)}${back ? ", both ways" : ""}${via ? `, passed on by ${nameOf(via)}` : ""}`;
  /** The leading application on its own, next to a way that does not touch it. */
  const isAside = !!leading && !lines.some(({ from, to }) => from === leading || to === leading);
  const givers = [...new Set(inOrder.map((box) => box.applicationId))].filter((id) => lines.some((line) => line.from === id));

  return (
    <div className="@container">
      <div className={cn("hidden overflow-x-auto pb-1", small || !lines.length ? "@2xl:block" : "@3xl:block", !lines.length && "block", width > 960 && "print:hidden")} style={SCROLL_HINT}>
        <div className="relative" style={{ height, minWidth: width, maxWidth }}>
          <svg aria-hidden viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="absolute inset-0 size-full" fill="none">
            {arrows.map(({ id, path, interfaceIds }) => (
              <path key={id} d={path} vectorEffect="non-scaling-stroke" strokeWidth={1.75} strokeDasharray={changeOf(interfaceIds) === "removed" ? "5 4" : undefined} style={{ stroke: colorOf(interfaceIds) }} />
            ))}
          </svg>
          {arrows.flatMap(({ id, heads, interfaceIds }) =>
            heads.map(({ x, y, towards }) => (
              <svg key={`${id} ${towards}`} aria-hidden viewBox="0 0 9 10" className={cn("absolute h-2.5 w-[9px] -translate-y-1/2", towards === "right" ? "-translate-x-full" : "rotate-180")} style={{ left: percent(x, width), top: y, fill: colorOf(interfaceIds) }}>
                <path d="M0,0L9,5L0,10z" />
              </svg>
            )),
          )}
          <ul aria-label={`Applications that have ${object.name} or pass it on`}>
            {inOrder.map((box) => {
              const application = applications[box.applicationId];
              return (
                <li
                  key={box.id}
                  className={cn("absolute flex flex-col justify-center border bg-card text-center shadow-xs", box.broker ? "rounded-full border-dashed border-[var(--axis)] px-[7px]" : "rounded-lg px-1")}
                  style={{ left: percent(box.x, width), top: box.y, width: percent(box.width, width), height: box.height, ...(application.external && { borderColor: OUTSIDE }) }}
                >
                  <ApplicationLink id={box.applicationId} name={application.name} className="line-clamp-3 text-[13px] font-semibold leading-[17px] tracking-tight [overflow-wrap:anywhere]" />
                  {marksOf(application, { broker: box.broker, leading: !box.broker && box.applicationId === leading }).map((mark) => (
                    <span key={mark} className="truncate text-[10.5px] leading-[14px] text-muted-foreground">
                      {mark}
                    </span>
                  ))}
                </li>
              );
            })}
          </ul>
          {lines.length > 0 && (
            <ul aria-label="Connections">
              {names.map(({ id, line, x, y, width: wide, height: tall }) => (
                <li key={id} className="absolute flex flex-col justify-end text-center text-[11px] leading-[14px] text-muted-foreground" style={{ left: percent(x, width), top: y, width: percent(wide, width), height: tall }}>
                  <span className="sr-only">{betweenOf(line)}, over </span>
                  {line.interfaceIds.map((interfaceId) => (
                    <InterfaceLink key={interfaceId} id={interfaceId} label={labels[interfaceId]} delta={deltas?.[interfaceId]} className="line-clamp-3 shrink-0 [overflow-wrap:anywhere]" />
                  ))}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {lines.length > 0 && (
        <ul className={cn("flex flex-col gap-3", small ? "@2xl:hidden" : "@3xl:hidden", width > 960 && "print:flex")}>
          {givers.map((id) => (
            <li key={id} className="break-inside-avoid text-sm [overflow-wrap:anywhere]">
              <p className="font-semibold">
                <ApplicationLink id={id} name={nameOf(id)} />
                <Marks marks={marksOf(applications[id], { broker: false, leading: id === leading })} />
              </p>
              <ul className="ml-1.5 mt-1 flex flex-col gap-2 border-l-2 pl-3">
                {lines
                  .filter((line) => line.from === id)
                  .map((line) => {
                    const Arrow = line.back ? ArrowLeftRight : ArrowRight;
                    return (
                      <li key={`${line.to} ${line.via}`} className="flex gap-1.5">
                        <Arrow aria-label={line.back ? "gives it to and gets it from" : "gives it to"} className="mt-[3px] size-3.5 shrink-0 text-muted-foreground" />
                        <div className="min-w-0">
                          <ApplicationLink id={line.to} name={nameOf(line.to)} />
                          <Marks marks={marksOf(applications[line.to], { broker: false, leading: line.to === leading })} />
                          <p className="text-xs text-muted-foreground">
                            over{" "}
                            {line.interfaceIds.map((interfaceId, i) => (
                              <span key={interfaceId}>
                                {i > 0 && ", "}
                                <InterfaceLink id={interfaceId} label={labels[interfaceId]} delta={deltas?.[interfaceId]} className={IN_TEXT} />
                              </span>
                            ))}
                            {line.via && (
                              <>
                                , passed on by <ApplicationLink id={line.via} name={nameOf(line.via)} className={IN_TEXT} />
                              </>
                            )}
                          </p>
                        </div>
                      </li>
                    );
                  })}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {isAside && (
        <p className="mt-3 text-sm text-muted-foreground">
          {lines.length
            ? `${nameOf(leading)} is the leading application, but no interface carries ${object.name} to or from it.`
            : `Only ${nameOf(leading)} has it: no interface carries it in this architecture state.`}
        </p>
      )}
    </div>
  );
}

/** Behind a name, each in one piece. */
export const Marks = ({ marks }: { marks: string[] }) => (
  <span className="text-xs font-normal text-muted-foreground">
    {marks.map((mark) => (
      <Fragment key={mark}>
        {" "}
        <span className="whitespace-nowrap">· {mark}</span>
      </Fragment>
    ))}
  </span>
);
