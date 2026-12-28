import { distanceKm, polylineKm, type LatLon } from "./geometry";
import { boxesOverlap, KM_PER_DEG_LAT, KM_PER_DEG_LON, padBox, pointInRing, rimEdgeKm, ringBox, type RimRing, type RingBox } from "./rim";

/**
 * Plans a boat route that keeps off the shapes it is given (lib/boat-route-data.ts loads them from data/): islands and
 * reef it never enters, and atoll outlines it crosses only at a gap. These are satellite outlines, not a chart: no
 * depths, no buoys, nothing under 50 m across.
 *
 * The search runs on a grid of square cells over the box round both ends: blocked cells are the shapes, every other
 * cell costs more the nearer it lies to a shape, so the route keeps a margin where there is room and still threads a
 * narrow pass. The reef tops along an atoll's rim cost far more still but do not block: the satellite map leaves some real
 * cuts closed by a sliver of reef, and an end may sit on its reef. A* finds the cheapest path, which is then pulled straight wherever a straight leg costs no more.
 */

export type RouteGap = LatLon & {
  widthM: number;
  shallow: boolean;
  /** Where the gap meets its outline, when its middle lies off it, and how wide it is there if narrower. Opened as well as the middle. */
  rim?: LatLon & { widthM?: number };
  /**
   * The middle of a narrow cut, from the open sea to the lagoon, traced on imagery that shows it clear all the way. A
   * boat goes along it whatever the reef and island shapes say, and the route is drawn on the line itself. Joining or
   * leaving it part way still costs the reef mapped there.
   */
  line?: readonly (readonly [number, number])[];
};

export type RouteShapes = {
  /** Islands: never crossed, near an end too. An end on land or against it reaches the water the shortest way. */
  islands?: readonly RimRing[];
  /** Bridge piers, each a convex ring too small for the grid: the finished line is taken round them (roundPiers). */
  piers?: readonly RimRing[];
  /**
   * Lagoon reef and shallows, each its outer ring then its pools: the route never enters them while there is any other
   * way, except near either end, where they cost what reef does. `sand` is a few metres down, crossed before reef when there is none.
   */
  blockers: readonly { rings: readonly RimRing[]; sand?: boolean }[];
  /** Atoll outlines: their line is crossed only at a gap. */
  rims: readonly RimRing[];
  /** Reef tops that do not block, each its outer ring then its pools. Crossed only where there is no other way. */
  reefs?: readonly (readonly RimRing[])[];
  /** Openings in the outlines. A shallow one (a reef-flat sill) is never a way through: unsafe for a boat. */
  gaps: readonly RouteGap[];
};

export type BoatRoute = {
  /** From the boat to the site, [lat, lon]. A straight pair when `routed` is false. */
  points: [number, number][];
  lengthKm: number;
  /** False when no path through the known water was found; `points` is then the straight line. */
  routed: boolean;
  /** The outline gaps the route goes through, in order. */
  gaps: RouteGap[];
  /** The straight-line distance, for comparison. */
  directKm: number;
  /** True when the map shows no clear way, so the route crosses mapped reef or shallows; not the reef an end sits on. */
  crossesReef: boolean;
  /** True when the line drawn crosses land between its ends: a harbour or lagoon whose mouth the map does not show. */
  crossesLand: boolean;
};

/** Grid cell edge, metres. Grown for long routes so the grid stays under MAX_CELLS. */
const CELL_M = 50;
const MAX_CELLS = 2_000_000;
/** The searches tried in turn until one finds a path that crosses no reef: the water round the two ends it may use, km. */
const ATTEMPTS = [{ padKm: 3 }, { padKm: 12 }] as const;
/** Within this of either end the route may cross reef, at its cost, and outlines (a thila pin sits on its reef), but not islands. */
const ENDPOINT_FREE_M = 300;
/** Cells this close (in cells) to a shape cost more, up to 1 + MARGIN_CELLS × MARGIN_COST next to it. */
const MARGIN_CELLS = 4;
const MARGIN_COST = 0.6;
/** Extra cost per cell inside the free zone round the ends. */
const ENDPOINT_COST = 4;
/** Extra cost of a cell wholly on a rim reef top: a way round up to about this many times as long is taken instead. */
const REEF_COST = 60;
/** How far a route keeps off a bridge pier, metres: under half the narrowest span between two, so every span stays open. */
const PIER_CLEAR_M = 35;
/** The step a line is walked at to find where it comes that near one, metres. */
const PIER_STEP_M = 2;
/** What sand shallows count for against reef tops, when a route has to cross either. */
const SAND_SHARE = 1 / 2;
/** This much reef on a path counts as crossing it; less is a clipped corner. */
const REEF_CROSSED_M = 25;
/** This much land in one stretch under a route's line counts as crossing it; less may be a shore corner clipped. */
const LAND_CROSSED_M = 25;
/**
 * And so does a stretch of any length when the way round it by water is this much longer than the line: a harbour wall,
 * a spit. Round a clipped corner the water is hardly longer than the line.
 */
const SHORE_ROUND_M = 50;
/** An end ashore may walk twice its distance to the nearest shore and this much more to its water, metres. */
const ASHORE_SLACK_M = 50;
/** Shores no further apart than this in their distance from an end ashore are as near: its GPS cannot tell which side the boat is on, metres. */
const SAME_SIDE_M = 10;
/** How far off the shore nearest to it an end ashore is taken as afloat, metres. */
const OFF_SHORE_M = 3;
/** Step at which land under the line is checked against the traced cuts, metres. */
const LINE_STEP_M = 5;
/** Islands drawn this near each other leave a boat no way between them, metres. */
const JOINED_M = 5;
/** A point farther than this from a cut's first point is not in it, degrees (about 5 km; the traced cuts are under 2 km). */
const CUT_NEAR_DEG = 0.05;
/** A cell with more reef in it than this gets the margin of a shape, so a reef narrower than a cell keeps one too. */
const REEF_MARGIN_SHARE = 0.1;
/** An end whose cell holds this much reef sits on it. A cell wholly on sand does too. */
const ON_REEF_SHARE = SAND_SHARE;
/** Rows a cell is split into to measure how much of it is reef, so a cut narrower than a cell still shows. */
const REEF_ROWS = 4;

/** Cells past the last straight leg that pullStraight still tries before it keeps that corner. */
const PULL_LOOKAHEAD = 80;

const BLOCK = 1;
const RIM = 2;
const LAND = 4;

/** Metres of water worth going to save one metre of land, on the way out for an end that lies against an island. */
const LAND_EXIT_COST = 20;
/** Step at which that way out is checked for land, metres. */
const LAND_STEP_M = 10;
/** The same at an end's own shore, where an island may be a few metres wide. */
const SHORE_STEP_M = 2;
/** How far that way out is looked for, metres. */
const WATER_REACH_M = 1000;
/** The same for a boat afloat in a long harbour, once nothing else gives a route, metres. */
const HARBOUR_REACH_M = 4000;
/** An end ashore with no water this near is inland and gets no way out: the free reach, and the shore cells at its edge. */
const ASHORE_REACH_M = 375;
/** The most land on a way out for a boat afloat, metres. */
const HARBOUR_WALL_M = 100;
/** Water that leads this far from an end is open, not a harbour the grid closes, metres. Under the smallest padKm. */
const OPEN_WATER_M = 2000;
const SIDEWAYS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

type Grid = {
  south: number;
  west: number;
  /** Km per degree of longitude at the grid's middle latitude. */
  kmPerDegLon: number;
  cellKm: number;
  width: number;
  height: number;
  flags: Uint8Array;
  extra: Float32Array;
  /** How much of each cell is reef top, 0 to 1. */
  reef: Float32Array;
  /** 1 + the index in RouteShapes.gaps of the gap that opened this outline cell; 0 elsewhere. */
  gapOf: Int32Array;
  /** The ways opened over land at the ends: a bit per end on every cell of its way, and WAY_LAND on those that hold land. */
  way: Uint8Array;
  /** 1 + the index in RouteShapes.gaps of the cut whose traced line runs through each cell; no entry elsewhere. */
  cutOf: Map<number, number>;
};

const FROM_WAY = 1;
const TO_WAY = 2;
const WAY_LAND = 4;
/** A traced cut's cells: one that holds land is entered and left along the cut only, as on an end's way out. */
const CUT_WAY = 8;
/** A path along a cut's line for at least this many cells runs through the cut; fewer only touch its end. */
const CUT_RUN_CELLS = 3;
/** How far, in cells, an end shut off from a cut's line by land looks for water of its own. */
const BERTH_CELLS = 3;
/** The stretch at an end of a route by a cut that may be drawn straight: its longest, the least it saves, the step it is checked at, the clear water it keeps to its sides. */
const STRAIGHT_REACH_KM = 0.3;
const STRAIGHT_SAVES_M = 30;
const STRAIGHT_STEP_M = 5;
const STRAIGHT_CLEAR_M = 15;

/**
 * False for a step off an end's opened way, or a traced cut, out of a cell that holds land: with a narrow island or a harbour wall wholly
 * inside the cell, that step would land on the other side of it.
 */
function canStep(grid: Grid, from: number, to: number): boolean {
  const a = grid.way[from];
  const b = grid.way[to];
  return !((a | b) & WAY_LAND) || (a & b & (FROM_WAY | TO_WAY | CUT_WAY)) !== 0;
}

/** The route from one end to the other, kept off the bridge piers. */
export function planRoute(from: LatLon, to: LatLon, shapes: RouteShapes): BoatRoute {
  return roundPiers(planPastLand(from, to, shapes), shapes.piers);
}

/**
 * The route from one end to the other. Where it crosses land and an end is ashore, the grid may only have picked the wrong
 * side of the land to walk to: it is planned again from the water nearest that end, and kept so when that crosses none, and no reef the first did not.
 * Over such reef the first route stays; the water nearest the end is then no closed harbour, so a walk from the end to the
 * water on another side about as near is no land crossed either.
 */
function planPastLand(from: LatLon, to: LatLon, shapes: RouteShapes): BoatRoute {
  const route = planBetween(from, to, shapes);
  if (!route.crossesLand) return route;
  const islands = shapes.islands ?? [];
  const [start, goal] = [offShore(from, islands), offShore(to, islands)];
  if (start === from && goal === to) return route;
  const afloat = planBetween(start, goal, shapes);
  if (!afloat.routed || afloat.crossesLand) return route;
  if (afloat.crossesReef && !route.crossesReef) return { ...route, crossesLand: crossesLand(route.points, shapes, true) };
  const points = [...(start === from ? [] : [[from.lat, from.lon] as [number, number]]), ...afloat.points, ...(goal === to ? [] : [[to.lat, to.lon] as [number, number]])];
  return { ...afloat, points, lengthKm: polylineKm(points), directKm: route.directKm };
}

function planBetween(from: LatLon, to: LatLon, shapes: RouteShapes): BoatRoute {
  let best: PathFound | null = null;
  // An inland end has no way out by boat: said at once, not after searching all the water there is for it.
  const attempts = isInland(from, from, to, shapes) || isInland(to, from, to, shapes) ? [] : ATTEMPTS;
  for (const { padKm } of attempts) {
    // Only the path is kept, so one search's grid can be freed before the next, wider one is built (a worker has 128 MB).
    const found = searchWater(from, to, shapes, padKm, !best && padKm === ATTEMPTS[ATTEMPTS.length - 1].padKm);
    if (!found) continue;
    if (!best || found.costKm < best.costKm) best = found;
    // A path over reef is not settled for while a way round through wider water could still cost less.
    if (found.reefM < REEF_CROSSED_M || found.costKm <= shortestOutsideKm(from, to, padKm)) break;
  }
  const directKm = distanceKm(from, to);
  if (best) return { points: best.points, lengthKm: polylineKm(best.points), routed: true, gaps: best.gaps, directKm, crossesReef: best.crossesReef, crossesLand: crossesLand(best.points, shapes) };
  return { points: [[from.lat, from.lon], [to.lat, to.lon]], lengthKm: directKm, routed: false, gaps: [], directKm, crossesReef: false, crossesLand: false };
}

/**
 * True for an end on an island with no water in the reach of an end ashore (wayToWater), so that no search finds it a way
 * out. False near a traced cut, whose line opens water through land.
 */
function isInland(end: LatLon, from: LatLon, to: LatLon, shapes: RouteShapes): boolean {
  const reachKm = Math.max(ASHORE_REACH_M / 1000, ...ATTEMPTS.map(({ padKm }) => gridSize(from, to, padKm).cellKm));
  const island = (shapes.islands ?? []).find((ring) => pointInRing(end.lat, end.lon, ring));
  if (!island || rimEdgeKm(end, island) <= reachKm) return false;
  return !shapes.gaps.some(({ line }) => line && distanceKm(end, atLatLon(footOnLine(line, [end.lat, end.lon]).point)) <= 2 * reachKm);
}

const atLatLon = ([lat, lon]: readonly [number, number]): LatLon => ({ lat, lon });

/** The length of the shortest line from one end to the other that leaves the water within padKm of the box round them. */
function shortestOutsideKm(from: LatLon, to: LatLon, padKm: number): number {
  const northKm = Math.abs(from.lat - to.lat) * KM_PER_DEG_LAT;
  const eastKm = Math.abs(from.lon - to.lon) * KM_PER_DEG_LON * Math.cos((((from.lat + to.lat) / 2) * Math.PI) / 180);
  return Math.min(Math.hypot(eastKm, northKm + 2 * padKm), Math.hypot(northKm, eastKm + 2 * padKm));
}

type PathFound = { points: [number, number][]; gaps: RouteGap[]; costKm: number; /** Reef crossed. */ reefM: number; crossesReef: boolean };

/**
 * The cheapest path through the water within padKm of the two ends, or null when there is none. The `last` search, when
 * none has found a way, also opens what the map may have closed.
 */
function searchWater(from: LatLon, to: LatLon, shapes: RouteShapes, padKm: number, last: boolean): PathFound | null {
  const grid = buildGrid(from, to, shapes, padKm);
  const islands = shapes.islands ?? [];
  let start = berthOf(grid, from, to, shapes.gaps, islands);
  let goal = berthOf(grid, to, from, shapes.gaps, islands);
  let found = findPath(grid, start, goal);
  if (!found && last) {
    openWayAcross(grid, from, FROM_WAY, to, islands);
    openWayAcross(grid, to, TO_WAY, from, islands);
    found = findPath(grid, start, goal);
    // Every lagoon has a way out, so the map has closed it: a mouth narrower than a cell, or reef drawn across it.
    if (!found) {
      openShoals(grid, shapes.blockers, () => true);
      openWaysOut(grid, from, to, islands);
      found = findPath(grid, start, goal);
    }
    // A long harbour, whose mouth the grid closes far from the boat.
    if (!found) {
      openWayAcross(grid, from, FROM_WAY, to, islands, HARBOUR_REACH_M);
      openWayAcross(grid, to, TO_WAY, from, islands, HARBOUR_REACH_M);
      found = findPath(grid, start, goal);
    }    // The water beside a cut that an end was given does not join the other end: from the end itself then, by the cut.
    for (const [a, b] of [[from, goal], [start, to], [from, to]]) {
      if (found || (a === start && b === goal)) continue;
      found = findPath(grid, a, b);
      if (found) [start, goal] = [a, b];
    }
  }
  if (!found) return null;
  const { cells, cost } = found;
  const onReef = cells.slice(1).map((cell, index) => reefOnStep(grid, cells[index], cell));
  const sum = (steps: number[]) => steps.reduce((total, step) => total + step, 0) * grid.cellKm * 1000;
  // The reef an end sits on: from it to the first clear cell.
  const clear = (cell: number) => grid.cutOf.has(cell) || grid.reef[cell] < ON_REEF_SHARE;
  const left = cells.findIndex(clear);
  const back = cells.findLastIndex(clear);
  const points = routePoints(grid, cells, start, goal, shapes.gaps, islands);
  if (start !== from) points.unshift([from.lat, from.lon]);
  if (goal !== to) points.push([to.lat, to.lon]);
  const straight = cells.some((cell) => grid.cutOf.has(cell)) ? straightEnds(grid, points, shapes) : points;
  return {
    points: straight,
    gaps: gapsOnPath(grid, cells, shapes.gaps),
    costKm: cost * grid.cellKm,
    reefM: sum(onReef),
    crossesReef: (straight === points || straight.length > 2) && left >= 0 && sum(onReef.slice(left, back)) >= REEF_CROSSED_M,
  };
}

/**
 * Reef crossed on a step to a neighbouring cell, in cells. A diagonal step also counts the two cells it squeezes between,
 * or a thin reef lying diagonally to the grid would cost a fraction of its thickness. Along a traced cut there is none;
 * a step out of one counts the reef of the cut's cell too, as the boat crosses that to get off the line.
 */
function reefOnStep(grid: Grid, from: number, to: number): number {
  const { width, reef, cutOf } = grid;
  const cut = cutOf.get(from);
  if (cut && cut === cutOf.get(to)) return 0;
  return (cut ? reef[from] : 0) + reefBeside(width, reef, from, to);
}

function reefBeside(width: number, reef: Float32Array, from: number, to: number): number {
  const dx = (to % width) - (from % width);
  const dy = Math.floor(to / width) - Math.floor(from / width);
  if (dx === 0 || dy === 0) return reef[to];
  return Math.SQRT2 * Math.max(reef[to], (reef[from + dx] + reef[from + dy * width]) / 2);
}

type Flat = [number, number];
/** Metres east and north of `origin`. */
function flatFrom([lat0, lon0]: readonly [number, number]): (at: readonly [number, number]) => Flat {
  const perLon = KM_PER_DEG_LON * 1000 * Math.cos((lat0 * Math.PI) / 180);
  return ([lat, lon]) => [(lon - lon0) * perLon, (lat - lat0) * KM_PER_DEG_LAT * 1000];
}

type FlatEdge = [Flat, Flat];

/** How far a point lies from an edge, metres, and the nearest point on it. */
function footOnEdge([x, y]: Flat, [[x1, y1], [x2, y2]]: FlatEdge): { metres: number; foot: Flat } {
  const length = (x2 - x1) ** 2 + (y2 - y1) ** 2;
  const share = length === 0 ? 0 : Math.min(1, Math.max(0, ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / length));
  const foot: Flat = [x1 + (x2 - x1) * share, y1 + (y2 - y1) * share];
  return { metres: Math.hypot(x - foot[0], y - foot[1]), foot };
}

function edgesCross([a, b]: FlatEdge, [c, d]: FlatEdge): boolean {
  const side = (p: Flat, q: Flat, r: Flat) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]) > 0;
  return side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b);
}

/** The shore's edges within `reachM` of a place, in metres from it. */
function shoreEdges(at: readonly [number, number], islands: readonly RimRing[], reachM: number): FlatEdge[] {
  const flatten = flatFrom(at);
  const window = padBox({ south: at[0], north: at[0], west: at[1], east: at[1] }, reachM / 1000 / KM_PER_DEG_LAT);
  return islands
    .filter((ring) => boxesOverlap(boxOf(ring), window))
    .flatMap((ring) => {
      const flat = ring.map(flatten);
      return flat.slice(1).map((to, index): FlatEdge => [flat[index], to]);
    })
    .filter(([[x1, y1], [x2, y2]]) => Math.min(x1, x2) <= reachM && Math.max(x1, x2) >= -reachM && Math.min(y1, y2) <= reachM && Math.max(y1, y2) >= -reachM);
}

/**
 * True when a boat gets from one place on the water to another by a way less than SHORE_ROUND_M longer than the straight
 * line: searched in LINE_STEP_M steps that cross no shore and pass no gap under JOINED_M, so islands that touch are one.
 */
function waterRound(from: readonly [number, number], to: readonly [number, number], islands: readonly RimRing[]): boolean {
  const goal = flatFrom(from)(to);
  const limit = Math.hypot(...goal) + SHORE_ROUND_M;
  const shore = shoreEdges(from, islands, limit);
  const reach = Math.ceil(limit / LINE_STEP_M);
  const width = 2 * reach + 1;
  const start = reach * width + reach;
  const place = (node: number): Flat => [((node % width) - reach) * LINE_STEP_M, (Math.floor(node / width) - reach) * LINE_STEP_M];
  const clear = (a: Flat, b: Flat, room: boolean) => {
    const step: FlatEdge = [a, b];
    return shore.every((edge) => {
      if (edgesCross(step, edge)) return false;
      return !room || Math.min(footOnEdge(a, edge).metres, footOnEdge(b, edge).metres, footOnEdge(edge[0], step).metres, footOnEdge(edge[1], step).metres) >= JOINED_M / 2;
    });
  };
  const cost = new Map([[start, 0]]);
  const closed = new Set<number>();
  const heap = new MinHeap();
  heap.push(start, 0);
  while (heap.size > 0) {
    const node = heap.pop();
    if (closed.has(node)) continue;
    closed.add(node);
    const here = place(node);
    const last = Math.hypot(goal[0] - here[0], goal[1] - here[1]);
    if (last <= 1.5 * LINE_STEP_M && cost.get(node)! + last < limit && clear(here, goal, false)) return true;
    for (const [dx, dy, step] of NEIGHBOURS) {
      const x = (node % width) + dx;
      const y = Math.floor(node / width) + dy;
      const next = y * width + x;
      if (x < 0 || y < 0 || x >= width || y >= width || closed.has(next)) continue;
      const through = cost.get(node)! + step * LINE_STEP_M;
      const there = place(next);
      if (through + Math.hypot(goal[0] - there[0], goal[1] - there[1]) >= limit || through >= (cost.get(next) ?? Infinity)) continue;
      if (!clear(here, there, node !== start)) continue;
      cost.set(next, through);
      heap.push(next, through);
    }
  }
  return false;
}

/** The water nearest an end ashore, OFF_SHORE_M off a shore no other island lies against, and how far that shore is; null for an end afloat. */
function nearestWater(end: readonly [number, number], islands: readonly RimRing[]): { at: [number, number]; metres: number } | null {
  if (!islands.some((ring) => pointInRing(end[0], end[1], ring))) return null;
  const perLat = KM_PER_DEG_LAT * 1000;
  const perLon = KM_PER_DEG_LON * 1000 * Math.cos((end[0] * Math.PI) / 180);
  const place = ([x, y]: Flat, scale: number): [number, number] => [end[0] + (y * scale) / perLat, end[1] + (x * scale) / perLon];
  const feet = shoreEdges(end, islands, ENDPOINT_FREE_M).flatMap((edge) => {
    const [[x1, y1], [x2, y2]] = edge;
    const steps = Math.ceil(Math.hypot(x2 - x1, y2 - y1) / LINE_STEP_M);
    const along = Array.from({ length: steps }, (_, step): Flat => [x1 + ((x2 - x1) * step) / steps, y1 + ((y2 - y1) * step) / steps]);
    return [footOnEdge([0, 0], edge).foot, ...along].map((foot) => ({ foot, metres: Math.hypot(...foot) }));
  });
  const water = feet
    .filter(({ metres }) => metres >= 0.01)
    .sort((a, b) => a.metres - b.metres)
    .find(({ foot, metres }) => [OFF_SHORE_M, JOINED_M].every((off) => {
      const at = place(foot, 1 + off / metres);
      return !islands.some((ring) => pointInRing(at[0], at[1], ring));
    }));
  return water ? { at: place(water.foot, 1 + OFF_SHORE_M / water.metres), metres: water.metres } : null;
}

/**
 * True when a route's line crosses land, each stretch on its own, islands that touch as one: 25 m of it, or less that has
 * no short way round by water. Not land drawn over a traced cut, which imagery shows clear, nor the walk of an end ashore
 * to the water on its own side (a quay, or a GPS fix a little ashore), or with `anySide` to other water about as near.
 */
function crossesLand(points: readonly [number, number][], shapes: RouteShapes, anySide = false): boolean {
  const islands = shapes.islands ?? [];
  const cuts = shapes.gaps.filter((gap) => gap.line);
  const inCut = (at: [number, number]) =>
    cuts.some(({ line, widthM }) => {
      if (Math.abs(line![0][0] - at[0]) > CUT_NEAR_DEG || Math.abs(line![0][1] - at[1]) > CUT_NEAR_DEG) return false;
      return distanceKm(atLatLon(at), atLatLon(footOnLine(line!, at).point)) * 1000 <= widthM / 2;
    });
  const starts = [0];
  points.slice(1).forEach((to, index) => starts.push(starts[index] + distanceKm(atLatLon(points[index]), atLatLon(to)) * 1000));
  const total = starts.at(-1)!;
  const placeAt = (metres: number): [number, number] => {
    const leg = Math.min(points.length - 2, Math.max(0, starts.findLastIndex((start) => start <= metres)));
    const length = starts[leg + 1] - starts[leg];
    const share = length === 0 ? 0 : (metres - starts[leg]) / length;
    return [points[leg][0] + (points[leg + 1][0] - points[leg][0]) * share, points[leg][1] + (points[leg + 1][1] - points[leg][1]) * share];
  };
  const land = joined(islands.flatMap((ring) => landUnder(points, starts, placeAt, ring)));
  return land.some(({ from, to, metres: whole }, index) => {
    const steps = Math.ceil((to - from) / LINE_STEP_M);
    const cutSteps = cuts.length === 0 ? 0 : Array.from({ length: steps }, (_, step) => placeAt(from + ((step + 0.5) / steps) * (to - from))).filter(inCut).length;
    const metres = whole * (1 - cutSteps / steps);
    const [startsAshore, endsAshore] = [from <= 0, to >= total];
    // Both ends ashore with no water between them, or land beside a cut.
    if (cutSteps > 0 || (startsAshore && endsAshore)) return metres >= LAND_CROSSED_M;
    const before = placeAt(Math.max(from - OFF_SHORE_M, (from + (land[index - 1]?.to ?? 0)) / 2));
    const after = placeAt(Math.min(to + OFF_SHORE_M, (to + (land[index + 1]?.from ?? total)) / 2));
    if (!startsAshore && !endsAshore) return metres >= LAND_CROSSED_M || !waterRound(before, after, islands);
    const water = nearestWater(startsAshore ? points[0] : points.at(-1)!, islands);
    if (!water) return metres >= LAND_CROSSED_M;
    if (metres > 2 * water.metres + ASHORE_SLACK_M) return true;
    if (anySide && metres <= water.metres + SAME_SIDE_M) return false;
    return !waterRound(water.at, startsAshore ? after : before, islands);
  });
}

/** A stretch of a route's line over land: where along the line it starts and ends, and how much of it is land, metres. */
type LandStretch = { from: number; to: number; metres: number };

/** The stretches of the line inside one island. */
function landUnder(points: readonly [number, number][], starts: readonly number[], placeAt: (metres: number) => [number, number], ring: RimRing): LandStretch[] {
  const meets: number[] = [];
  let near = false;
  for (let leg = 0; leg + 1 < points.length; leg += 1) {
    const [from, to] = [points[leg], points[leg + 1]];
    const box = { south: Math.min(from[0], to[0]), north: Math.max(from[0], to[0]), west: Math.min(from[1], to[1]), east: Math.max(from[1], to[1]) };
    if (!boxesOverlap(boxOf(ring), box)) continue;
    near = true;
    const flatten = flatFrom(from);
    const [endX, endY] = flatten(to);
    const corners = ring.map(flatten);
    // How far left of the line each corner is, and how far along it.
    const side = corners.map(([x, y]) => endX * y - endY * x);
    for (let index = 0; index + 1 < corners.length; index += 1) {
      if (side[index] > 0 === side[index + 1] > 0) continue;
      const share = side[index] / (side[index] - side[index + 1]);
      const x = corners[index][0] + (corners[index + 1][0] - corners[index][0]) * share;
      const y = corners[index][1] + (corners[index + 1][1] - corners[index][1]) * share;
      const along = (x * endX + y * endY) / (endX ** 2 + endY ** 2);
      if (along >= 0 && along <= 1) meets.push(starts[leg] + along * (starts[leg + 1] - starts[leg]));
    }
  }
  if (!near) return [];
  const marks = [0, ...meets.sort((a, b) => a - b), starts.at(-1)!];
  return marks.slice(1).flatMap((to, index) => {
    const from = marks[index];
    return to > from && pointInRing(...placeAt((from + to) / 2), ring) ? [{ from, to, metres: to - from }] : [];
  });
}

/** Stretches in order along the line, those that overlap or lie within JOINED_M of each other made one. */
function joined(stretches: LandStretch[]): LandStretch[] {
  const whole: LandStretch[] = [];
  for (const next of stretches.sort((a, b) => a.from - b.from)) {
    const last = whole.at(-1);
    if (!last || next.from > last.to + JOINED_M) {
      whole.push({ ...next });
      continue;
    }
    last.metres += Math.max(0, next.to - Math.max(last.to, next.from));
    last.to = Math.max(last.to, next.to);
  }
  return whole;
}

/** An end ashore moved to just off the shore nearest to it, where its boat would lie; any other end as it is. */
function offShore(end: LatLon, islands: readonly RimRing[]): LatLon {
  const water = nearestWater([end.lat, end.lon], islands);
  return water ? atLatLon(water.at) : end;
}

/** Each ring's box, worked out once per ring. */
const boxes = new WeakMap<RimRing, RingBox>();
function boxOf(ring: RimRing): RingBox {
  let box = boxes.get(ring);
  if (!box) {
    box = ringBox(ring);
    boxes.set(ring, box);
  }
  return box;
}

/** The grid over the box round both ends and padKm more: its edges, and its cells, larger where they would be too many. */
function gridSize(from: LatLon, to: LatLon, padKm: number) {
  const midLat = (from.lat + to.lat) / 2;
  const kmPerDegLon = KM_PER_DEG_LON * Math.cos((midLat * Math.PI) / 180);
  const south = Math.min(from.lat, to.lat) - padKm / KM_PER_DEG_LAT;
  const north = Math.max(from.lat, to.lat) + padKm / KM_PER_DEG_LAT;
  const west = Math.min(from.lon, to.lon) - padKm / kmPerDegLon;
  const east = Math.max(from.lon, to.lon) + padKm / kmPerDegLon;
  const spanX = (east - west) * kmPerDegLon;
  const spanY = (north - south) * KM_PER_DEG_LAT;
  const cellKm = Math.max(CELL_M / 1000, Math.sqrt((spanX * spanY) / MAX_CELLS));
  return { south, north, west, east, kmPerDegLon, cellKm, width: Math.ceil(spanX / cellKm), height: Math.ceil(spanY / cellKm) };
}

function buildGrid(from: LatLon, to: LatLon, shapes: RouteShapes, padKm: number): Grid {
  const { south, north, west, east, kmPerDegLon, cellKm, width, height } = gridSize(from, to, padKm);
  const grid: Grid = {
    south,
    west,
    kmPerDegLon,
    cellKm,
    width,
    height,
    flags: new Uint8Array(width * height),
    extra: new Float32Array(width * height),
    reef: new Float32Array(width * height),
    gapOf: new Int32Array(width * height),
    way: new Uint8Array(width * height),
    cutOf: new Map(),
  };
  const box: RingBox = { south, north, west, east };
  for (const { rings: [ring] } of shapes.blockers) {
    if (!boxesOverlap(boxOf(ring), box)) continue;
    fillRing(grid, ring, BLOCK);
    traceRing(grid, ring, BLOCK);
  }
  const islands = (shapes.islands ?? []).filter((ring) => boxesOverlap(boxOf(ring), box));
  for (const ring of islands) {
    fillRing(grid, ring, LAND);
    traceRing(grid, ring, LAND);
  }
  for (const ring of shapes.rims) {
    if (boxesOverlap(boxOf(ring), box)) traceRing(grid, ring, RIM);
  }
  for (const shape of shapes.reefs ?? []) {
    if (boxesOverlap(boxOf(shape[0]), box)) addReef(grid, shape);
  }
  shapes.gaps.forEach((gap, index) => {
    // A reef-flat sill is shallow reef, not a channel: a boat is never sent over it.
    if (gap.shallow) return;
    openGap(grid, gap, gap.widthM, index);
    if (gap.rim) openGap(grid, gap.rim, gap.rim.widthM ?? gap.widthM, index);
    if (gap.line) openCut(grid, gap.line, gap.widthM, index, [from, to], shapes.blockers, islands);
  });
  addMargins(grid);
  const nearEnd = new Set<number>();
  for (const end of [from, to]) forCellsWithin(grid, end, endReach(grid), (cell) => nearEnd.add(cell));
  openShoals(grid, shapes.blockers, (cell) => nearEnd.has(cell));
  for (const cell of nearEnd) openCell(grid, cell, RIM);
  openWaysOut(grid, from, to, islands);
  return grid;
}

function openWaysOut(grid: Grid, from: LatLon, to: LatLon, islands: readonly RimRing[]) {
  // The water at each end, so that two ends in one closed lagoon are joined there and not sent out over land.
  const [fromWater, toWater] = [from, to].map((end) => wayToWater(grid, end, islands, () => true));
  openWayOut(grid, from, FROM_WAY, fromWater, toWater?.at(-1) ?? null, islands);
  openWayOut(grid, to, TO_WAY, toWater, fromWater?.at(-1) ?? null, islands);
}

/**
 * Turns the shoals on the cells `where` accepts from walls into reef crossed at its cost, by its share of each cell, so
 * a narrow mouth shows.
 */
function openShoals(grid: Grid, blockers: RouteShapes["blockers"], where: (cell: number) => boolean) {
  const opened = new Uint8Array(grid.flags.length);
  const box: RingBox = { south: Infinity, north: -Infinity, west: Infinity, east: -Infinity };
  for (let cell = 0; cell < grid.flags.length; cell += 1) {
    if (!(grid.flags[cell] & BLOCK) || !where(cell)) continue;
    openCell(grid, cell, BLOCK);
    opened[cell] = 1;
    const [lat, lon] = cellLatLon(grid, cell);
    box.south = Math.min(box.south, lat);
    box.north = Math.max(box.north, lat);
    box.west = Math.min(box.west, lon);
    box.east = Math.max(box.east, lon);
  }
  if (box.south > box.north) return;
  // From the cells' middles to their edges.
  const halfLat = grid.cellKm / 2 / KM_PER_DEG_LAT;
  const halfLon = grid.cellKm / 2 / grid.kmPerDegLon;
  const reach = { south: box.south - halfLat, north: box.north + halfLat, west: box.west - halfLon, east: box.east + halfLon };
  for (const { rings, sand } of blockers) {
    if (boxesOverlap(boxOf(rings[0]), reach)) addReef(grid, rings, sand ? SAND_SHARE : 1, opened);
  }
}

function toCellXY(grid: Grid, lat: number, lon: number): [number, number] {
  return [((lon - grid.west) * grid.kmPerDegLon) / grid.cellKm, ((lat - grid.south) * KM_PER_DEG_LAT) / grid.cellKm];
}

function cellLatLon(grid: Grid, cell: number): [number, number] {
  const x = cell % grid.width;
  const y = Math.floor(cell / grid.width);
  return [grid.south + ((y + 0.5) * grid.cellKm) / KM_PER_DEG_LAT, grid.west + ((x + 0.5) * grid.cellKm) / grid.kmPerDegLon];
}

/** Every cell whose centre lies inside the ring (even-odd scanlines). */
function fillRing(grid: Grid, ring: RimRing, flag: number) {
  const points = ring.map(([lat, lon]) => toCellXY(grid, lat, lon));
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of points) {
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const fromRow = Math.max(0, Math.ceil(minY - 0.5));
  const toRow = Math.min(grid.height - 1, Math.floor(maxY - 0.5));
  const crossings: number[] = [];
  for (let row = fromRow; row <= toRow; row += 1) {
    const yc = row + 0.5;
    crossings.length = 0;
    for (let index = 0; index + 1 < points.length; index += 1) {
      const [x1, y1] = points[index];
      const [x2, y2] = points[index + 1];
      if (y1 > yc !== y2 > yc) crossings.push(x1 + ((yc - y1) * (x2 - x1)) / (y2 - y1));
    }
    crossings.sort((a, b) => a - b);
    for (let pair = 0; pair + 1 < crossings.length; pair += 2) {
      const start = Math.max(0, Math.ceil(crossings[pair] - 0.5));
      const end = Math.min(grid.width - 1, Math.floor(crossings[pair + 1] - 0.5));
      for (let x = start; x <= end; x += 1) grid.flags[row * grid.width + x] |= flag;
    }
  }
}

/**
 * Adds the share of each cell the shape covers (even-odd over its rings, so a pool in the reef stays water), on the
 * cells `only` marks when it is given.
 */
function addReef(grid: Grid, shape: readonly RimRing[], weight = 1, only?: Uint8Array) {
  const rings = shape.map((ring) => ring.map(([lat, lon]) => toCellXY(grid, lat, lon)));
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of rings[0]) {
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const crossings: number[] = [];
  const last = Math.min(grid.height * REEF_ROWS - 1, Math.floor(maxY * REEF_ROWS));
  for (let line = Math.max(0, Math.floor(minY * REEF_ROWS)); line <= last; line += 1) {
    const yc = (line + 0.5) / REEF_ROWS;
    crossings.length = 0;
    for (const points of rings) {
      for (let index = 0; index + 1 < points.length; index += 1) {
        const [x1, y1] = points[index];
        const [x2, y2] = points[index + 1];
        if (y1 > yc !== y2 > yc) crossings.push(x1 + ((yc - y1) * (x2 - x1)) / (y2 - y1));
      }
    }
    crossings.sort((a, b) => a - b);
    const row = Math.floor(yc) * grid.width;
    for (let pair = 0; pair + 1 < crossings.length; pair += 2) {
      const start = Math.max(0, crossings[pair]);
      const end = Math.min(grid.width, crossings[pair + 1]);
      for (let x = Math.floor(start); x < end; x += 1) {
        if (only && !only[row + x]) continue;
        const covered = (Math.min(end, x + 1) - Math.max(start, x)) / REEF_ROWS;
        grid.reef[row + x] = Math.min(1, grid.reef[row + x] + covered * weight);
      }
    }
  }
}

/** Every cell the ring's edge passes through, so a shape thinner than a cell still blocks. */
function traceRing(grid: Grid, ring: RimRing, flag: number) {
  for (let index = 0; index + 1 < ring.length; index += 1) {
    const from = toCellXY(grid, ring[index][0], ring[index][1]);
    const to = toCellXY(grid, ring[index + 1][0], ring[index + 1][1]);
    forCellsOnLine(grid, from, to, (cell) => {
      grid.flags[cell] |= flag;
    });
  }
}

/**
 * Calls `visit` for every grid cell a straight line (in cell units) passes through, in order: a cell-by-cell walk
 * (Amanatides and Woo), so a corner clipped by a hair still counts. Through an exact corner both side cells count, so
 * no leg slips between two diagonal blocked cells.
 */
export function forCellsOnLine(
  grid: Pick<Grid, "width" | "height">,
  from: readonly [number, number],
  to: readonly [number, number],
  visit: (cell: number) => void,
) {
  const [x1, y1] = from;
  const [x2, y2] = to;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const stepX = Math.sign(dx);
  const stepY = Math.sign(dy);
  const deltaX = stepX === 0 ? Infinity : Math.abs(1 / dx);
  const deltaY = stepY === 0 ? Infinity : Math.abs(1 / dy);
  let x = Math.floor(x1);
  let y = Math.floor(y1);
  let nextX = stepX > 0 ? (x + 1 - x1) * deltaX : stepX < 0 ? (x1 - x) * deltaX : Infinity;
  let nextY = stepY > 0 ? (y + 1 - y1) * deltaY : stepY < 0 ? (y1 - y) * deltaY : Infinity;
  const at = (cx: number, cy: number) => {
    if (cx >= 0 && cy >= 0 && cx < grid.width && cy < grid.height) visit(cy * grid.width + cx);
  };
  at(x, y);
  // Each step crosses one cell edge (two at a corner); the line ends at t = 1.
  for (let left = Math.abs(Math.floor(x2) - x) + Math.abs(Math.floor(y2) - y); left > 0; left -= 1) {
    if (Math.min(nextX, nextY) > 1) break;
    if (Math.abs(nextX - nextY) < 1e-9) {
      at(x + stepX, y);
      at(x, y + stepY);
      x += stepX;
      y += stepY;
      nextX += deltaX;
      nextY += deltaY;
      left -= 1;
    } else if (nextX < nextY) {
      x += stepX;
      nextX += deltaX;
    } else {
      y += stepY;
      nextY += deltaY;
    }
    at(x, y);
  }
}

/** Clears the outline across a gap's mouth. Reef in the gap still blocks. */
function openGap(grid: Grid, at: LatLon, widthM: number, index: number) {
  const radius = widthM / 1000 / 2 / grid.cellKm;
  forCellsWithin(grid, at, radius + 0.5, (cell) => {
    if (!(grid.flags[cell] & RIM)) return;
    grid.flags[cell] &= ~RIM;
    grid.gapOf[cell] = index + 1;
  });
}

/**
 * Opens every cell a cut's traced line runs through: the outline, and the shoal or land drawn over the cut. The reef in
 * them stays, for joining or leaving the line there. The cell of an end in the cut is opened with them, though the line
 * may miss it.
 */
function openCut(
  grid: Grid,
  line: NonNullable<RouteGap["line"]>,
  widthM: number,
  index: number,
  ends: readonly LatLon[],
  blockers: RouteShapes["blockers"],
  islands: readonly RimRing[],
) {
  const cells = new Set<number>();
  for (let at = 0; at + 1 < line.length; at += 1) {
    forCellsOnLine(grid, toCellXY(grid, ...line[at]), toCellXY(grid, ...line[at + 1]), (cell) => cells.add(cell));
  }
  for (const end of ends) {
    const foot = footOnLine(line, [end.lat, end.lon]).point;
    if (distanceKm(end, { lat: foot[0], lon: foot[1] }) * 1000 > widthM / 2) continue;
    if (landToLine(grid, end, line, islands) === 0) cells.add(cellAt(grid, end));
  }
  openShoals(grid, blockers, (cell) => cells.has(cell));
  for (const cell of cells) {
    if (grid.flags[cell] & RIM) grid.gapOf[cell] = index + 1;
    grid.way[cell] |= grid.flags[cell] & LAND ? CUT_WAY | WAY_LAND : CUT_WAY;
    grid.flags[cell] = 0;
    grid.extra[cell] = 0;
    grid.cutOf.set(cell, index + 1);
  }
}

/** The share of the way from an end straight to a cut's line that is land. */
function landToLine(grid: Grid, end: LatLon, line: NonNullable<RouteGap["line"]>, islands: readonly RimRing[]): number {
  return landShare(end, footOnLine(line, [end.lat, end.lon]).point, ringsWithin(grid, end, 3 * grid.cellKm, islands), SHORE_STEP_M);
}

/**
 * Where the search starts or stops for an end. The end itself, but for one in a cut's cell with land between it and the
 * line: then the nearest water it has clear, or it would cross that land to the cut. With no such water leading anywhere,
 * the cut is its way out and the end stands, the land being the strip or quay inside one cell.
 */
function berthOf(grid: Grid, end: LatLon, other: LatLon, gaps: readonly RouteGap[], islands: readonly RimRing[]): LatLon {
  const cut = grid.cutOf.get(cellAt(grid, end));
  const line = cut && gaps[cut - 1].line;
  if (!line || landToLine(grid, end, line, islands) === 0) return end;
  const close = ringsWithin(grid, end, 2 * BERTH_CELLS * grid.cellKm, islands);
  const known = new Map<number, boolean>();
  let best: { km: number; at: LatLon } | null = null;
  forCellsWithin(grid, end, BERTH_CELLS, (cell) => {
    if (grid.flags[cell] || grid.way[cell] & WAY_LAND) return;
    const centre = cellLatLon(grid, cell);
    const at = { lat: centre[0], lon: centre[1] };
    const km = distanceKm(end, at);
    if ((best && km >= best.km) || landShare(end, centre, close, SHORE_STEP_M) > 0) return;
    if (isOpenWater(grid, cell, end, cellAt(grid, other), known)) best = { km, at };
  });
  return (best as { km: number; at: LatLon } | null)?.at ?? end;
}

/** Calls `visit` for each grid cell whose centre lies within `reach` cells of the point. */
function forCellsWithin(grid: Grid, point: LatLon, reach: number, visit: (cell: number) => void) {
  const [cx, cy] = toCellXY(grid, point.lat, point.lon);
  for (let y = Math.max(0, Math.floor(cy - reach)); y <= Math.min(grid.height - 1, Math.ceil(cy + reach)); y += 1) {
    for (let x = Math.max(0, Math.floor(cx - reach)); x <= Math.min(grid.width - 1, Math.ceil(cx + reach)); x += 1) {
      if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= reach) visit(y * grid.width + x);
    }
  }
}

/** Distance in cells to the nearest blocked cell (two-pass chamfer), turned into extra cost near shapes. */
function addMargins(grid: Grid) {
  const { width, height, flags, reef } = grid;
  const far = MARGIN_CELLS + 1;
  const distance = new Float32Array(width * height).fill(far);
  for (let cell = 0; cell < flags.length; cell += 1) if (flags[cell] || reef[cell] > REEF_MARGIN_SHARE) distance[cell] = 0;
  const relax = (cell: number, other: number, step: number) => {
    const through = distance[other] + step;
    if (through < distance[cell]) distance[cell] = through;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const cell = y * width + x;
      if (x > 0) relax(cell, cell - 1, 1);
      if (y > 0) {
        relax(cell, cell - width, 1);
        if (x > 0) relax(cell, cell - width - 1, Math.SQRT2);
        if (x + 1 < width) relax(cell, cell - width + 1, Math.SQRT2);
      }
    }
  }
  for (let y = height - 1; y >= 0; y -= 1) {
    for (let x = width - 1; x >= 0; x -= 1) {
      const cell = y * width + x;
      if (x + 1 < width) relax(cell, cell + 1, 1);
      if (y + 1 < height) {
        relax(cell, cell + width, 1);
        if (x + 1 < width) relax(cell, cell + width + 1, Math.SQRT2);
        if (x > 0) relax(cell, cell + width - 1, Math.SQRT2);
      }
    }
  }
  for (let cell = 0; cell < flags.length; cell += 1) {
    if (flags[cell]) continue;
    grid.extra[cell] += Math.max(0, MARGIN_CELLS - distance[cell] + 1) * MARGIN_COST;
  }
}

const endReach = (grid: Grid) => Math.max(ENDPOINT_FREE_M / 1000 / grid.cellKm, 1);

function openCell(grid: Grid, cell: number, flags: number) {
  if (!(grid.flags[cell] & flags)) return;
  grid.flags[cell] &= ~flags;
  if (!grid.flags[cell]) grid.extra[cell] = Math.max(grid.extra[cell], ENDPOINT_COST);
}

/**
 * Opens the way out over the least land for an end in an island's cell, or in water closed off by islands (a harbour
 * whose mouth is too narrow for the grid, a pool between a beach and a shoal): to open water, or to `meet`, the water at
 * the other end, else just to the water beside it (`beside`, null for an end with none in reach, which gets no way out).
 */
function openWayOut(
  grid: Grid,
  end: LatLon,
  side: number,
  beside: number[] | null,
  meet: number | null,
  islands: readonly RimRing[],
) {
  if (!beside || isOpenWater(grid, cellAt(grid, end), end, meet)) return;
  const known = new Map<number, boolean>();
  const out = wayToWater(grid, end, islands, (cell) => isOpenWater(grid, cell, end, meet, known));
  openWay(grid, out && fewLand(grid, out, end, islands) ? out : beside, end, side, islands);
}

/**
 * For an end ashore whose water does not lead to the other end, opens a way to the water that does, while there is little
 * land on it: a strip of island can have long water on both sides. A boat afloat stays on the water it is in, unless
 * `afloatReachM` says how far off its harbour's mouth may be.
 */
function openWayAcross(grid: Grid, end: LatLon, side: number, other: LatLon, islands: readonly RimRing[], afloatReachM?: number) {
  if (!afloatReachM && !islands.some((ring) => pointInRing(end.lat, end.lon, ring))) return;
  const goal = cellAt(grid, other);
  if (grid.flags[cellAt(grid, end)] || grid.flags[goal]) return;
  const joined = waterJoinedTo(grid, goal);
  if (joined[cellAt(grid, end)]) return;
  const way = wayToWater(grid, end, islands, (cell) => joined[cell] === 1, afloatReachM);
  if (way && fewLand(grid, way, end, islands, afloatReachM)) openWay(grid, way, end, side, islands);
}

/**
 * True when a way holds no more land than its end excuses: for a boat afloat, the harbour wall the grid clips beside a
 * narrow mouth; for an end ashore, the walk to its water. More is a route across an island, worse than none.
 */
function fewLand(grid: Grid, way: readonly number[], end: LatLon, islands: readonly RimRing[], reachM = WATER_REACH_M): boolean {
  const close = ringsWithin(grid, end, reachM / 1000, islands);
  const ashore = close.some((ring) => pointInRing(end.lat, end.lon, ring));
  let landM = 0;
  let at = end;
  for (const cell of way.slice(1)) {
    const next = cellLatLon(grid, cell);
    const to = { lat: next[0], lon: next[1] };
    landM += landShare(at, next, close, LAND_STEP_M) * distanceKm(at, to) * 1000;
    at = to;
  }
  return landM <= (ashore ? ASHORE_REACH_M : HARBOUR_WALL_M);
}

/** Opens the land cells of a way from an end, to be entered and left along it only (canStep). */
function openWay(grid: Grid, way: readonly number[], end: LatLon, side: number, islands: readonly RimRing[]) {
  for (const cell of way) {
    grid.way[cell] |= grid.flags[cell] & LAND ? side | WAY_LAND : side;
    openCell(grid, cell, LAND);
  }
  const start = cellAt(grid, end);
  if (!(grid.way[start] & WAY_LAND)) return;
  // The end's own cell may also be left to any water beside it that has no land between.
  const close = ringsWithin(grid, end, 3 * grid.cellKm, islands);
  for (const [dx, dy] of NEIGHBOURS) {
    const x = (start % grid.width) + dx;
    const y = Math.floor(start / grid.width) + dy;
    if (x < 0 || y < 0 || x >= grid.width || y >= grid.height) continue;
    const next = y * grid.width + x;
    if (!grid.flags[next] && landShare(end, cellLatLon(grid, next), close, SHORE_STEP_M) === 0) grid.way[next] |= side;
  }
}

/** The share of a straight leg that lies on land, checked every `stepM` metres. */
function landShare(from: LatLon, [lat, lon]: readonly [number, number], islands: readonly RimRing[], stepM: number): number {
  const steps = Math.max(1, Math.ceil((distanceKm(from, { lat, lon }) * 1000) / stepM));
  let land = 0;
  for (let step = 0; step < steps; step += 1) {
    const share = (step + 0.5) / steps;
    const at = [from.lat + (lat - from.lat) * share, from.lon + (lon - from.lon) * share] as const;
    if (islands.some((ring) => pointInRing(at[0], at[1], ring))) land += 1;
  }
  return land / steps;
}

/** How near a line comes to a pier, metres; 0 when it touches it. */
function pierGapM(a: [number, number], b: [number, number], pier: RimRing): number {
  if (pointInRing(a[0], a[1], pier) || pointInRing(b[0], b[1], pier)) return 0;
  const flatten = flatFrom(pier[0]);
  const leg: FlatEdge = [flatten(a), flatten(b)];
  const ring = pier.map(flatten);
  return Math.min(
    ...ring.slice(1).map((to, index) => {
      const edge: FlatEdge = [ring[index], to];
      if (edgesCross(leg, edge)) return 0;
      return Math.min(...leg.map((point) => footOnEdge(point, edge).metres), ...edge.map((point) => footOnEdge(point, leg).metres));
    }),
  );
}

/** Places round a pier from which a line to the next one keeps PIER_CLEAR_M off it. */
function placesRound(pier: RimRing): [number, number][] {
  const sides = 8;
  const reachM = (PIER_CLEAR_M + 1) / Math.cos(Math.PI / sides);
  const perLon = KM_PER_DEG_LON * 1000 * Math.cos((pier[0][0] * Math.PI) / 180);
  return pier.slice(1).flatMap(([lat, lon]) =>
    Array.from({ length: sides }, (_, side): [number, number] => {
      const turn = (2 * Math.PI * side) / sides;
      return [lat + (reachM * Math.sin(turn)) / (KM_PER_DEG_LAT * 1000), lon + (reachM * Math.cos(turn)) / perLon];
    }),
  );
}

/**
 * The route with every stretch within PIER_CLEAR_M of a bridge pier taken round that pier the shortest way, and the rest
 * as it was. The piers are smaller than a grid cell, so this is done on the finished line. A boat already nearer than that
 * to a pier comes no nearer to it; one the map puts on a pier leaves it whichever way it goes. Nothing else the route
 * keeps off lies this near a pier, nor another pier's own stretch (lib/islands.test.ts holds the data to that).
 */
function roundPiers(route: BoatRoute, piers: readonly RimRing[] = []): BoatRoute {
  if (!route.routed) return route;
  const points = piers.reduce(roundPier, route.points);
  return points === route.points ? route : { ...route, points, lengthKm: polylineKm(points) };
}

function roundPier(points: [number, number][], pier: RimRing): [number, number][] {
  const isNear = (a: [number, number], b: [number, number]) => pierGapM(a, b, pier) < PIER_CLEAR_M;
  const window = padBox(boxOf(pier), (2 * PIER_CLEAR_M) / 1000 / KM_PER_DEG_LAT);
  const legNear = points.slice(1).map((to, index) => boxesOverlap(boxOf([points[index], to]), window) && isNear(points[index], to));
  if (!legNear.includes(true)) return points;
  const line: [number, number][] = [points[0]];
  // Where the stretch near the pier began, while the line is on one.
  let from = isNear(points[0], points[0]) ? points[0] : null;
  for (const [index, to] of points.slice(1).entries()) {
    const start = points[index];
    const steps = legNear[index] ? Math.max(1, Math.ceil(metresBetween(start, to) / PIER_STEP_M)) : 1;
    let before = start;
    for (let step = 1; step <= steps; step += 1) {
      const at: [number, number] = step === steps ? to : [start[0] + ((to[0] - start[0]) * step) / steps, start[1] + ((to[1] - start[1]) * step) / steps];
      const near = legNear[index] && isNear(at, at);
      if (near && !from) line.push((from = before));
      if (from && (!near || at === points[points.length - 1])) {
        line.push(...wayRound(from, at, pier));
        from = null;
      }
      before = at;
    }
    if (!from) line.push(to);
  }
  return line.filter((point, index) => index === 0 || point !== line[index - 1]);
}

/** The shortest way from one place to another that comes no nearer to a pier than PIER_CLEAR_M, or than either place is; without the first. */
function wayRound(from: [number, number], to: [number, number], pier: RimRing): [number, number][] {
  const places = placesRound(pier).filter((place) => pierGapM(place, place, pier) >= PIER_CLEAR_M);
  const ends = new Map([from, to].map((end) => [end, pierGapM(end, end, pier)]));
  const legCost = (a: [number, number], b: [number, number]) => {
    const least = Math.min(PIER_CLEAR_M, ends.get(a) ?? PIER_CLEAR_M, ends.get(b) ?? PIER_CLEAR_M);
    return pierGapM(a, b, pier) < least - 0.1 ? Infinity : metresBetween(a, b);
  };
  return (cheapestWay([from, ...places, to], legCost) ?? [from, to]).slice(1);
}

const metresBetween = (a: [number, number], b: [number, number]) => distanceKm(atLatLon(a), atLatLon(b)) * 1000;

/**
 * The cheapest way from the first place to the last by any of the others, or null when there is none. A leg costs its
 * length or more, so its real cost is worked out only where that could still be part of the cheapest way.
 */
function cheapestWay(places: [number, number][], legCost: (a: [number, number], b: [number, number]) => number): [number, number][] | null {
  const goal = places.length - 1;
  const cost = places.map((_, index) => (index === 0 ? 0 : Infinity));
  const toGoal = places.map((place) => metresBetween(place, places[goal]));
  const came = places.map(() => -1);
  const open = new Set(places.keys());
  while (open.size > 0) {
    const at = [...open].reduce((best, index) => (cost[index] + toGoal[index] < cost[best] + toGoal[best] ? index : best));
    if (cost[at] === Infinity) return null;
    if (at === goal) break;
    open.delete(at);
    for (const next of [goal, ...open]) {
      const least = cost[at] + metresBetween(places[at], places[next]);
      if (least >= cost[next] || least + toGoal[next] >= cost[goal]) continue;
      const through = cost[at] + legCost(places[at], places[next]);
      if (through < cost[next]) [cost[next], came[next]] = [through, at];
    }
  }
  const way = [places[goal]];
  for (let at = came[goal]; at !== -1; at = came[at]) way.unshift(places[at]);
  return way;
}

/** 1 for every clear cell a boat on `from` can get to without crossing anything that blocks. */
function waterJoinedTo(grid: Grid, from: number): Uint8Array {
  const joined = new Uint8Array(grid.flags.length);
  const queue = [from];
  joined[from] = 1;
  while (queue.length > 0) {
    const cell = queue.pop()!;
    const x = cell % grid.width;
    const y = Math.floor(cell / grid.width);
    for (const [dx, dy] of SIDEWAYS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= grid.width || ny >= grid.height) continue;
      const next = ny * grid.width + nx;
      if (grid.flags[next] || joined[next] || !canStep(grid, cell, next)) continue;
      joined[next] = 1;
      queue.push(next);
    }
  }
  return joined;
}

/** The cells from an end, its own first, over the least land to the nearest clear cell that `wanted` accepts; null when none is in reach. */
function wayToWater(
  grid: Grid,
  end: LatLon,
  islands: readonly RimRing[],
  wanted: (cell: number) => boolean,
  reachM = WATER_REACH_M,
): number[] | null {
  const { width, height, flags } = grid;
  const close = ringsWithin(grid, end, reachM / 1000, islands);
  const onLand = (lat: number, lon: number) => close.some((ring) => pointInRing(lat, lon, ring));
  const cellsIn = (metres: number) => Math.max(metres / 1000 / grid.cellKm, 1);
  // Inland, the reach stays short: a spot in the middle of a big island has no way out by boat. One on a quay, or a GPS
  // fix a little ashore, has water beside it and gets the harbour's full reach.
  let ashore = onLand(end.lat, end.lon);
  if (ashore) forCellsWithin(grid, end, cellsIn(ASHORE_REACH_M), (cell) => (ashore &&= !!flags[cell]));
  if (ashore) return null;
  const reach = cellsIn(reachM);
  const [cx, cy] = toCellXY(grid, end.lat, end.lon);
  const start = cellAt(grid, end);
  const cost = new Map([[start, 0]]);
  const came = new Map<number, number>();
  const closed = new Set<number>();
  const heap = new MinHeap();
  heap.push(start, 0);
  while (heap.size > 0) {
    const cell = heap.pop();
    if (closed.has(cell)) continue;
    closed.add(cell);
    if (!flags[cell] && wanted(cell)) {
      const way = [cell];
      for (let at = came.get(cell); at != null; at = came.get(at)) way.push(at);
      return way.reverse();
    }
    const x = cell % width;
    const y = Math.floor(cell / width);
    // The first step leaves from the end itself, which may lie on the other shore of a thin island from its cell's centre.
    const [lat, lon] = cell === start ? [end.lat, end.lon] : cellLatLon(grid, cell);
    for (const [dx, dy] of SIDEWAYS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height || Math.hypot(nx + 0.5 - cx, ny + 0.5 - cy) > reach) continue;
      const next = ny * width + nx;
      if (closed.has(next) || flags[next] & (BLOCK | RIM)) continue;
      const [nextLat, nextLon] = cellLatLon(grid, next);
      const lengthM = distanceKm({ lat, lon }, { lat: nextLat, lon: nextLon }) * 1000;
      const nearLand = (flags[cell] | flags[next]) & LAND || (grid.way[cell] | grid.way[next]) & WAY_LAND;
      const land = nearLand ? landShare({ lat, lon }, [nextLat, nextLon], close, cell === start ? SHORE_STEP_M : LAND_STEP_M) : 0;
      const through = (cost.get(cell) ?? 0) + lengthM * (1 + LAND_EXIT_COST * land);
      if (through >= (cost.get(next) ?? Infinity)) continue;
      cost.set(next, through);
      came.set(next, cell);
      heap.push(next, through);
    }
  }
  return null;
}

/**
 * True when a boat on the cell can get OPEN_WATER_M away from the end, or to `meet`, without crossing anything that
 * blocks. `known`, when given, keeps the answer for every cell of the water walked, so a harbour is walked once.
 */
function isOpenWater(grid: Grid, cell: number, end: LatLon, meet: number | null, known?: Map<number, boolean>): boolean {
  if (grid.flags[cell]) return false;
  const [cx, cy] = toCellXY(grid, end.lat, end.lon);
  const far = OPEN_WATER_M / 1000 / grid.cellKm;
  const seen = new Set([cell]);
  let open = false;
  // A set is walked in the order it grows. Sideways steps only: findPath takes no diagonal past a blocked corner.
  for (const at of seen) {
    const x = at % grid.width;
    const y = Math.floor(at / grid.width);
    open = known?.get(at) ?? (at === meet || Math.hypot(x + 0.5 - cx, y + 0.5 - cy) > far);
    if (open) break;
    for (const [dx, dy] of SIDEWAYS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= grid.width || ny >= grid.height) continue;
      const next = ny * grid.width + nx;
      if (!grid.flags[next] && canStep(grid, at, next)) seen.add(next);
    }
  }
  if (known) for (const at of seen) known.set(at, open);
  return open;
}

function ringsWithin(grid: Grid, point: LatLon, reachKm: number, rings: readonly RimRing[]): RimRing[] {
  const box: RingBox = {
    south: point.lat - reachKm / KM_PER_DEG_LAT,
    north: point.lat + reachKm / KM_PER_DEG_LAT,
    west: point.lon - reachKm / grid.kmPerDegLon,
    east: point.lon + reachKm / grid.kmPerDegLon,
  };
  return rings.filter((ring) => boxesOverlap(boxOf(ring), box));
}

function cellAt(grid: Grid, point: LatLon): number {
  const [x, y] = toCellXY(grid, point.lat, point.lon);
  const cx = Math.min(grid.width - 1, Math.max(0, Math.floor(x)));
  const cy = Math.min(grid.height - 1, Math.max(0, Math.floor(y)));
  return cy * grid.width + cx;
}

const NEIGHBOURS: readonly [number, number, number][] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

/** A* over the grid, 8 neighbours, no corner cutting past a blocked cell. Null when the goal is walled off. */
function findPath(grid: Grid, from: LatLon, to: LatLon): { cells: number[]; cost: number } | null {
  const { width, height, flags, extra } = grid;
  const start = cellAt(grid, from);
  const goal = cellAt(grid, to);
  const gx = goal % width;
  const gy = Math.floor(goal / width);
  const cost = new Float32Array(width * height).fill(Infinity);
  const came = new Int32Array(width * height).fill(-1);
  const closed = new Uint8Array(width * height);
  const heap = new MinHeap();
  cost[start] = 0;
  heap.push(start, 0);
  while (heap.size > 0) {
    const cell = heap.pop();
    if (closed[cell]) continue;
    if (cell === goal) return { cells: walkBack(came, goal), cost: cost[goal] };
    closed[cell] = 1;
    const x = cell % width;
    const y = Math.floor(cell / width);
    for (const [dx, dy, step] of NEIGHBOURS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      if (flags[next] || closed[next] || !canStep(grid, cell, next)) continue;
      if (dx !== 0 && dy !== 0 && [y * width + nx, ny * width + x].some((side) => flags[side] || !canStep(grid, cell, side))) continue;
      const through = cost[cell] + step * (1 + extra[next]) + REEF_COST * reefOnStep(grid, cell, next);
      if (through >= cost[next]) continue;
      cost[next] = through;
      came[next] = cell;
      const ax = Math.abs(nx - gx);
      const ay = Math.abs(ny - gy);
      heap.push(next, through + Math.max(ax, ay) + (Math.SQRT2 - 1) * Math.min(ax, ay));
    }
  }
  return null;
}

function walkBack(came: Int32Array, goal: number): number[] {
  const path = [goal];
  for (let cell = came[goal]; cell !== -1; cell = came[cell]) path.push(cell);
  return path.reverse();
}

/** The cells a straight leg between two cell centres crosses. */
function legCells(grid: Grid, a: number, b: number): number[] {
  const centre = (cell: number): [number, number] => [(cell % grid.width) + 0.5, Math.floor(cell / grid.width) + 0.5];
  const cells: number[] = [];
  forCellsOnLine(grid, centre(a), centre(b), (cell) => {
    if (cells[cells.length - 1] !== cell) cells.push(cell);
  });
  return cells;
}

/**
 * Drops corners where a straight leg to a later cell crosses nothing blocked and nothing costlier than the worst cell
 * the path itself crossed after the first (a leg out of a margin starts in it whichever way it goes), and no more reef than the path did, so the route keeps its margins and narrow-pass line but loses the grid's zigzag.
 */
function pullStraight(grid: Grid, path: number[]): number[] {
  const kept = [path[0]];
  let anchor = 0;
  while (anchor < path.length - 1) {
    let reach = anchor + 1;
    let worst = grid.extra[path[anchor + 1]];
    let pathReef = grid.reef[path[anchor]] + reefOnStep(grid, path[anchor], path[anchor + 1]);
    for (let next = anchor + 2; next < path.length; next += 1) {
      worst = Math.max(worst, grid.extra[path[next]]);
      pathReef += reefOnStep(grid, path[next - 1], path[next]);
      const cells = legCells(grid, path[anchor], path[next]);
      let legReef = 0;
      const clear = cells.every((cell, index) => {
        legReef += grid.reef[cell];
        if (index > 0 && !canStep(grid, cells[index - 1], cell)) return false;
        return !grid.flags[cell] && (cell === path[anchor] || grid.extra[cell] <= worst + 1e-6) && legReef <= pathReef + 1e-3;
      });
      if (clear) reach = next;
      else if (next - reach > PULL_LOOKAHEAD) break;
    }
    kept.push(path[reach]);
    anchor = reach;
  }
  return kept;
}

/**
 * The path as points, from one end to the other: pulled straight, but along the traced line itself through a cut, which
 * is narrower than a cell. From where the path first meets a cut to where it last leaves it, the line stands for it.
 */
function routePoints(grid: Grid, path: number[], from: LatLon, to: LatLon, gaps: readonly RouteGap[], islands: readonly RimRing[]): [number, number][] {
  const start: [number, number] = [from.lat, from.lon];
  const goal: [number, number] = [to.lat, to.lon];
  const end = path.length - 1;
  // Where a path cell puts the boat: the ends are where they are, not at their cells' centres.
  const at = (index: number) => (index === 0 ? start : index === end ? goal : cellLatLon(grid, path[index]));
  const landM = (a: [number, number], b: [number, number]) => {
    const point = { lat: a[0], lon: a[1] };
    const km = distanceKm(point, { lat: b[0], lon: b[1] });
    return landShare(point, b, ringsWithin(grid, point, km, islands), SHORE_STEP_M) * km * 1000;
  };
  const points: [number, number][] = [start];
  const pull = (first: number, last: number) => {
    const kept = pullStraight(grid, path.slice(first, last + 1)).map((cell) => cellLatLon(grid, cell));
    points.push(...kept.slice(first === 0 ? 1 : 0, last === end ? -1 : undefined));
  };
  let open = 0;
  for (let first = 0; first <= end; first += 1) {
    const cut = grid.cutOf.get(path[first]);
    const line = cut && gaps[cut - 1].line;
    if (!line) continue;
    const last = path.findLastIndex((cell) => grid.cutOf.get(cell) === cut);
    // Over land the line alone keeps to the water, so there it is followed however short the way along it.
    if (last - first + 1 < CUT_RUN_CELLS && !path.slice(first, last + 1).some((cell) => grid.way[cell] & WAY_LAND)) continue;
    if (first > open) pull(open, first - 1);
    const onto = footOnLine(line, at(first));
    const off = footOnLine(line, at(last));
    const way = Math.sign(off.along - onto.along);
    // Straight across from the cell beside the cut, where that saves going back along the line to its first cell.
    const across = (index: number, foot: LineFoot, side: number) => {
      if (index < 0 || index > end) return foot;
      const beside = footOnLine(line, at(index));
      const saves = (beside.along - foot.along) * way * side > 0 && (off.along - beside.along) * way >= 0 && (beside.along - onto.along) * way >= 0;
      return saves && landM(at(index), beside.point) === 0 ? beside : foot;
    };
    const joined = across(first - 1, onto, 1);
    const left = across(last + 1, off, -1);
    // Two short cuts that pass each other leave nothing of the line: the cells' own stretch of it stands then.
    const stretch = (left.along - joined.along) * way >= 0 ? lineBetween(line, joined, left) : lineBetween(line, onto, off);
    // From the cell beside the cut to the line by the cut's own cell, as the path goes, where straight to it clips land.
    const corner = (index: number, cutIndex: number, foot: [number, number]) => {
      if (index < 0 || index > end) return [];
      const straight = landM(at(index), foot);
      return straight > 0 && landM(at(index), at(cutIndex)) + landM(at(cutIndex), foot) < straight ? [at(cutIndex)] : [];
    };
    points.push(...corner(first - 1, first, stretch[0]), ...stretch, ...corner(last + 1, last, stretch[stretch.length - 1]));
    open = last + 1;
    first = last;
  }
  if (open <= end) pull(open, end);
  points.push(goal);
  // An end on the line is its own foot on it.
  return points.filter((point, index) => index === 0 || index === points.length - 1 || !samePoint(point, points[index - 1]) && !samePoint(point, goal));
}

/** Within about a metre. */
const samePoint = (a: readonly [number, number], b: readonly [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-5;

/** A point on a line, and how far along it lies: the segment's index plus the share of it. */
type LineFoot = { along: number; point: [number, number] };

/** The stretch of a line from one point on it to another, in that direction. */
/**
 * A route by a cut, with the stretch at either end drawn straight where that is clear and saves at least STRAIGHT_SAVES_M.
 * The grid knows the reef and land beside a cut by the cell only, and goes round what the straight leg does not touch.
 */
function straightEnds(grid: Grid, points: [number, number][], shapes: RouteShapes): [number, number][] {
  const lines = shapes.gaps.filter((gap) => gap.line);
  const inside = ([lat, lon]: [number, number], [ring, ...pools]: readonly RimRing[]) => pointInRing(lat, lon, ring) && !pools.some((pool) => pointInRing(lat, lon, pool));
  const inCut = (at: [number, number]) =>
    lines.some(({ line, widthM }) => {
      const [lat, lon] = footOnLine(line!, at).point;
      return distanceKm({ lat: at[0], lon: at[1] }, { lat, lon }) * 1000 <= widthM / 2;
    });
  // Clear: no land on the leg, and off the cut no outline crossed, nor land or reef within STRAIGHT_CLEAR_M to its sides.
  const clear = (a: [number, number], b: [number, number]) => {
    const middle = { lat: (a[0] + b[0]) / 2, lon: (a[1] + b[1]) / 2 };
    const km = distanceKm({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });
    const near = (rings: readonly RimRing[]) => ringsWithin(grid, middle, km / 2 + STRAIGHT_CLEAR_M / 1000, rings);
    const islands = near(shapes.islands ?? []);
    if (landShare({ lat: a[0], lon: a[1] }, b, islands, SHORE_STEP_M) > 0) return false;
    const shapesNear = [...islands.map((ring) => [ring]), ...shapes.blockers.map(({ rings }) => rings), ...(shapes.reefs ?? [])].filter((rings) => near(rings.slice(0, 1)).length > 0);
    const rims = near(shapes.rims);
    const [north, east] = [(b[0] - a[0]) * KM_PER_DEG_LAT, (b[1] - a[1]) * grid.kmPerDegLon];
    const side = STRAIGHT_CLEAR_M / 1000 / km;
    const steps = Math.ceil((km * 1000) / STRAIGHT_STEP_M);
    let last = rims.map((ring) => inside(a, [ring]));
    for (let step = 0; step <= steps; step += 1) {
      const at: [number, number] = [a[0] + ((b[0] - a[0]) * step) / steps, a[1] + ((b[1] - a[1]) * step) / steps];
      const now = rims.map((ring) => inside(at, [ring]));
      const crossed = now.some((value, index) => value !== last[index]);
      last = now;
      if (inCut(at)) continue;
      if (crossed) return false;
      for (const sideways of [0, -side, side]) {
        const beside: [number, number] = [at[0] + (east * sideways) / KM_PER_DEG_LAT, at[1] - (north * sideways) / grid.kmPerDegLon];
        if (shapesNear.some((rings) => inside(beside, rings))) return false;
      }
    }
    return true;
  };
  const fromStart = (way: [number, number][]) => {
    for (let index = way.length - 1; index > 1; index -= 1) {
      const directKm = polylineKm([way[0], way[index]]);
      if (directKm > STRAIGHT_REACH_KM || (polylineKm(way.slice(0, index + 1)) - directKm) * 1000 < STRAIGHT_SAVES_M) continue;
      if (clear(way[0], way[index])) return [way[0], ...way.slice(index)];
    }
    return way;
  };
  const first = fromStart(points);
  const back = [...first].reverse();
  const second = fromStart(back);
  return second === back ? first : [...second].reverse();
}

function lineBetween(line: NonNullable<RouteGap["line"]>, a: LineFoot, b: LineFoot): [number, number][] {
  const forward = a.along <= b.along;
  const [low, high] = forward ? [a, b] : [b, a];
  const middle = line.filter((_, index) => index > low.along && index < high.along).map(([lat, lon]): [number, number] => [lat, lon]);
  return [a.point, ...(forward ? middle : middle.reverse()), b.point];
}

/** The point of a line nearest `point`. */
function footOnLine(line: NonNullable<RouteGap["line"]>, [lat, lon]: [number, number]): LineFoot {
  const scale = Math.cos((lat * Math.PI) / 180);
  let best = { km: Infinity, along: 0, point: [line[0][0], line[0][1]] as [number, number] };
  for (let index = 0; index + 1 < line.length; index += 1) {
    const [lat1, lon1] = line[index];
    const north = line[index + 1][0] - lat1;
    const east = (line[index + 1][1] - lon1) * scale;
    const lengthSq = north * north + east * east;
    const share = lengthSq === 0 ? 0 : Math.min(1, Math.max(0, ((lat - lat1) * north + (lon - lon1) * scale * east) / lengthSq));
    const point: [number, number] = [lat1 + north * share, lon1 + (line[index + 1][1] - lon1) * share];
    const km = distanceKm({ lat, lon }, { lat: point[0], lon: point[1] });
    if (km < best.km) best = { km, along: index + share, point };
  }
  return best;
}

/** The gaps whose opened outline cells the path steps through, in order, each where the path crosses the outline. */
function gapsOnPath(grid: Grid, path: readonly number[], gaps: readonly RouteGap[]): RouteGap[] {
  const used: RouteGap[] = [];
  let last: RouteGap | undefined;
  for (const cell of path) {
    const gap = gaps[grid.gapOf[cell] - 1];
    if (!gap || gap === last) continue;
    last = gap;
    const [lat, lon] = cellLatLon(grid, cell);
    const atRim = gap.rim && distanceKm({ lat, lon }, gap.rim) < distanceKm({ lat, lon }, gap);
    used.push(gap.rim && atRim ? { ...gap, lat: gap.rim.lat, lon: gap.rim.lon, widthM: gap.rim.widthM ?? gap.widthM } : gap);
  }
  return used;
}

class MinHeap {
  private cells: number[] = [];
  private keys: number[] = [];
  get size() {
    return this.cells.length;
  }
  push(cell: number, key: number) {
    let index = this.cells.length;
    this.cells.push(cell);
    this.keys.push(key);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.keys[parent] <= key) break;
      this.cells[index] = this.cells[parent];
      this.keys[index] = this.keys[parent];
      index = parent;
    }
    this.cells[index] = cell;
    this.keys[index] = key;
  }
  pop(): number {
    const top = this.cells[0];
    const lastCell = this.cells.pop() as number;
    const lastKey = this.keys.pop() as number;
    const size = this.cells.length;
    if (size > 0) {
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        if (left >= size) break;
        const right = left + 1;
        const child = right < size && this.keys[right] < this.keys[left] ? right : left;
        if (this.keys[child] >= lastKey) break;
        this.cells[index] = this.cells[child];
        this.keys[index] = this.keys[child];
        index = child;
      }
      this.cells[index] = lastCell;
      this.keys[index] = lastKey;
    }
    return top;
  }
}
