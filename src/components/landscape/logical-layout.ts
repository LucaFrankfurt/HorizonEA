import { APP_SIZE } from "./applications";
import { columned } from "./columns";
import { labelSize, layered, ports, type End, type Point } from "./layout";
import { labelOf, type LogicalGraph } from "./logical";

/** Up to here everything can be read on a screen without zooming in much, and the layout is there at once. */
const MAX_WIDTH = 3200;
const MAX_LINES = 60;

/** Left to right along the data, with room for every label. Where that would be too wide, in columns. */
export function logicalLayout({ apps, edges }: LogicalGraph) {
  const nodes = apps.map(({ id }) => ({ id, ...APP_SIZE }));
  const lines = edges.map((edge) => {
    const label = labelOf(edge);
    return { id: edge.id, source: edge.from, target: edge.to, from: edge.from, to: edge.to, label: label && labelSize(label.text, label.note) };
  });

  const inColumns = () => columned(nodes, lines, (at) => at, 60);
  if (lines.length > MAX_LINES) return inColumns();
  const { boxes, routes } = layered(nodes, lines.map(({ label, ...line }) => ({ ...line, ...(label && { label }) })), { nodesep: 24, ranksep: 70 });
  if (Math.max(...[...boxes.values()].map((box) => box.x + box.width)) > MAX_WIDTH) return inColumns();

  const between = lines.map(({ id, label }) => {
    const { points, label: centre } = routes.get(id)!;
    const half = (Math.sign(points[points.length - 1].x - points[0].x) * (label?.width ?? 0)) / 2;
    // Three points in a row make the line run through the middle of its label.
    return points.slice(1, -1).flatMap(({ x, y }) => (label && x === centre.x && y === centre.y ? [{ x: x - half, y }, { x, y }, { x: x + half, y }] : [{ x, y }]));
  });
  // Lines leave and arrive at the sides, so that they do not run behind the neighbours above and below.
  const ends = lines.flatMap(({ id, from, to }, i): End[] =>
    [
      { box: boxes.get(from)!, next: between[i][0] },
      { box: boxes.get(to)!, next: between[i][between[i].length - 1] },
    ].map(({ box, next }) => ({ line: id, box, side: next.x > box.x + box.width / 2 ? "right" : "left", towards: next.y })),
  );
  const heights = ports(ends);
  const paths = new Map(
    lines.map(({ id }, i): [string, Point[]] => {
      const [[start, away], [end, before]] = [2 * i, 2 * i + 1].map((k) => {
        const { box, side } = ends[k];
        const x = side === "right" ? box.x + box.width : box.x;
        return [{ x, y: heights[k] }, { x: x + (side === "right" ? 24 : -24), y: heights[k] }];
      });
      return [id, [start, away, ...between[i], before, end]];
    }),
  );
  return { boxes, paths, labels: new Map(lines.map(({ id }) => [id, routes.get(id)!.label])) };
}
