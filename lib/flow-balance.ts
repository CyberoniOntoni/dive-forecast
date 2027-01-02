/**
 * Makes an atoll's raster one body of moving water (lib/flow-raster.ts draws it from separate parts: the sea's current,
 * the lagoon model, each channel's fan and jet). Each channel and open stretch carries the water its solved lagoon gives
 * it (lib/basin.ts), nothing runs through reef or land, and what flows into a cell flows out of it, but for the tide
 * lifting the lagoon. Of all flows that do so this is the one nearest the drawn one: a pressure p is solved for on the
 * grid, and the water each pair of cells exchanges is corrected by its difference between them (the projection step of a
 * fluid solver).
 *
 * The same steps in the same order run in the Android app (domain/FlowBalance.kt), so only + - * / and sqrt are used.
 */
import type { FlowRim } from "./flow-wire";
import { KIND_LAGOON, KIND_LAND, KIND_SEA, type FlowBeside, type FlowChannel, type FlowRaster } from "./flow-raster";

const KM_PER_DEG_LAT = 110.57;
const KNOTS_PER_MS = 1.94384;
/** How deep the moving water is taken to be: the lagoons' typical floor, and as much of the open sea as passes the reef, metres. */
export const LAGOON_DEPTH_M = 40;
export const SEA_DEPTH_M = 60;
/** A cell side on the outline belongs to the opening whose edge is nearest, up to this far, km. */
const MOUTH_REACH_KM = 0.4;
/** An opening with no such side takes the nearest ones up to this far from its edge, km. */
const FAR_MOUTH_KM = 1.5;
/** The water this near an opening's mouth is as deep as the opening, km. */
const MOUTH_DEPTH_KM = 0.35;
const MOUTH_DEPTH_RANGE_M: readonly [number, number] = [8, 80];
/** Over this much of the raster's own edge, km, the sea goes over into the current the open-sea raster beyond draws. */
const EDGE_KM = 2;
/** The fastest a cell is drawn, knots. Only single cells pass it, where water squeezes round a corner or out of a pool. */
const TOP_KNOTS = 6;
/** Pools holding less of a surplus than this are left to it, m³/s. */
const POOL_MIN_M3S = 5;

/**
 * What divers meet in a pass over the mean speed of its whole section, which is what the lagoon's solution gives: the
 * core runs faster than the edges and the floor, and over a thila faster again. Set so that a channel draws in the class
 * of its band (CHANNEL_BANDS_MS, lib/forecast.ts). Kandooma Thila on 22 Sep 2026 ran 2.7 and 3.5 kn where the
 * section's mean was about 0.6: 4.5 to 6.
 */
export const SECTION_TO_CORE = 3.65;
/** Sub-cells a side of a cell in FlowRaster.shore. */
const SPLIT = 4;
/** The core spreads out to the water's mean speed over the channel's width from its gap, within these, km. */
const CORE_KM: readonly [number, number] = [0.6, 1.5];

type Opening = { lat: number; lon: number; halfKm: number; inflowM3s: number; areaM2: number };
/** The way into the lagoon through a mouth, a unit vector, and the mouth's width across it, metres. */
type Way = { north: number; east: number; lengthM: number };
/** A straight mouth's width is at least 0.71 of its sides' length, however it lies on the grid; one below this turns a corner. */
const STRAIGHT_SHARE = 0.65;

/** How much of a cell's north (or east) side is open water on both sides of it, 0 to 1 (FlowRaster.shore). */
export function openShare(raster: FlowRaster, cell: number, northward: boolean): number {
  const { shore } = raster;
  if (!shore) return 1;
  const here = shore[cell];
  const there = shore[cell + (northward ? raster.columns : 1)];
  if (here === 0 && there === 0) return 1;
  let open = 0;
  for (let at = 0; at < SPLIT; at += 1) {
    // The last row of this cell's sub-cells against the first of the next, or the last column against the first.
    const mine = northward ? (SPLIT - 1) * SPLIT + at : at * SPLIT + SPLIT - 1;
    const theirs = northward ? at : at * SPLIT;
    if ((here & (1 << mine)) === 0 && (there & (1 << theirs)) === 0) open += 1;
  }
  return open / SPLIT;
}

/** One cell side on the outline between a sea and a lagoon cell. `inward` is 1 where north or east of it is the lagoon. */
type Mouth = { northward: boolean; at: number; inward: number; lengthM: number; opening: number };

/**
 * Balances the raster in place: water crosses the outline (a side between a sea and a lagoon cell) only at an opening,
 * a channel with a section (areaM2) or a stretch of open rim. Does nothing when none of them reaches it. A generator:
 * it stops every few milliseconds of work, so a page can draw and answer taps in between (lib/flow-layer.ts).
 * A neighbouring atoll in the sea margin (FlowRaster.neighbour) takes water in and lets it out at its own openings
 * (`beside`), whose sides the sea shares with it. Returns the depth it took each cell's water to have, metres.
 */
export function* balanceFlow(raster: FlowRaster, channels: readonly FlowChannel[], rim: readonly FlowRim[], beside: FlowBeside = {}): Generator<void, Float64Array | null> {
  const { rows, columns, kind, south, west, stepLat, stepLon } = raster;
  const size = rows * columns;
  const kmLon = (stepLat / stepLon) * KM_PER_DEG_LAT; // Cells are square on the ground.
  const cellM = stepLat * KM_PER_DEG_LAT * 1000;
  const openingsOf = (list: readonly FlowChannel[], stretches: readonly FlowRim[]): Opening[] => [
    ...list.flatMap((channel): Opening[] =>
      channel.areaM2 == null
        ? []
        : [{ lat: channel.lat, lon: channel.lon, halfKm: channel.widthKm / 2, areaM2: channel.areaM2, inflowM3s: ((channel.inward ? 1 : -1) * channel.knots * channel.areaM2) / KNOTS_PER_MS }],
    ),
    ...stretches.map((stretch): Opening => ({
      lat: stretch.lat,
      lon: stretch.lon,
      halfKm: stretch.lengthM / 2000,
      areaM2: stretch.lengthM * stretch.depthM,
      inflowM3s: (stretch.knots * stretch.lengthM * stretch.depthM) / KNOTS_PER_MS,
    })),
  ];
  const own = openingsOf(channels, rim);
  const found = findMouths(raster, own, kmLon, cellM, false);
  if (found.mouths.length === 0) return null;
  // Only those on the raster: one past its edge would take the nearest side it finds here.
  const onRaster = ({ lat, lon }: Opening) => lat >= south && lat <= raster.north && lon >= west && lon <= raster.east;
  const theirs = raster.neighbour ? openingsOf(beside.channels ?? [], beside.rim ?? []).filter(onRaster) : [];
  const other = findMouths(raster, theirs, kmLon, cellM, true);
  // The cells either side of the atoll's own mouths, which carry what the balance gives them.
  raster.mouth = new Uint8Array(size);
  for (const { northward, at } of found.mouths) {
    raster.mouth[at] = 1;
    raster.mouth[at + (northward ? columns : 1)] = 1;
  }
  if (other.mouths.length > 0) {
    // The cells round their mouths, about a cell and a half: the water there is not turned off their outline.
    const pass = new Uint8Array(size);
    for (const { northward, at } of other.mouths) {
      for (const cell of [at, at + (northward ? columns : 1)]) {
        const row = Math.floor(cell / columns);
        const column = cell % columns;
        for (let r = Math.max(0, row - 1); r <= Math.min(rows - 1, row + 1); r += 1) {
          for (let c = Math.max(0, column - 1); c <= Math.min(columns - 1, column + 1); c += 1) pass[r * columns + c] = 1;
        }
      }
    }
    raster.neighbourPass = pass;
  }
  const openings = [...own, ...theirs];
  const mouths = [...found.mouths, ...other.mouths.map((mouth) => ({ ...mouth, opening: mouth.opening + own.length }))];
  const lengths = [...found.lengths, ...other.lengths];
  const widths = [...found.widths, ...other.widths];
  const ways = [...found.ways, ...other.ways];
  yield;

  const depth = new Float64Array(size);
  for (let cell = 0; cell < size; cell += 1) depth[cell] = kind[cell] === KIND_LAGOON ? LAGOON_DEPTH_M : SEA_DEPTH_M;
  const reachCells = Math.ceil((MOUTH_DEPTH_KM * 1000) / cellM);
  for (const mouth of mouths) {
    const { areaM2 } = openings[mouth.opening];
    const deep = Math.min(MOUTH_DEPTH_RANGE_M[1], Math.max(MOUTH_DEPTH_RANGE_M[0], areaM2 / widths[mouth.opening]));
    const row = Math.floor(mouth.at / columns);
    const column = mouth.at % columns;
    for (let r = Math.max(0, row - reachCells); r <= Math.min(rows - 1, row + reachCells); r += 1) {
      for (let c = Math.max(0, column - reachCells); c <= Math.min(columns - 1, column + reachCells); c += 1) {
        if ((r - row) * (r - row) + (c - column) * (c - column) <= reachCells * reachCells) depth[r * columns + c] = deep;
      }
    }
  }

  // Water through each cell's north and east side, m³/s, and how readily pressure moves it (0: closed).
  const fluxNorth = new Float64Array(size);
  const fluxEast = new Float64Array(size);
  const easeNorth = new Float64Array(size);
  const easeEast = new Float64Array(size);
  // A side partly covered by reef or an island passes that much less water: its depth times its open share.
  const sideDepth = (a: number, b: number) => ((2 * depth[a] * depth[b]) / (depth[a] + depth[b])) * openShare(raster, a, b - a === columns);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const cell = row * columns + column;
      if (kind[cell] === KIND_LAND) continue;
      if (row + 1 < rows && kind[cell + columns] === kind[cell]) {
        easeNorth[cell] = sideDepth(cell, cell + columns);
        fluxNorth[cell] = (easeNorth[cell] * cellM * (raster.vNorth[cell] + raster.vNorth[cell + columns])) / 2 / KNOTS_PER_MS;
      }
      if (column + 1 < columns && kind[cell + 1] === kind[cell]) {
        easeEast[cell] = sideDepth(cell, cell + 1);
        fluxEast[cell] = (easeEast[cell] * cellM * (raster.vEast[cell] + raster.vEast[cell + 1])) / 2 / KNOTS_PER_MS;
      }
    }
  }
  let inflow = 0;
  const counted = openings.map(() => false);
  for (const { northward, at, inward, lengthM, opening } of mouths) {
    // The outline runs in steps along the grid: water going straight through a slanted mouth crosses each side by how
    // much it faces that way. Shared out evenly, every step turned the water its own way.
    const way = ways[opening];
    const facing = way ? inward * (northward ? way.north : way.east) : 1;
    const share = (openings[opening].inflowM3s * lengthM * facing) / (way ? way.lengthM : lengths[opening]);
    (northward ? fluxNorth : fluxEast)[at] += inward * share;
    if (!counted[opening] && opening < own.length) inflow += openings[opening].inflowM3s;
    counted[opening] = true;
  }

  // What each cell still has to take in: the tide's lift of the lagoon less what the drawn flow brings it.
  let lagoonCells = 0;
  for (let cell = 0; cell < size; cell += 1) if (kind[cell] === KIND_LAGOON) lagoonCells += 1;
  const lift = inflow / lagoonCells;
  const need = new Float64Array(size);
  for (let cell = 0; cell < size; cell += 1) {
    if (kind[cell] === KIND_LAGOON) need[cell] += lift;
    need[cell] += fluxNorth[cell] + fluxEast[cell];
    if (cell + columns < size) need[cell + columns] -= fluxNorth[cell];
    if ((cell + 1) % columns !== 0) need[cell + 1] -= fluxEast[cell];
  }
  // What a neighbour takes in or lets out is its own lagoon's.
  for (let cell = 0; cell < size; cell += 1) if (kind[cell] === KIND_LAND) need[cell] = 0;
  // The raster's edge is open sea: water comes and goes there.
  const open = new Float64Array(size);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const cell = row * columns + column;
      if (kind[cell] !== KIND_SEA) continue;
      if (row === 0 || row === rows - 1 || column === 0 || column === columns - 1) open[cell] = 2 * SEA_DEPTH_M;
    }
  }
  yield;
  drainPools(kind, rows, columns, easeNorth, easeEast, open, need, fluxNorth, fluxEast, raster.mouth);
  yield;
  const pressure = yield* solvePressure({ rows, columns, easeNorth, easeEast, open }, need);

  const speed = (flux: number, sideM: number) => (flux * KNOTS_PER_MS) / (sideM * cellM);
  const north = new Float64Array(size);
  const east = new Float64Array(size);
  const isMouthNorth = new Uint8Array(size);
  const isMouthEast = new Uint8Array(size);
  for (const { northward, at } of mouths) (northward ? isMouthNorth : isMouthEast)[at] = 1;
  for (let cell = 0; cell < size; cell += 1) {
    if (easeNorth[cell] > 0) north[cell] = speed(fluxNorth[cell] + easeNorth[cell] * (pressure[cell] - pressure[cell + columns]), easeNorth[cell]);
    else if (isMouthNorth[cell]) north[cell] = speed(fluxNorth[cell], sideDepth(cell, cell + columns));
    if (easeEast[cell] > 0) east[cell] = speed(fluxEast[cell] + easeEast[cell] * (pressure[cell] - pressure[cell + 1]), easeEast[cell]);
    else if (isMouthEast[cell]) east[cell] = speed(fluxEast[cell], sideDepth(cell, cell + 1));
  }
  // A cell runs at the mean of its sides, each by how much of it is open.
  for (let cell = 0; cell < size; cell += 1) {
    if (kind[cell] === KIND_LAND) continue;
    const below = cell - columns;
    const left = cell % columns === 0 ? -1 : cell - 1;
    const northOpen = easeNorth[cell] > 0 || isMouthNorth[cell] === 1;
    const southOpen = below >= 0 && (easeNorth[below] > 0 || isMouthNorth[below] === 1);
    const eastOpen = easeEast[cell] > 0 || isMouthEast[cell] === 1;
    const westOpen = left >= 0 && (easeEast[left] > 0 || isMouthEast[left] === 1);
    const row = Math.floor(cell / columns);
    const column = cell % columns;
    const inFromEdge = ((Math.min(row, rows - 1 - row, column, columns - 1 - column) + 0.5) * cellM) / 1000 / EDGE_KM;
    const share = kind[cell] === KIND_SEA && inFromEdge < 1 ? inFromEdge : 1;
    const shareN = northOpen ? openShare(raster, cell, true) : 0;
    const shareS = southOpen ? openShare(raster, below, true) : 0;
    const shareE = eastOpen ? openShare(raster, cell, false) : 0;
    const shareW = westOpen ? openShare(raster, left, false) : 0;
    const vNorth = shareN + shareS > 0 ? (north[cell] * shareN + (below >= 0 ? north[below] * shareS : 0)) / (shareN + shareS) : 0;
    const vEast = shareE + shareW > 0 ? (east[cell] * shareE + (left >= 0 ? east[left] * shareW : 0)) / (shareE + shareW) : 0;
    raster.vNorth[cell] = vNorth * share + raster.vNorth[cell] * (1 - share);
    raster.vEast[cell] = vEast * share + raster.vEast[cell] * (1 - share);
    const fast = Math.sqrt(raster.vNorth[cell] * raster.vNorth[cell] + raster.vEast[cell] * raster.vEast[cell]) / TOP_KNOTS;
    if (fast > 1) {
      raster.vNorth[cell] /= fast;
      raster.vEast[cell] /= fast;
    }
  }

  return depth;

  function findMouths(of: FlowRaster, list: readonly Opening[], lonKm: number, sideM: number, neighbours: boolean): { mouths: Mouth[]; lengths: number[]; widths: number[]; ways: (Way | null)[] } {
    const sides: Mouth[] = [];
    const places: { lat: number; lon: number }[] = [];
    const awayKm = (opening: Opening, { lat, lon }: { lat: number; lon: number }) => {
      const dy = (opening.lat - lat) * KM_PER_DEG_LAT;
      const dx = (opening.lon - lon) * lonKm;
      return Math.sqrt(dx * dx + dy * dy) - opening.halfKm;
    };
    const add = (cell: number, other: number, northward: boolean) => {
      // A neighbour's sides are the sea's with its cells, taken as its lagoon.
      const kindOf = (at: number) => (neighbours && of.neighbour?.[at] === 1 ? KIND_LAGOON : neighbours && of.kind[at] !== KIND_SEA ? KIND_LAND : of.kind[at]);
      const a = kindOf(cell);
      const b = kindOf(other);
      if (a === b || a === KIND_LAND || b === KIND_LAND) return;
      const openM = sideM * openShare(of, cell, northward);
      if (openM === 0) return;
      const place = {
        lat: south + (Math.floor(cell / columns) + (northward ? 1 : 0.5)) * stepLat,
        lon: west + ((cell % columns) + (northward ? 0.5 : 1)) * stepLon,
      };
      let best = -1;
      let bestKm = MOUTH_REACH_KM;
      list.forEach((opening, index) => {
        const km = awayKm(opening, place);
        if (km < bestKm) {
          best = index;
          bestKm = km;
        }
      });
      sides.push({ northward, at: cell, inward: b === KIND_LAGOON ? 1 : -1, lengthM: openM, opening: best });
      places.push(place);
    };
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const cell = row * columns + column;
        if (row + 1 < rows) add(cell, cell + columns, true);
        if (column + 1 < columns) add(cell, cell + 1, false);
      }
    }
    // An opening left with no side (its traced middle lies off the outline, or its neighbours are nearer to every side)
    // takes the nearest ones, as many as it is wide, from no neighbour more than half of what that had: its water has to
    // cross somewhere, or the lagoon would gain or lose what the solution never gave it.
    const had = list.map((_, index) => sides.filter(({ opening }) => opening === index).length);
    const left = [...had];
    list.forEach((opening, index) => {
      if (had[index] > 0) return;
      const near = places
        .map((place, side) => ({ side, km: awayKm(opening, place) }))
        .filter(({ km }) => km < FAR_MOUTH_KM)
        .sort((a, b) => a.km - b.km || a.side - b.side);
      const wanted = Math.max(1, Math.round((2000 * opening.halfKm) / sideM));
      let taken = 0;
      for (const { side } of near) {
        if (taken >= wanted) break;
        const owner = sides[side].opening;
        if (owner >= 0 && (had[owner] === 0 || 2 * (left[owner] - 1) < had[owner])) continue;
        if (owner >= 0) left[owner] -= 1;
        sides[side].opening = index;
        taken += 1;
      }
      // Nothing to spare: it shares the nearest side.
      if (taken === 0 && near.length > 0) sides.push({ ...sides[near[0].side], opening: index });
    });
    const found = sides.filter(({ opening }) => opening >= 0);
    const sums = list.map(() => 0);
    const northSums = list.map(() => 0);
    const eastSums = list.map(() => 0);
    for (const { northward, inward, lengthM, opening } of found) {
      (northward ? northSums : eastSums)[opening] += inward * lengthM;
      sums[opening] += lengthM;
    }
    // The sides follow the grid, so on a slant they add up to more than the mouth is wide; their sum as a vector is its
    // width. Round a corner that sum falls short, but no straight mouth's sides are more than √2 times it.
    const widths = sums.map((sum, index) => Math.max(sum / Math.SQRT2, Math.sqrt(northSums[index] * northSums[index] + eastSums[index] * eastSums[index])));
    // The way in, square to the mouth as a whole. None where its sides face round a corner: there each takes its even share.
    const ways = sums.map((sum, index): Way | null => {
      const lengthM = Math.sqrt(northSums[index] * northSums[index] + eastSums[index] * eastSums[index]);
      return lengthM > STRAIGHT_SHARE * sum ? { north: northSums[index] / lengthM, east: eastSums[index] / lengthM, lengthM } : null;
    });
    return { mouths: found, lengths: sums, widths, ways };
  }
}

/**
 * Water shut in by the raster's reefs, though not by the real ones (a pass too narrow for a 200 m cell behind its
 * mouth), must still go where it was going: what a pool has over or short is taken from it at its cell nearest the main
 * water, and handed on there. Without it no flow could balance. The current drawn in a pond, a pool with no mouth of its
 * own, is left out. The main water is the largest lagoon pool, and for the sea the part that reaches the raster's edge.
 */
function drainPools(
  kind: Uint8Array,
  rows: number,
  columns: number,
  easeNorth: Float64Array,
  easeEast: Float64Array,
  open: Float64Array,
  need: Float64Array,
  fluxNorth: Float64Array,
  fluxEast: Float64Array,
  mouth: Uint8Array,
): void {
  const size = rows * columns;
  const pool = new Int32Array(size).fill(-1);
  const pools: { cells: number[]; kind: number; surplus: number; open: boolean }[] = [];
  const queue = new Int32Array(size);
  for (let start = 0; start < size; start += 1) {
    if (kind[start] === KIND_LAND || pool[start] >= 0) continue;
    const id = pools.length;
    const cells: number[] = [];
    let surplus = 0;
    let atEdge = false;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    pool[start] = id;
    const visit = (next: number, ease: number) => {
      if (!(ease > 0) || pool[next] >= 0) return;
      pool[next] = id;
      queue[tail++] = next;
    };
    while (head < tail) {
      const cell = queue[head++];
      cells.push(cell);
      surplus -= need[cell];
      if (open[cell] > 0) atEdge = true;
      if (cell + columns < size) visit(cell + columns, easeNorth[cell]);
      if (cell >= columns) visit(cell - columns, easeNorth[cell - columns]);
      if ((cell + 1) % columns !== 0) visit(cell + 1, easeEast[cell]);
      if (cell % columns !== 0) visit(cell - 1, easeEast[cell - 1]);
    }
    pools.push({ cells, kind: kind[start], surplus, open: atEdge });
  }
  let main = -1;
  pools.forEach((item, id) => {
    if (item.kind === KIND_LAGOON && (main < 0 || item.cells.length > pools[main].cells.length)) main = id;
  });
  const from = new Int32Array(size);
  const seen = new Int32Array(size).fill(-1);
  pools.forEach((item, id) => {
    if (id === main || item.open) return;
    // Nothing drives the water of a pond with no opening of its own: a current drawn over it could only go round and round.
    for (const cell of item.cells.some((each) => mouth[each] === 1) ? [] : item.cells) {
      if (easeNorth[cell] > 0) {
        need[cell] -= fluxNorth[cell];
        need[cell + columns] += fluxNorth[cell];
        fluxNorth[cell] = 0;
      }
      if (easeEast[cell] > 0) {
        need[cell] -= fluxEast[cell];
        need[cell + 1] += fluxEast[cell];
        fluxEast[cell] = 0;
      }
    }
    const isMain = (cell: number) => (item.kind === KIND_LAGOON ? pool[cell] === main : pool[cell] >= 0 && pools[pool[cell]].open);
    if (Math.abs(item.surplus) >= POOL_MIN_M3S) {
      // Out from the pool over whatever is in the way, to the first cell of the main water.
      let head = 0;
      let tail = 0;
      for (const cell of item.cells) {
        seen[cell] = id;
        from[cell] = cell;
        queue[tail++] = cell;
      }
      let reached = -1;
      const visit = (next: number, origin: number) => {
        if (reached >= 0 || seen[next] === id) return;
        seen[next] = id;
        from[next] = origin;
        queue[tail++] = next;
        if (isMain(next)) reached = next;
      };
      while (head < tail && reached < 0) {
        const cell = queue[head++];
        if (cell + columns < size) visit(cell + columns, from[cell]);
        if (cell >= columns) visit(cell - columns, from[cell]);
        if ((cell + 1) % columns !== 0) visit(cell + 1, from[cell]);
        if (cell % columns !== 0) visit(cell - 1, from[cell]);
      }
      if (reached >= 0) {
        need[from[reached]] += item.surplus;
        need[reached] -= item.surplus;
        return;
      }
    }
    // Too little to hand on, or nowhere to: spread over the pool.
    for (const cell of item.cells) need[cell] += item.surplus / item.cells.length;
  });
  if (main >= 0) {
    // The lagoon's own sum is nothing but rounding now; a closed pool's must be nothing.
    let sum = 0;
    for (const cell of pools[main].cells) sum += need[cell];
    for (const cell of pools[main].cells) need[cell] -= sum / pools[main].cells.length;
  }
}

/** A solved channel's mean is taken as at least this, knots, when a report's band is drawn over it. */
const STILL_KNOTS = 0.05;

/**
 * Draws the core of each solved channel at what divers meet there: the balanced water in and by the gap runs
 * SECTION_TO_CORE times faster, fading to its mean speed away from it, and never faster than the channel's own core, so
 * the current along the reef outside is left as it is. The way it runs does not change. A channel whose forecast a
 * report has moved to another band (coreKnots) is drawn at that band's speed instead, slower too, but only the water
 * that runs along the gap: what runs past it along the reef is not the channel's (alongGap). Where two channels
 * reach a cell, the one it is deeper in draws it.
 */
export function showCores(raster: FlowRaster, channels: readonly FlowChannel[]): void {
  const { rows, columns, kind, south, west, stepLat, stepLon } = raster;
  const kmLon = (stepLat / stepLon) * KM_PER_DEG_LAT;
  const owner: (FlowChannel | undefined)[] = new Array(rows * columns);
  const core = new Float64Array(rows * columns);
  const depth = new Float64Array(rows * columns);
  for (const channel of channels) {
    if (channel.areaM2 == null) continue;
    const fadeKm = Math.min(CORE_KM[1], Math.max(CORE_KM[0], channel.widthKm));
    const reachKm = channel.widthKm / 2 + fadeKm;
    const coreKnots = channel.coreKnots ?? SECTION_TO_CORE * channel.knots;
    const firstRow = Math.max(0, Math.floor((channel.lat - reachKm / KM_PER_DEG_LAT - south) / stepLat));
    const lastRow = Math.min(rows - 1, Math.floor((channel.lat + reachKm / KM_PER_DEG_LAT - south) / stepLat));
    const firstColumn = Math.max(0, Math.floor((channel.lon - reachKm / kmLon - west) / stepLon));
    const lastColumn = Math.min(columns - 1, Math.floor((channel.lon + reachKm / kmLon - west) / stepLon));
    for (let row = firstRow; row <= lastRow; row += 1) {
      for (let column = firstColumn; column <= lastColumn; column += 1) {
        const cell = row * columns + column;
        if (kind[cell] === KIND_LAND) continue;
        const dy = (south + (row + 0.5) * stepLat - channel.lat) * KM_PER_DEG_LAT;
        const dx = (west + (column + 0.5) * stepLon - channel.lon) * kmLon;
        const away = Math.max(0, Math.sqrt(dx * dx + dy * dy) - channel.widthKm / 2) / fadeKm;
        if (away >= 1) continue;
        const inside = 1 - away * away * (3 - 2 * away);
        if (inside < depth[cell] || (inside === depth[cell] && coreKnots <= core[cell])) continue;
        depth[cell] = inside;
        owner[cell] = channel;
        core[cell] = coreKnots;
      }
    }
  }
  for (let cell = 0; cell < owner.length; cell += 1) {
    const channel = owner[cell];
    if (!channel) continue;
    const speed = Math.sqrt(raster.vNorth[cell] * raster.vNorth[cell] + raster.vEast[cell] * raster.vEast[cell]);
    if (!(speed > 0)) continue;
    const quicker = (most: number, knots: number) => Math.max(1, Math.min((1 + (most - 1) * depth[cell]) * speed, knots, TOP_KNOTS) / speed);
    let factor = quicker(SECTION_TO_CORE, SECTION_TO_CORE * channel.knots);
    if (channel.coreKnots != null) {
      const most = channel.coreKnots / Math.max(channel.knots, STILL_KNOTS);
      const moved = most < 1 ? 1 + (most - 1) * depth[cell] : quicker(most, channel.coreKnots);
      factor += (moved - factor) * alongGap(raster.vNorth[cell] / speed, raster.vEast[cell] / speed, channel.headingDeg);
    }
    raster.vNorth[cell] *= factor;
    raster.vEast[cell] *= factor;
  }
}

/** How far water running this way (a unit vector) runs along a gap: 1 within 45° of its line, down to 0 square across it. */
function alongGap(north: number, east: number, headingDeg: number): number {
  const heading = (headingDeg * Math.PI) / 180;
  const along = north * Math.cos(heading) + east * Math.sin(heading);
  return Math.min(1, 2 * along * along);
}

type Grid = { rows: number; columns: number; easeNorth: Float64Array; easeEast: Float64Array; open: Float64Array };
/**
 * A grid with a closed cell round it, so that every cell has four neighbours: cell (row, column) is at
 * (row + 1) * stride + column + 1. `cells` are those water moves in, in order, and `parents` the coarser grid's cell each is in.
 */
type Level = {
  stride: number;
  cells: Int32Array;
  parents: Int32Array;
  easeNorth: Float64Array;
  easeEast: Float64Array;
  diagonal: Float64Array;
  x: Float64Array;
  b: Float64Array;
  r: Float64Array;
};

/** Stops once what is left of the imbalance is this share of what it was, or after so many rounds. */
const TOLERANCE = 1e-3;
const MAX_ROUNDS = 80;
/** A coarse correction is this much too small on average, as each block of four cells moves as one. */
const COARSE_GAIN = 1.6;
const COARSEST_CELLS = 64;
const COARSEST_SWEEPS = 20;

/**
 * The pressure that makes each cell take in what it needs: sum over its open sides of ease × (its − theirs) = −need, by
 * conjugate gradients, each round first smoothed over ever coarser grids (blocks of 2 × 2 cells), so water moves right
 * across the atoll in one round.
 */
function* solvePressure(grid: Grid, need: Float64Array): Generator<void, Float64Array> {
  const pressure = new Float64Array(need.length);
  const levels = coarsen(grid);
  const [fine] = levels;
  const { cells, stride } = fine;
  const size = fine.x.length;
  const x = new Float64Array(size);
  const r = new Float64Array(size);
  const own = (cell: number) => (Math.floor(cell / stride) - 1) * grid.columns + (cell % stride) - 1;
  let start = 0;
  for (let index = 0; index < cells.length; index += 1) {
    const cell = cells[index];
    r[cell] = -need[own(cell)];
    start += r[cell] * r[cell];
  }
  if (!(start > 0)) return pressure;
  yield;
  const p = new Float64Array(size);
  const ap = new Float64Array(size);
  let rz = 0;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    fine.b.set(r);
    cycle(levels, 0);
    const z = fine.x;
    let next = 0;
    for (let index = 0; index < cells.length; index += 1) next += r[cells[index]] * z[cells[index]];
    const beta = round === 0 ? 0 : next / rz;
    rz = next;
    for (let index = 0; index < cells.length; index += 1) p[cells[index]] = z[cells[index]] + beta * p[cells[index]];
    apply(fine, p, ap);
    let pap = 0;
    for (let index = 0; index < cells.length; index += 1) pap += p[cells[index]] * ap[cells[index]];
    if (!(pap > 0)) break;
    const alpha = rz / pap;
    let left = 0;
    for (let index = 0; index < cells.length; index += 1) {
      const cell = cells[index];
      x[cell] += alpha * p[cell];
      r[cell] -= alpha * ap[cell];
      left += r[cell] * r[cell];
    }
    if (left <= TOLERANCE * TOLERANCE * start) break;
    yield;
  }
  for (let index = 0; index < cells.length; index += 1) pressure[own(cells[index])] = x[cells[index]];
  return pressure;
}

function coarsen(grid: Grid): Level[] {
  const levels: Level[] = [];
  for (let fine = grid; ; ) {
    const level = levelOf(fine);
    levels.push(level);
    if (fine.rows * fine.columns <= COARSEST_CELLS || fine.rows < 3 || fine.columns < 3) return levels;
    const rows = Math.ceil(fine.rows / 2);
    const columns = Math.ceil(fine.columns / 2);
    const coarse: Grid = { rows, columns, easeNorth: new Float64Array(rows * columns), easeEast: new Float64Array(rows * columns), open: new Float64Array(rows * columns) };
    for (let row = 0; row < fine.rows; row += 1) {
      for (let column = 0; column < fine.columns; column += 1) {
        const cell = row * fine.columns + column;
        const block = (row >> 1) * columns + (column >> 1);
        coarse.open[block] += fine.open[cell];
        // Only the sides between two blocks: those inside one join cells that move as one.
        if ((row & 1) === 1) coarse.easeNorth[block] += fine.easeNorth[cell];
        if ((column & 1) === 1) coarse.easeEast[block] += fine.easeEast[cell];
      }
    }
    for (let index = 0; index < level.cells.length; index += 1) {
      const row = Math.floor(level.cells[index] / level.stride) - 1;
      const column = (level.cells[index] % level.stride) - 1;
      level.parents[index] = ((row >> 1) + 1) * (columns + 2) + (column >> 1) + 1;
    }
    fine = coarse;
  }
}

function levelOf({ rows, columns, easeNorth: north, easeEast: east, open }: Grid): Level {
  const stride = columns + 2;
  const size = (rows + 2) * stride;
  const easeNorth = new Float64Array(size);
  const easeEast = new Float64Array(size);
  const diagonal = new Float64Array(size);
  const list = new Int32Array(rows * columns);
  let count = 0;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const from = row * columns + column;
      const cell = (row + 1) * stride + column + 1;
      easeNorth[cell] = north[from];
      easeEast[cell] = east[from];
      diagonal[cell] = open[from] + north[from] + east[from] + easeNorth[cell - stride] + easeEast[cell - 1];
      if (diagonal[cell] > 0) {
        list[count] = cell;
        count += 1;
      }
    }
  }
  const zeros = () => new Float64Array(size);
  return { stride, cells: list.slice(0, count), parents: new Int32Array(count), easeNorth, easeEast, diagonal, x: zeros(), b: zeros(), r: zeros() };
}

function apply({ stride, cells, easeNorth, easeEast, diagonal }: Level, x: Float64Array, out: Float64Array): void {
  for (let index = 0; index < cells.length; index += 1) {
    const cell = cells[index];
    out[cell] =
      diagonal[cell] * x[cell] -
      (easeNorth[cell] * x[cell + stride] + easeNorth[cell - stride] * x[cell - stride] + easeEast[cell] * x[cell + 1] + easeEast[cell - 1] * x[cell - 1]);
  }
}

/** Each cell in turn at what its neighbours and its need ask of it. */
function sweep({ stride, cells, easeNorth, easeEast, diagonal, x, b }: Level, back: boolean): void {
  for (let step = 0; step < cells.length; step += 1) {
    const cell = cells[back ? cells.length - 1 - step : step];
    x[cell] =
      (b[cell] + easeNorth[cell] * x[cell + stride] + easeNorth[cell - stride] * x[cell - stride] + easeEast[cell] * x[cell + 1] + easeEast[cell - 1] * x[cell - 1]) /
      diagonal[cell];
  }
}

/** Solves level `at` for its `b` roughly, into its `x`: one sweep, the coarser grids, the same sweep back. */
function cycle(levels: readonly Level[], at: number): void {
  const level = levels[at];
  const { cells, parents, x, b, r } = level;
  x.fill(0);
  if (at === levels.length - 1) {
    for (let time = 0; time < COARSEST_SWEEPS; time += 1) sweep(level, false);
    for (let time = 0; time < COARSEST_SWEEPS; time += 1) sweep(level, true);
    return;
  }
  sweep(level, false);
  apply(level, x, r);
  const coarse = levels[at + 1];
  coarse.b.fill(0);
  for (let index = 0; index < cells.length; index += 1) coarse.b[parents[index]] += b[cells[index]] - r[cells[index]];
  cycle(levels, at + 1);
  for (let index = 0; index < cells.length; index += 1) x[cells[index]] += COARSE_GAIN * coarse.x[parents[index]];
  sweep(level, true);
}
