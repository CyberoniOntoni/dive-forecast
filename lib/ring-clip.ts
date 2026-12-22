export type Box = { south: number; west: number; north: number; east: number };
type Point = readonly [number, number];

/** Off the 1e-5 degree steps the Atlas rings lie on, so no corner of a ring sits exactly on a side. */
const NUDGE_DEG = 0.0000037;

/**
 * The parts of a simple [lat, lon] ring inside a box, each a closed ring of its own: a shape that leaves the box and comes
 * back is not joined by an edge along the side, which would read as a wall over open water.
 */
export function clipRing(ring: readonly Point[], box: Box): [number, number][][] {
  const sides: [axis: 0 | 1, limit: number, sign: 1 | -1][] = [
    [0, box.south - NUDGE_DEG, 1],
    [0, box.north + NUDGE_DEG, -1],
    [1, box.west - NUDGE_DEG, 1],
    [1, box.east + NUDGE_DEG, -1],
  ];
  let parts: Point[][] = [ring.slice(0, -1)];
  for (const [axis, limit, sign] of sides) parts = parts.flatMap((part) => clipSide(part, axis, limit, sign));
  return parts.map((part) => [...part, part[0]].map(([lat, lon]) => [lat, lon]));
}

/** An open ring's parts on one side of a line. */
function clipSide(ring: readonly Point[], axis: 0 | 1, limit: number, sign: 1 | -1): Point[][] {
  const inside = (point: Point) => (point[axis] - limit) * sign > 0;
  const from = ring.findIndex((point, index) => inside(point) && !inside(ring[(index + ring.length - 1) % ring.length]));
  if (from < 0) return ring.length > 0 && inside(ring[0]) ? [[...ring]] : [];
  const crossing = (a: Point, b: Point): Point => {
    const share = (limit - a[axis]) / (b[axis] - a[axis]);
    const along = a[1 - axis] + (b[1 - axis] - a[1 - axis]) * share;
    return axis === 0 ? [limit, along] : [along, limit];
  };
  // Each run of the ring inside, from the crossing it comes in by to the one it leaves by.
  const runs: Point[][] = [];
  for (let step = 0; step < ring.length; step += 1) {
    const [last, at] = [ring[(from + step + ring.length - 1) % ring.length], ring[(from + step) % ring.length]];
    if (inside(at)) {
      if (!inside(last)) runs.push([crossing(last, at)]);
      runs[runs.length - 1].push(at);
    } else if (inside(last)) runs[runs.length - 1].push(crossing(last, at));
  }
  const closing = [ring[(from + ring.length - 1) % ring.length], ring[from]];
  if (inside(closing[0])) runs[runs.length - 1].push(crossing(closing[0], closing[1]));
  // Along the line the shape covers every other stretch between crossings, so those are joined two by two in order.
  const ends = runs
    .flatMap((run, index) => [
      { run: index, start: true, along: run[0][1 - axis] },
      { run: index, start: false, along: run[run.length - 1][1 - axis] },
    ])
    .sort((a, b) => a.along - b.along);
  const next = new Map<number, number>();
  for (let index = 0; index + 1 < ends.length; index += 2) {
    const [a, b] = [ends[index], ends[index + 1]];
    if (a.start === b.start) throw new Error("clipRing: the ring crosses itself");
    next.set(a.start ? b.run : a.run, a.start ? a.run : b.run);
  }
  const parts: Point[][] = [];
  const used = new Set<number>();
  for (let first = 0; first < runs.length; first += 1) {
    if (used.has(first)) continue;
    const part: Point[] = [];
    for (let run = first; !used.has(run); run = next.get(run)!) {
      used.add(run);
      part.push(...runs[run]);
    }
    parts.push(part);
  }
  return parts;
}
