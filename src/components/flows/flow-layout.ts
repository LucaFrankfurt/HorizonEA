import type { DeltaStatus } from "@/lib/delta";
import { factsOf, type FlowStage, type FlowStepView } from "@/lib/flows";

/** Where the steps of a flow stand between the applications next to each other. Columns are counted from 0. */

/** More do not fit next to each other with names that can be read. */
export const MAX_COLUMNS = 8;

/** The applications in the order in which the flow reaches them. */
export const columnsOf = (stages: FlowStage[]): string[] => factsOf(stages, { applications: [], dataObjects: [] }).applicationIds;

export interface FlowArrow {
  /** Column in which it starts and ends, in the direction of the data. */
  start: number;
  end: number;
  /** An arrow head at the start as well. */
  back: boolean;
  /** Column of a broker the line goes through. */
  through: number | null;
}

/** One arrow, or two when the broker is not between the two applications. */
export function arrowsOf({ from, to, bothWays, via }: FlowStepView, columns: string[]): FlowArrow[] {
  const [start, end] = [columns.indexOf(from), columns.indexOf(to)];
  if (start === end) return [];
  const broker = via === null ? null : columns.indexOf(via);
  if (broker === null || (broker > Math.min(start, end) && broker < Math.max(start, end))) return [{ start, end, back: bothWays, through: broker }];
  return [
    { start, end: broker, back: bothWays, through: null },
    { start: broker, end, back: bothWays, through: null },
  ];
}

/** The columns a step takes, from the first to the last one. */
export function rangeOf(view: FlowStepView, columns: string[]): [first: number, last: number] {
  const used = [view.from, view.to, ...(view.via === null ? [] : [view.via])].map((id) => columns.indexOf(id));
  return [Math.min(...used), Math.max(...used)];
}

/**
 * Whether one step takes the place of the other: they stand at the same place,
 * but one exists only today and the other one only in the target state. `changeOf`
 * is what the delta view says about an interface or an application.
 */
export function isReplacement(stage: FlowStage, changeOf: (id: string) => DeltaStatus | undefined): boolean {
  const onlyIn = (status: DeltaStatus, never: DeltaStatus) =>
    stage.some(({ step, from, to }) => {
      const changes = [step.interfaceId ?? "", from, to].map(changeOf);
      return changes.includes(status) && !changes.includes(never);
    });
  return stage.length === 2 && onlyIn("new", "removed") && onlyIn("removed", "new");
}
