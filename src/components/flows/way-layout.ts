import { DELTA_SIGN } from "@/components/landscape/colors";
import { DELTA_META, type DeltaStatus } from "@/lib/delta";
import type { Way } from "@/lib/flows";

/**
 * Where everything stands in the picture of a way: applications in columns from
 * left to right, brokers in between. The names of interfaces are written on the
 * straight part of a line, right in front of the box it leads to. Every line
 * arrives at a height of its own, so nothing has to be measured in a browser.
 *
 * Heights are pixels. Widths are the least that is readable; the picture may be
 * stretched to the width of the page.
 */
export interface DiagramApplication {
  name: string;
  /** SaaS. */
  external: boolean;
  /** Only in the delta view. */
  delta?: DeltaStatus;
}

/** What goes between two applications directly, or through the same broker. */
export interface WayLine {
  /** In the direction of the data. */
  from: string;
  to: string;
  via: string | null;
  /** It also goes back. */
  back: boolean;
  interfaceIds: string[];
}

export interface WayBox {
  id: string;
  applicationId: string;
  /** It only passes the data on. An application can stand for this next to its own box. */
  broker: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WayArrow {
  id: string;
  path: string;
  heads: { x: number; y: number; towards: "left" | "right" }[];
  interfaceIds: string[];
  /** Null for the part in front of a broker, which several interfaces can share. */
  label: { line: WayLine; x: number; y: number; width: number; height: number } | null;
}

export interface WayLayout {
  /** The least. */
  width: number;
  maxWidth: number;
  height: number;
  /** Few columns, so it is drawn from less room on. */
  small: boolean;
  boxes: WayBox[];
  arrows: WayArrow[];
}

/** Five columns fit in the page on a laptop. */
const BOX = 124;
const BROKER = 104;
/** They grow up to this when that keeps the longest word in one piece. */
const WIDEST = 160;
/** Left and right together. More at the round ends of a broker. */
const PADDING = { box: 10, broker: 16 };
/** Where the lines turn to the height at which they arrive. */
const BEND = 20;
const LABEL = 89;
const HEAD = 9;
/** Names reach a little over the ends of the straight part, above the arrow head. */
const OVERLAP = { left: 4, right: 7, above: 6 };
/** Between two columns without any name between them. */
const NARROW = 48;
const ROW_GAP = 14;
const COMPONENT_GAP = 28;
const LABEL_LINE = 14;
/** Average widths of a letter. */
const NAME_LETTER = 6.75;
const LABEL_LETTER = 5.8;
/** How much wider than necessary it gets before its lines are only long. */
const STRETCH = 1.6;
/** The least room in which it is drawn, small or not. The class names of the diagram say the same. */
const ROOM = { small: 672, large: 768 };

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const mean = (values: number[]) => sum(values) / values.length;

/** How many rows a text needs. Words that are too long are broken, as the browser does. */
export function rowsOf(text: string, letters: number): number {
  let [rows, used] = [1, 0];
  for (const { length } of text.split(/\s+/)) {
    if (used && used + 1 + length <= letters) used += 1 + length;
    else {
      if (used) rows++;
      rows += Math.ceil(length / letters) - 1;
      used = length % letters || letters;
    }
  }
  return rows;
}

/** What a box says below the name. */
export const marksOf = ({ external, delta }: DiagramApplication, { leading, broker }: { leading: boolean; broker: boolean }): string[] => [
  ...(broker ? ["Passes it on"] : []),
  ...(leading ? ["Leading application"] : []),
  ...(external ? ["Outside (SaaS)"] : []),
  ...(delta && DELTA_SIGN[delta] ? [`${DELTA_SIGN[delta]}${DELTA_META[delta].label}`] : []),
];

export const linesOf = (way: Way): WayLine[] =>
  way.edges.flatMap(({ from, to, carriers }) =>
    [...new Set(carriers.map(({ via }) => via))].map((via) => {
      const own = carriers.filter((carrier) => carrier.via === via);
      const there = own.some((carrier) => carrier.there);
      return { ...(there ? { from, to } : { from: to, to: from }), via, back: there && own.some((carrier) => carrier.back), interfaceIds: own.map(({ interfaceId }) => interfaceId) };
    }),
  );

interface Leg {
  source: string;
  target: string;
  back: boolean;
  interfaceIds: string[];
  line: WayLine | null;
}

function legsOf(way: Way): { boxes: Pick<WayBox, "id" | "applicationId" | "broker">[]; legs: Leg[] } {
  const boxes = way.applicationIds.map((id) => ({ id, applicationId: id, broker: false }));
  const legs: Leg[] = [];
  // One box of a broker for each sender. A single one would claim that everybody who sends to it reaches everybody behind it.
  const brokers = new Map<string, Leg>();
  for (const line of linesOf(way)) {
    const { from, to, via, back, interfaceIds } = line;
    const broker = `${via} ${from} ${back}`;
    if (via && !brokers.has(broker)) {
      const leg = { source: from, target: broker, back, interfaceIds: [], line: null };
      boxes.push({ id: broker, applicationId: via, broker: true });
      brokers.set(broker, leg);
      legs.push(leg);
    }
    if (via) brokers.get(broker)!.interfaceIds.push(...interfaceIds);
    legs.push({ source: via ? broker : from, target: to, back, interfaceIds, line });
  }
  return { boxes, legs };
}

/** Which end of each leg stands on the left. That is the giving one, except where the data comes back to somebody who had it before. */
function leftToRight(ids: string[], legs: Leg[], leading: string | null): [left: string, right: string][] {
  const receivers = new Set(legs.filter((leg) => !leg.back).map((leg) => leg.target));
  const reached = new Map<string, number>();
  for (const start of [...(leading ? [leading] : []), ...ids.filter((id) => !receivers.has(id)), ...ids]) {
    if (reached.has(start)) continue;
    reached.set(start, reached.size);
    const queue = [start];
    for (const at of queue) {
      for (const { source, target, back } of legs) {
        const next = source === at ? target : back && target === at ? source : null;
        if (next === null || reached.has(next)) continue;
        reached.set(next, reached.size);
        queue.push(next);
      }
    }
  }
  const after = new Map<string, string[]>();
  const leadsTo = (from: string, to: string) => {
    const found = new Set([from]);
    for (const id of found) for (const next of after.get(id) ?? []) found.add(next);
    return found.has(to);
  };
  const sides = new Map<Leg, [string, string]>();
  const rank = (leg: Leg) => (leg.back ? ids.length : 0) + Math.min(...[leg.source, ...(leg.back ? [leg.target] : [])].map((id) => reached.get(id)!));
  for (const leg of [...legs].sort((a, b) => rank(a) - rank(b))) {
    const wanted: [string, string] = leg.back && reached.get(leg.target)! < reached.get(leg.source)! ? [leg.target, leg.source] : [leg.source, leg.target];
    const [left, right] = leadsTo(wanted[1], wanted[0]) ? [wanted[1], wanted[0]] : wanted;
    after.set(left, [...(after.get(left) ?? []), right]);
    sides.set(leg, [left, right]);
  }
  return legs.map((leg) => sides.get(leg)!);
}

/** A piece of a leg between two neighbouring columns. */
interface Piece {
  left: string;
  right: string;
  leg: number;
  /** The data arrives here, at the left end when it goes back. */
  headLeft: boolean;
  headRight: boolean;
  labelHeight: number;
}

/** The pieces that arrive at the left side of each box, and those that leave on its right. */
function neighbours(pieces: Piece[]) {
  const by = (end: "left" | "right") => {
    const found = new Map<string, Piece[]>();
    for (const piece of pieces) found.set(piece[end], [...(found.get(piece[end]) ?? []), piece]);
    return (id: string) => found.get(id) ?? [];
  };
  return { arriving: by("right"), leaving: by("left") };
}

/** Fewer crossings: every box moves towards the middle of its neighbours, first those on its left, then those on its right. */
function untangled(columns: string[][], { arriving, leaving }: ReturnType<typeof neighbours>): string[][] {
  const placesIn = (column: string[] = []) => new Map(column.map((id, i): [string, number] => [id, i]));
  const crossings = (of: string[][]) =>
    sum(
      of.map((column, i) => {
        const at = placesIn(of[i + 1]);
        const ends = column.map((id) => leaving(id).map(({ right }) => at.get(right)!));
        // Lines from different boxes cross when they end in the opposite order.
        return sum(ends.map((own, k) => sum(own.map((end) => sum(ends.slice(k + 1).map((others) => others.filter((other) => other < end).length))))));
      }),
    );
  let [best, least, current] = [columns, crossings(columns), columns];
  for (let round = 0; round < 8 && least; round++) {
    const next = [...current];
    const inTurn = next.map((_, i) => (round % 2 ? next.length - 1 - i : i));
    for (const column of inTurn) {
      const at = placesIn(next[column + (round % 2 ? 1 : -1)]);
      const wanted = new Map(
        next[column].map((id, i): [string, number] => {
          const near = round % 2 ? leaving(id).map(({ right }) => at.get(right)!) : arriving(id).map(({ left }) => at.get(left)!);
          return [id, near.length ? mean(near) : i];
        }),
      );
      next[column] = [...next[column]].sort((a, b) => wanted.get(a)! - wanted.get(b)!);
    }
    current = next;
    const found = crossings(current);
    if (found < least) [best, least] = [current, found];
  }
  return best;
}

/** The places nearest to the wanted ones that keep the order and the least distance to the one before. */
export function spread(wanted: number[], distances: number[]): number[] {
  const offsets = distances.map((_, i) => sum(distances.slice(0, i + 1)));
  const groups: { total: number; count: number }[] = [];
  wanted.forEach((place, i) => {
    let group = { total: place - offsets[i], count: 1 };
    for (let before = groups.at(-1); before && before.total / before.count > group.total / group.count; before = groups.at(-1)) {
      groups.pop();
      group = { total: before.total + group.total, count: before.count + group.count };
    }
    groups.push(group);
  });
  return groups.flatMap(({ total, count }) => Array<number>(count).fill(total / count)).map((place, i) => place + offsets[i]);
}

/** Heights at which lines meet a side of a box, from its middle. `rooms` is what each needs above it. */
function ports(rooms: number[]): number[] {
  const down = rooms.map((_, i) => sum(rooms.slice(1, i + 1)));
  return down.map((y) => y - (down.at(-1) ?? 0) / 2);
}

/** `labels` is what is written on the lines, by interface. */
export function wayLayout(way: Way, applications: Record<string, DiagramApplication>, labels: Record<string, string>): WayLayout {
  const { boxes, legs } = legsOf(way);
  const sides = leftToRight(boxes.map(({ id }) => id), legs, way.leadingApplicationId);
  const columnOf = new Map<string, number>();
  const column = (id: string): number => {
    if (!columnOf.has(id)) columnOf.set(id, Math.max(0, ...sides.filter(([, right]) => right === id).map(([left]) => column(left) + 1)));
    return columnOf.get(id)!;
  };
  for (const { id } of boxes) column(id);

  const count = Math.max(...columnOf.values()) + 1;
  const widthOf = ({ applicationId, broker }: Pick<WayBox, "applicationId" | "broker">) => {
    const word = Math.ceil(Math.max(...applications[applicationId].name.split(/[\s-]+/).map(({ length }) => length)) * NAME_LETTER) + PADDING[broker ? "broker" : "box"];
    return Math.max(broker ? BROKER : BOX, word <= WIDEST ? word : 0);
  };
  const widths = Array.from({ length: count }, (_, i) => Math.max(...boxes.filter((box) => columnOf.get(box.id) === i).map(widthOf)));
  const gaps = Array.from({ length: count - 1 }, (_, i) => (legs.some((leg, k) => leg.line && columnOf.get(sides[k][1]) === i + 1) ? BEND + LABEL + HEAD : NARROW));
  const width = sum(widths) + sum(gaps) + 2;
  const small = width < 640;
  /** How much wider it will be at least. */
  const scale = Math.max(1, Math.min(STRETCH, (small ? ROOM.small : ROOM.large) / width));
  const rowsOfName = ({ id, applicationId, broker }: Pick<WayBox, "id" | "applicationId" | "broker">) =>
    Math.min(3, rowsOf(applications[applicationId].name, Math.floor((widths[columnOf.get(id)!] * scale - PADDING[broker ? "broker" : "box"]) / NAME_LETTER)));
  const rowsOfLabel = (id: string) => Math.min(3, rowsOf(labels[id], Math.floor(((OVERLAP.left + LABEL + OVERLAP.right) * scale) / LABEL_LETTER)));

  // A line that passes a column takes a place there like a box, so that nothing lies on top of it.
  const pieces = legs.flatMap((leg, i): Piece[] => {
    const [left, right] = sides[i];
    const passed = Array.from({ length: columnOf.get(right)! - columnOf.get(left)! - 1 }, (_, k) => `${i} passes ${columnOf.get(left)! + 1 + k}`);
    passed.forEach((id, k) => columnOf.set(id, columnOf.get(left)! + 1 + k));
    const stops = [left, ...passed, right];
    const labelHeight = leg.line ? sum(leg.interfaceIds.map(rowsOfLabel)) * LABEL_LINE : 0;
    return stops.slice(1).map((stop, k) => ({
      left: stops[k],
      right: stop,
      leg: i,
      headLeft: k === 0 && (leg.back || leg.source === right),
      headRight: k === passed.length && (leg.back || leg.target === right),
      labelHeight: k === passed.length ? labelHeight : 0,
    }));
  });

  const nodes = [...columnOf.keys()];
  const parts = componentsOf(nodes, pieces).map((ids) => {
    const near = neighbours(pieces.filter((piece) => ids.has(piece.left)));
    const columns = Array.from({ length: Math.max(...[...ids].map((id) => columnOf.get(id)!)) + 1 }, (_, i) => nodes.filter((id) => ids.has(id) && columnOf.get(id) === i));
    return { columns: untangled(columns, near), ...near };
  });

  // Lines from the same box start together. One that also brings something back needs a start of its own, or its arrow head would count for all of them.
  const startAt = new Map<Piece, number>();
  const endAt = new Map<Piece, number>();
  const shapes = new Map<string, { height: number; above: number }>();
  const boxOf = new Map(boxes.map((box) => [box.id, box]));
  for (const { columns, arriving: arrivingAt, leaving: leavingFrom } of parts) {
    const place = new Map(columns.flatMap((ids) => ids.map((id, i): [string, number] => [id, i])));
    for (const id of columns.flat()) {
      const arriving = [...arrivingAt(id)].sort((a, b) => place.get(a.left)! - place.get(b.left)!);
      const inPorts = ports(arriving.map(({ labelHeight }) => Math.max(18, labelHeight + OVERLAP.above + 4)));
      arriving.forEach((piece, i) => endAt.set(piece, inPorts[i]));
      const leaving = [...leavingFrom(id)].sort((a, b) => place.get(a.right)! - place.get(b.right)!);
      const trunk = leaving.filter((piece) => !piece.headLeft);
      const starts = leaving.filter((piece) => piece.headLeft || piece === trunk[Math.floor(trunk.length / 2)]);
      const outPorts = ports(starts.map(() => 16));
      starts.forEach((piece, i) => (piece.headLeft ? [piece] : trunk).forEach((one) => startAt.set(one, outPorts[i])));

      const box = boxOf.get(id);
      const reach = Math.max(0, ...inPorts, ...outPorts);
      const marks = box ? marksOf(applications[box.applicationId], { broker: box.broker, leading: !box.broker && box.applicationId === way.leadingApplicationId }).length : 0;
      const height = box ? Math.max(16 + rowsOfName(box) * 17 + marks * 14, 2 * reach + 26) : 16;
      shapes.set(id, { height, above: Math.max(0, (arriving[0]?.labelHeight ?? 0) + OVERLAP.above - (height / 2 + (inPorts[0] ?? 0))) });
    }
  }

  const middles = new Map<string, number>();
  let height = 0;
  for (const { columns, arriving, leaving } of parts) {
    const distances = columns.map((ids) => ids.map((id, i) => (i ? (shapes.get(ids[i - 1])!.height + shapes.get(id)!.height) / 2 + Math.max(ROW_GAP, shapes.get(id)!.above + 6) : 0)));
    columns.forEach((ids, i) => spread(ids.map(() => 0), distances[i]).forEach((y, k) => middles.set(ids[k], y)));
    // Until the lines are as straight as they can be.
    for (let round = 0; round < 30; round++) {
      columns.forEach((ids, i) => {
        const wanted = ids.map((id) => {
          const near = [
            ...arriving(id).map((piece) => middles.get(piece.left)! + startAt.get(piece)! - endAt.get(piece)!),
            ...leaving(id).map((piece) => middles.get(piece.right)! + endAt.get(piece)! - startAt.get(piece)!),
          ];
          return near.length ? mean(near) : middles.get(id)!;
        });
        spread(wanted, distances[i]).forEach((y, k) => middles.set(ids[k], y));
      });
    }
    const all = columns.flat();
    const top = Math.min(...all.map((id) => middles.get(id)! - shapes.get(id)!.height / 2 - shapes.get(id)!.above));
    const start = height ? height + COMPONENT_GAP : 1;
    for (const id of all) middles.set(id, Math.round(middles.get(id)! - top + start));
    height = Math.ceil(Math.max(...all.map((id) => middles.get(id)! + shapes.get(id)!.height / 2))) + 1;
  }

  const leftOf = (id: string) => sum(widths.slice(0, columnOf.get(id)!)) + sum(gaps.slice(0, columnOf.get(id)!)) + 1;
  const rightOf = (id: string) => leftOf(id) + widths[columnOf.get(id)!];

  return {
    width,
    maxWidth: Math.round(width * STRETCH),
    height,
    small,
    boxes: boxes.map((box) => {
      const { height: tall } = shapes.get(box.id)!;
      return { ...box, x: leftOf(box.id), y: middles.get(box.id)! - tall / 2, width: widths[columnOf.get(box.id)!], height: tall };
    }),
    arrows: legs.map((leg, i) => {
      const own = pieces.filter((piece) => piece.leg === i);
      const [first, last] = [own[0], own.at(-1)!];
      const startOf = (piece: Piece) => middles.get(piece.left)! + startAt.get(piece)!;
      const endOf = (piece: Piece) => middles.get(piece.right)! + endAt.get(piece)!;
      const path = own.map((piece, k) => {
        const [x, y, to] = [rightOf(piece.left), startOf(piece), endOf(piece)];
        const turned = `C${x + BEND * 0.7},${y} ${x + BEND * 0.3},${to} ${x + BEND},${to}`;
        return `${k ? `L${x},${y}` : `M${x},${y}`}${y === to ? "" : turned}L${leftOf(piece.right)},${to}`;
      });
      return {
        id: `${leg.source}>${leg.target}`,
        path: path.join(""),
        heads: [...(first.headLeft ? [{ x: rightOf(first.left), y: startOf(first), towards: "left" as const }] : []), ...(last.headRight ? [{ x: leftOf(last.right), y: endOf(last), towards: "right" as const }] : [])],
        interfaceIds: leg.interfaceIds,
        label: leg.line && { line: leg.line, x: rightOf(last.left) + BEND - OVERLAP.left, y: endOf(last) - last.labelHeight - OVERLAP.above, width: OVERLAP.left + LABEL + OVERLAP.right, height: last.labelHeight },
      };
    }),
  };
}

/** What hangs together, in the order of the first box of each. */
function componentsOf(ids: string[], pieces: Piece[]): Set<string>[] {
  const components: Set<string>[] = [];
  for (const start of ids) {
    if (components.some((component) => component.has(start))) continue;
    const component = new Set([start]);
    for (const id of component) for (const { left, right } of pieces) if (left === id || right === id) component.add(left === id ? right : left);
    components.push(component);
  }
  return components;
}
