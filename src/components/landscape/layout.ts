import dagre from "@dagrejs/dagre";

/** Geometry of the map, without anything that needs a browser. */
export interface Point {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
/** With its top left corner. */
export type Box = Point & Size;
export interface Link {
  id: string;
  source: string;
  target: string;
  /** Room to keep free for its label. */
  label?: Size;
  weight?: number;
  /** Number of ranks from source to target, at least. */
  minlen?: number;
}

/** Left to right along the links. `routes` lead around what is in between, from border to border. */
export function layered(nodes: ({ id: string } & Size)[], links: Link[], { nodesep = 18, ranksep = 80 } = {}) {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: "LR", nodesep, ranksep, marginx: 20, marginy: 20 });
  for (const { id, width, height } of nodes) g.setNode(id, { width, height });
  for (const { id, source, target, label, weight = 1, minlen = 1 } of links) g.setEdge(source, target, { ...(label && { ...label, labelpos: "c" }), weight, minlen }, id);
  dagre.layout(g);
  const boxes = new Map<string, Box>();
  for (const { id, width, height } of nodes) {
    const { x, y } = g.node(id);
    boxes.set(id, { x: x - width / 2, y: y - height / 2, width, height });
  }
  const routes = new Map<string, { points: Point[]; label: Point }>();
  for (const { id, source, target } of links) {
    const { points, x, y } = g.edge(source, target, id) as { points: Point[]; x?: number; y?: number };
    routes.set(id, { points, label: x === undefined || y === undefined ? points[points.length >> 1] : { x, y } });
  }
  return { boxes, routes };
}

type Bezier = [Point, Point, Point, Point];
const mix = (...parts: [number, Point][]): Point => ({ x: parts.reduce((sum, [f, p]) => sum + f * p.x, 0), y: parts.reduce((sum, [f, p]) => sum + f * p.y, 0) });

/** A cubic B-spline: starts at the first point, ends at the last one, and is drawn towards those in between. */
export function curve(points: Point[]): Bezier[] {
  const [first, last] = [points[0], points[points.length - 1]];
  const p = [first, first, ...points, last, last];
  return p.slice(3).map((d, i) => {
    const [a, b, c] = [p[i], p[i + 1], p[i + 2]];
    return [mix([1 / 6, a], [4 / 6, b], [1 / 6, c]), mix([2 / 3, b], [1 / 3, c]), mix([1 / 3, b], [2 / 3, c]), mix([1 / 6, b], [4 / 6, c], [1 / 6, d])];
  });
}

const at = ([a, b, c, d]: Bezier, t: number) => mix([(1 - t) ** 3, a], [3 * t * (1 - t) ** 2, b], [3 * t * t * (1 - t), c], [t ** 3, d]);
const round = ({ x, y }: Point) => `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`;

export const svgPath = (points: Point[]) => {
  const pieces = curve(points);
  return `M${round(pieces[0][0])}${pieces.map(([, b, c, d]) => `C${round(b)} ${round(c)} ${round(d)}`).join("")}`;
};

/** One end of a line: at which side of which box, and at what height the line comes from. */
export interface End {
  line: string;
  box: Box;
  side: "left" | "right";
  towards: number;
}

/** Spreads the lines that meet at a side of a box over its height, in the order in which they come. Returns their heights in the order given. */
export function ports(ends: End[]): number[] {
  const sides = new Map<string, End[]>();
  for (const end of ends) {
    const key = `${end.box.x} ${end.box.y} ${end.side}`;
    sides.set(key, [...(sides.get(key) ?? []), end]);
  }
  for (const side of sides.values()) side.sort((a, b) => a.towards - b.towards || a.line.localeCompare(b.line));
  return ends.map((end) => {
    const side = sides.get(`${end.box.x} ${end.box.y} ${end.side}`)!;
    const step = Math.min(10, end.box.height / (side.length + 1));
    return end.box.y + end.box.height / 2 + (side.indexOf(end) - (side.length - 1) / 2) * step;
  });
}

/** How much of a box others cover. */
const covered = (box: Box, others: Box[]) =>
  others.reduce((sum, o) => sum + Math.max(0, Math.min(box.x + box.width, o.x + o.width) - Math.max(box.x, o.x)) * Math.max(0, Math.min(box.y + box.height, o.y + o.height) - Math.max(box.y, o.y)), 0);

/** Puts each label on its line where it covers no box and no other label, or as little as possible, and otherwise near the middle. Returns their centres. */
export function placeLabels(labels: ({ id: string; points: Point[] } & Size)[], taken: Box[]): Map<string, Point> {
  const boxes = [...taken];
  return new Map(
    labels.map(({ id, points, width, height }) => {
      const line = curve(points).flatMap((piece) => Array.from({ length: 12 }, (_, i) => at(piece, i / 12)));
      const middle = (line.length - 1) / 2;
      let best = { box: boxes[0], cost: Infinity };
      for (const [, { x, y }] of [...line.entries()].sort(([a], [b]) => Math.abs(a - middle) - Math.abs(b - middle))) {
        const box = { x: x - width / 2, y: y - height / 2, width, height };
        const cost = covered(box, boxes);
        if (cost < best.cost) best = { box, cost };
        if (!cost) break;
      }
      boxes.push(best.box);
      return [id, { x: best.box.x + width / 2, y: best.box.y + height / 2 }];
    }),
  );
}

/** The part of a text that fits on the map; the rest is in the details. */
export const shorten = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text);

/** Room for a label of one or two lines in small print. Measuring it exactly would need a browser. */
export const labelSize = (text: string, note?: string): Size => ({ width: Math.ceil(Math.max(text.length * 6.2, (note?.length ?? 0) * 5.7)) + 20, height: note ? 34 : 20 });
