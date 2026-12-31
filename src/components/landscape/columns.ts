import { layered, placeLabels, ports, type Box, type End, type Link, type Point, type Size } from "./layout";

/**
 * A layout for landscapes in which everything calls everything: columns by the
 * number of steps from the first box, as broad as a screen. Following the longest
 * way, as `layered` does alone, would draw a map as wide as there are boxes.
 */
export interface Line {
  id: string;
  /** Where it starts and ends: a box, or something inside of one. */
  source: string;
  target: string;
  /** The boxes these belong to. */
  from: string;
  to: string;
  label: Size | null;
}

/** Between two columns: room for labels, and for the lines between boxes above each other. */
const COLUMN_GAP = 190;
/** Width to height of the map on a screen. */
const SCREEN = 1.9;
const BEND = 30;

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const middle = ({ y, height }: Box) => y + height / 2;

export function columnsOf(ids: string[], links: Pick<Link, "source" | "target">[]): Map<string, number> {
  const columns = new Map<string, number>();
  const targets = (id: string) => links.filter((link) => link.source === id).map((link) => link.target);
  const called = new Set(links.map((link) => link.target));
  for (;;) {
    const open = ids.filter((id) => !columns.has(id));
    if (!open.length) return columns;
    // What calls something that has its place already comes in front of it. Otherwise begin with something nobody calls.
    const caller = open.find((id) => targets(id).some((target) => columns.has(target)));
    const start = caller ?? open.find((id) => !called.has(id)) ?? open[0];
    columns.set(start, caller ? Math.min(...targets(caller).map((target) => columns.get(target) ?? Infinity)) - 1 : 0);
    const queue = [start];
    for (const id of queue) {
      for (const target of targets(id).filter((other) => !columns.has(other))) {
        columns.set(target, columns.get(id)! + 1);
        queue.push(target);
      }
    }
  }
}

/** Splits columns that are much higher than the others, where that makes the whole fit better on a screen. */
function wrapped(columns: Map<string, number>, boxes: Map<string, Size>, links: Pick<Link, "source" | "target">[], rowGap: number): Map<string, number> {
  const levels = [...new Set(columns.values())].sort((a, b) => a - b).map((column) => [...columns.keys()].filter((id) => columns.get(id) === column));
  const heights = levels.map((ids) => sum(ids.map((id) => boxes.get(id)!.height + rowGap)));
  const broad = Math.max(...[...boxes.values()].map((box) => box.width)) + COLUMN_GAP;
  const partsFor = (limit: number) => heights.map((height) => Math.ceil(height / limit));
  /** Height of a screen that shows everything. */
  const screen = (limit: number) => Math.max((sum(partsFor(limit)) * broad) / SCREEN, ...heights.map((height, i) => height / partsFor(limit)[i]));
  const limit = heights.flatMap((height) => [1, 2, 3, 4, 5, 6].map((parts) => height / parts)).reduce((best, next) => (screen(next) < screen(best) ? next : best), Math.max(...heights));

  const result = new Map<string, number>();
  let next = 0;
  levels.forEach((ids, level) => {
    // Whoever calls others in the same column goes in front of them.
    const inside = links.filter((link) => ids.includes(link.source) && ids.includes(link.target));
    const lead = new Map(ids.map((id) => [id, sum(inside.map((link) => Number(link.source === id) - Number(link.target === id)))]));
    const parts = partsFor(limit)[level];
    [...ids].sort((a, b) => lead.get(b)! - lead.get(a)!).forEach((id, i) => result.set(id, next + Math.floor((i * parts) / ids.length)));
    next += parts;
  });
  return result;
}

/**
 * Places the boxes, the first one on the left, and leads the lines through the
 * gaps between them. `docksOf` says where the ends of the lines are once the
 * boxes have their place.
 */
export function columned(boxes: ({ id: string } & Size)[], lines: Line[], docksOf: (boxes: Map<string, Box>) => Map<string, Box>, rowGap: number) {
  const links = new Map<string, Link>();
  for (const { from, to } of lines) if (from !== to) links.set(`${from}>${to}`, { id: `${from}>${to}`, source: from, target: to, weight: (links.get(`${from}>${to}`)?.weight ?? 0) + 1 });
  const linked = new Set([...links.values()].flatMap((link) => [link.source, link.target]));
  const placed = boxes.filter(({ id }) => linked.has(id));
  const columnOf = placed.length ? wrapped(columnsOf(placed.map(({ id }) => id), [...links.values()]), new Map(placed.map((box) => [box.id, box])), [...links.values()], rowGap) : new Map<string, number>();
  /** Columns from source to target: negative for a way back, 0 between two boxes above each other. */
  const steps = (from: string, to: string) => columnOf.get(to)! - columnOf.get(from)!;

  // dagre finds an order with few crossings. It would leave much space for the lines, so the boxes are moved together afterwards.
  const ordered = layered(
    placed,
    [...links.values()].flatMap((link) => {
      const distance = steps(link.source, link.target);
      return distance ? [{ ...link, ...(distance < 0 && { source: link.target, target: link.source }), minlen: Math.abs(distance) }] : [];
    }),
  ).boxes;
  const at = new Map<string, Box>();
  const columns: { left: number; right: number; gaps: number[] }[] = [];
  const heightOf = (inside: Size[]) => sum(inside.map((box) => box.height + rowGap)) - rowGap;
  const levels = [...new Set(columnOf.values())].sort((a, b) => a - b).map((column) => placed.filter(({ id }) => columnOf.get(id) === column).sort((a, b) => middle(ordered.get(a.id)!) - middle(ordered.get(b.id)!)));
  const tallest = Math.max(0, ...levels.map(heightOf));
  let left = 0;
  for (const inside of levels) {
    const width = Math.max(...inside.map((box) => box.width));
    let y = (tallest - heightOf(inside)) / 2;
    const gaps = [y - rowGap / 2];
    for (const box of inside) {
      at.set(box.id, { x: left + (width - box.width) / 2, y, width: box.width, height: box.height });
      y += box.height + rowGap;
      gaps.push(y - rowGap / 2);
    }
    columns.push({ left, right: left + width, gaps });
    left += width + COLUMN_GAP;
  }

  // Boxes that no line leads to follow below, in rows.
  const broad = Math.max(1400, left - COLUMN_GAP);
  let [x, y, rowHeight] = [0, tallest ? tallest + 80 : 0, 0];
  for (const box of boxes.filter(({ id }) => !linked.has(id))) {
    if (x > 0 && x + box.width > broad) [x, y, rowHeight] = [0, y + rowHeight + rowGap, 0];
    at.set(box.id, { x, y, width: box.width, height: box.height });
    [x, rowHeight] = [x + box.width + rowGap, Math.max(rowHeight, box.height)];
  }

  const docks = docksOf(at);
  const ends = lines.flatMap(({ id, source, target, from, to }): End[] => {
    const [a, b] = [docks.get(source)!, docks.get(target)!];
    // Within a box down on the right and up on the left, so that a call and its counterpart stay apart. Between boxes above each other on the right.
    const stacked = from === to ? a.x === b.x : !steps(from, to);
    const right = from === to ? (stacked ? b.y > a.y : b.x > a.x) : steps(from, to) >= 0;
    return [
      { line: id, box: a, side: right ? "right" : "left", towards: middle(b) },
      { line: id, box: b, side: right === stacked ? "right" : "left", towards: middle(a) },
    ];
  });
  const heights = ports(ends);

  // First the gap or detour each line takes, then its place among the others that take the same one.
  const lanes = new Map<string, string[]>();
  const taken = lines.map((line, i) => {
    const [first, last] = [columnOf.get(line.from)!, columnOf.get(line.to)!];
    const own: { key: string; column: number; y: number }[] = [];
    if (line.from !== line.to && first === last) own.push({ key: `${first}`, column: first, y: 0 });
    for (let column = first + Math.sign(last - first); line.from !== line.to && first !== last && column !== last; column += Math.sign(last - first)) {
      const straight = heights[2 * i] + ((heights[2 * i + 1] - heights[2 * i]) * (column - first)) / (last - first);
      const gap = columns[column].gaps.reduce((best, next) => (Math.abs(next - straight) < Math.abs(best - straight) ? next : best));
      own.push({ key: `${column} ${gap}`, column, y: gap });
    }
    for (const { key } of own) lanes.set(key, [...(lanes.get(key) ?? []), line.id]);
    return own;
  });
  const length = new Map(lines.map(({ id }, i) => [id, Math.abs(heights[2 * i] - heights[2 * i + 1])]));

  const paths = new Map(
    lines.map((line, i): [string, Point[]] => {
      const [[start, out], [end, back]] = [2 * i, 2 * i + 1].map((k) => {
        const { side, box } = ends[k];
        const edge = side === "right" ? box.x + box.width : box.x;
        return [{ x: edge, y: heights[k] }, { x: edge + (side === "right" ? BEND : -BEND), y: heights[k] }];
      });
      const forward = steps(line.from, line.to);
      if (line.from !== line.to && !forward) {
        // Between boxes above each other: the longer, the further out.
        const together = lanes.get(taken[i][0].key)!.sort((a, b) => length.get(a)! - length.get(b)!);
        const far = columns[taken[i][0].column].right + 40 + together.indexOf(line.id) * Math.min(12, 90 / together.length);
        return [line.id, [start, { x: far, y: start.y }, { x: far, y: end.y }, end]];
      }
      const between = taken[i].flatMap(({ key, column, y: gap }) => {
        const together = lanes.get(key)!;
        const lane = gap + (together.indexOf(line.id) - (together.length - 1) / 2) * Math.min(6, (rowGap - 8) / together.length);
        const sides = [{ x: columns[column].left - 10, y: lane }, { x: columns[column].right + 10, y: lane }];
        return forward > 0 ? sides : sides.reverse();
      });
      return [line.id, [start, out, ...between, back, end]];
    }),
  );
  const labels = placeLabels(lines.flatMap(({ id, label }) => (label ? [{ id, points: paths.get(id)!, ...label }] : [])), [...docks.values()]);
  return { boxes: at, docks, paths, labels };
}
