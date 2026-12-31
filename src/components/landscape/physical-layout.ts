import { columned } from "./columns";
import { labelSize, type Box, type Size } from "./layout";
import { edgeLabel, INTERNET, type PhysicalEdge, type PhysicalGraph, type Place } from "./physical";

const RUN_SIZE: Size = { width: 190, height: 46 };
const INTERNET_SIZE: Size = { width: 110, height: 46 };
const HEADER = 50;
const PADDING = 24;

const columnsFor = (runs: number) => (runs <= 5 ? 1 : runs <= 12 ? 2 : 3);

/** The size of a place and where the applications are inside, column by column. */
function roomOf({ id, runs }: Place, edges: PhysicalEdge[]) {
  const columns = columnsFor(runs.length);
  const rows = Math.ceil(runs.length / columns);
  // The label of a line between two of them has to fit in between.
  const own = new Set(runs.map((run) => run.id));
  const gap = edges.some((edge) => own.has(edge.source) && own.has(edge.target) && edgeLabel(edge)) ? 26 : 12;
  const inside = runs.map((run, i) => ({
    id: run.id,
    ...RUN_SIZE,
    x: PADDING + Math.floor(i / rows) * (RUN_SIZE.width + 2 * PADDING),
    y: HEADER + (i % rows) * (RUN_SIZE.height + gap),
  }));
  return { id, inside, width: columns * (RUN_SIZE.width + 2 * PADDING), height: HEADER + rows * (RUN_SIZE.height + gap) - gap + 16 };
}

/** Servers from left to right along the calls, the Internet first. */
export function physicalLayout({ places, edges }: PhysicalGraph) {
  const rooms = places.map((place) => roomOf(place, edges));
  const placeOf = new Map<string, string>([[INTERNET, INTERNET], ...places.flatMap(({ id, runs }) => [id, ...runs.map((run) => run.id)].map((inside): [string, string] => [inside, id]))]);
  const { boxes, docks, paths, labels } = columned(
    [...(edges.some((edge) => edge.source === INTERNET) ? [{ id: INTERNET, ...INTERNET_SIZE }] : []), ...rooms],
    edges.map((edge) => {
      const label = edgeLabel(edge);
      return { id: edge.id, source: edge.source, target: edge.target, from: placeOf.get(edge.source)!, to: placeOf.get(edge.target)!, label: label ? labelSize(label) : null };
    }),
    (at) =>
      new Map<string, Box>([
        // A line to a place itself ends at the header, which names the proxy.
        ...[...at].map(([id, box]): [string, Box] => [id, id === INTERNET ? box : { ...box, height: HEADER }]),
        ...rooms.flatMap(({ id, inside }) => inside.map((run): [string, Box] => [run.id, { ...run, x: at.get(id)!.x + run.x, y: at.get(id)!.y + run.y }])),
      ]),
    36,
  );
  return { places: boxes, runs: docks, paths, labels };
}
