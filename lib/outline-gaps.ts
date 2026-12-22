/**
 * Reef gaps walked along an atoll outline (scripts/outline-gaps.ts): a stretch of outline with no reef top or island
 * within GAP_CLEAR_KM, and open water straight through it for THROUGH_KM either side, measured between the reef on
 * either side. Walking along the outline, not out from the atoll's centre, so a second reef behind a pass does not hide
 * it.
 */
export type LatLon = [number, number];

/** Reef nearer than this to the outline closes it, km. */
export const GAP_CLEAR_KM = 0.2;
/**
 * Off the outline, reef nearer than this to the line through a gap's middle closes it, km: less than GAP_CLEAR_KM, as a
 * pass that bends between reefs inside (Dhiggiri Kandu in Vaavu) passes reef closer than that to the straight line.
 */
export const THROUGH_CLEAR_KM = 0.1;
/** Open water must run this far either side of the outline at a gap's middle, km. */
export const THROUGH_KM = 0.5;
const STEP_KM = 0.025;
const BIN_KM = 0.5;

export type Gap = { lat: number; lon: number; widthM: number; alongM: number };

/** The open stretches of a closed outline, each measured between the reef on either side. */
export function gapsAlong(ring: readonly LatLon[], reef: ReefIndex): Gap[] {
  const points: LatLon[] = [];
  for (let index = 0; index + 1 < ring.length; index += 1) {
    const [a, b] = [ring[index], ring[index + 1]];
    const steps = Math.max(1, Math.ceil(reef.km(a[0], a[1], b[0], b[1]) / STEP_KM));
    for (let step = 0; step < steps; step += 1) points.push([a[0] + ((b[0] - a[0]) * step) / steps, a[1] + ((b[1] - a[1]) * step) / steps]);
  }
  const count = points.length;
  const clear = points.map(([lat, lon]) => !reef.within(lat, lon, GAP_CLEAR_KM));
  const start = clear.indexOf(false);
  if (start < 0) return [];
  const gaps: Gap[] = [];
  let run: number[] = [];
  const flush = () => {
    if (run.length === 0) return;
    const middle = run[Math.floor(run.length / 2)];
    const [first, last] = [run[0], run[run.length - 1]];
    const alongM = run.length * STEP_KM * 1000;
    run = [];
    const before = points[(middle - 1 + count) % count];
    const after = points[(middle + 1) % count];
    if (!reef.through(points[middle], before, after)) return;
    // The shoulders: the reef nearest the outline where it closes in on either side.
    const a = reef.nearest(points[(first - 1 + count) % count]);
    const b = reef.nearest(points[(last + 1) % count]);
    if (!a || !b) return;
    gaps.push({ lat: (a[0] + b[0]) / 2, lon: (a[1] + b[1]) / 2, widthM: reef.km(a[0], a[1], b[0], b[1]) * 1000, alongM });
  };
  for (let step = 1; step <= count; step += 1) {
    const index = (start + step) % count;
    if (clear[index]) run.push(index);
    else flush();
  }
  flush();
  return gaps;
}

/** Reef tops and islands round one outline: whether a point is on or near one, binned by BIN_KM. */
export class ReefIndex {
  private readonly kmLon: number;
  private readonly rings: number[][] = [];
  private readonly bins = new Map<string, Set<number>>();

  constructor(lat: number) {
    this.kmLon = 111.32 * Math.cos((lat * Math.PI) / 180);
  }

  get kmLonPerDeg(): number {
    return this.kmLon;
  }

  km(lat1: number, lon1: number, lat2: number, lon2: number): number {
    return Math.hypot((lat1 - lat2) * 110.57, (lon1 - lon2) * this.kmLon);
  }

  add(ring: readonly LatLon[]): void {
    const xy = ring.map(([lat, lon]) => [lon * this.kmLon, lat * 110.57]);
    const id = this.rings.push(xy.flat()) - 1;
    const xs = xy.map(([x]) => x);
    const ys = xy.map(([, y]) => y);
    for (let gx = Math.floor(Math.min(...xs) / BIN_KM); gx <= Math.floor(Math.max(...xs) / BIN_KM); gx += 1) {
      for (let gy = Math.floor(Math.min(...ys) / BIN_KM); gy <= Math.floor(Math.max(...ys) / BIN_KM); gy += 1) {
        const key = `${gx},${gy}`;
        if (!this.bins.has(key)) this.bins.set(key, new Set());
        this.bins.get(key)!.add(id);
      }
    }
  }

  /** On a reef top or island, or within `reachKm` of one. */
  within(lat: number, lon: number, reachKm: number): boolean {
    const x = lon * this.kmLon;
    const y = lat * 110.57;
    const seen = new Set<number>();
    const reach = Math.ceil(reachKm / BIN_KM);
    for (let gx = Math.floor(x / BIN_KM) - reach; gx <= Math.floor(x / BIN_KM) + reach; gx += 1) {
      for (let gy = Math.floor(y / BIN_KM) - reach; gy <= Math.floor(y / BIN_KM) + reach; gy += 1) {
        for (const id of this.bins.get(`${gx},${gy}`) ?? []) {
          if (seen.has(id)) continue;
          seen.add(id);
          const flat = this.rings[id];
          let inside = false;
          for (let index = 0, last = flat.length - 2; index < flat.length; last = index, index += 2) {
            const [ax, ay, bx, by] = [flat[last], flat[last + 1], flat[index], flat[index + 1]];
            if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
            const dx = bx - ax;
            const dy = by - ay;
            const share = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1e-12)));
            if (Math.hypot(x - ax - share * dx, y - ay - share * dy) < reachKm) return true;
          }
          if (inside) return true;
        }
      }
    }
    return false;
  }

  /** The nearest point of any reef top or island edge within GAP_CLEAR_KM * 2, or null. */
  nearest(at: LatLon): LatLon | null {
    const x = at[1] * this.kmLon;
    const y = at[0] * 110.57;
    let best: [number, number] | null = null;
    let bestKm = GAP_CLEAR_KM * 2;
    const seen = new Set<number>();
    for (let gx = Math.floor(x / BIN_KM) - 1; gx <= Math.floor(x / BIN_KM) + 1; gx += 1) {
      for (let gy = Math.floor(y / BIN_KM) - 1; gy <= Math.floor(y / BIN_KM) + 1; gy += 1) {
        for (const id of this.bins.get(`${gx},${gy}`) ?? []) {
          if (seen.has(id)) continue;
          seen.add(id);
          const flat = this.rings[id];
          for (let index = 0, last = flat.length - 2; index < flat.length; last = index, index += 2) {
            const [ax, ay, bx, by] = [flat[last], flat[last + 1], flat[index], flat[index + 1]];
            const dx = bx - ax;
            const dy = by - ay;
            const share = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1e-12)));
            const px = ax + share * dx;
            const py = ay + share * dy;
            const km = Math.hypot(x - px, y - py);
            if (km < bestKm) {
              bestKm = km;
              best = [py / 110.57, px / this.kmLon];
            }
          }
        }
      }
    }
    return best;
  }

  /** Open water straight across the outline at a point for THROUGH_KM either side (the outline's direction from its neighbours). */
  through(at: LatLon, before: LatLon, after: LatLon): boolean {
    const ex = (after[1] - before[1]) * this.kmLon;
    const ny = (after[0] - before[0]) * 110.57;
    const length = Math.hypot(ex, ny) || 1;
    // Unit normal in km, back to degrees.
    const [nLat, nLon] = [ex / length / 110.57, -ny / length / this.kmLon];
    for (let t = -THROUGH_KM; t <= THROUGH_KM + 1e-9; t += STEP_KM * 2) {
      if (this.within(at[0] + nLat * t, at[1] + nLon * t, THROUGH_CLEAR_KM)) return false;
    }
    return true;
  }
}

/** An island this near the path across a crest mouth (ISLAND_PATH_KM either side of its line) blocks it there, km. */
export const ISLAND_ACROSS_KM = 0.05;
/** How far either side of a crest mouth's line its path across is checked for islands, km. */
export const ISLAND_PATH_KM = 0.5;
/**
 * A mouth with more than this share of its line on a reef top is not a gap: what is left of a cut mouth is reef flat
 * between islands (`trimToOpenWater`), an uncut one is reef with no crest mapped (`mostlyOnReefTop`).
 */
export const REEF_SHARE = 0.5;
/** A mouth whose open stretch is at least this share of its width is kept as it is. */
const KEEP_SHARE = 0.95;

/**
 * A crest-walk mouth (npm run atoll-openings) cut to the open water beside the islands on it. The crest walk sees only
 * the Atlas reef crest, so an island on the rim with no crest mapped along it reads as an opening (Hoarafushi,
 * Felivaru, Maafilaafushi). Along the mouth's line (through its middle, parallel to the outline nearest it) a point is
 * blocked when an island lies within ISLAND_ACROSS_KM of the path straight across the line there, ISLAND_PATH_KM either side; the mouth becomes the longest open stretch.
 * Returns the mouth as it is when no island is on it, null when the open stretch is under `minM` or, with `reef`
 * (reef tops), mostly on a reef top.
 */
export function trimToOpenWater(
  mouth: { lat: number; lon: number; widthM: number },
  ring: readonly LatLon[],
  islands: ReefIndex,
  minM: number,
  reef?: ReefIndex,
): { lat: number; lon: number; widthM: number } | null {
  const half = mouth.widthM / 2000;
  const [ux, uy] = outlineDirection(mouth, ring, islands.kmLonPerDeg, Math.max(half, DIRECTION_MIN_KM));
  const point = (s: number, t: number): LatLon => [mouth.lat + (uy * s + ux * t) / 110.57, mouth.lon + (ux * s - uy * t) / islands.kmLonPerDeg];
  const steps = Math.max(1, Math.round((2 * half) / STEP_KM));
  const open: boolean[] = [];
  for (let step = 0; step <= steps; step += 1) {
    const s = -half + (2 * half * step) / steps;
    // Water through the mouth here runs across its line: an island on that path, in front of the mouth or behind
    // it, blocks it.
    let clear = true;
    for (let t = -ISLAND_PATH_KM; t <= ISLAND_PATH_KM + 1e-9 && clear; t += STEP_KM * 2) clear = !islands.within(...point(s, t), ISLAND_ACROSS_KM);
    open.push(clear);
  }
  if (open.every(Boolean)) return mouth;
  let [runFrom, runLength, from] = [0, 0, -1];
  for (let step = 0; step <= open.length; step += 1) {
    if (step < open.length && open[step]) {
      if (from < 0) from = step;
      continue;
    }
    if (from >= 0 && step - from > runLength) [runFrom, runLength] = [from, step - from];
    from = -1;
  }
  // A run of k points spans k - 1 steps.
  const widthM = (Math.max(0, runLength - 1) * 2 * half * 1000) / steps;
  if (runLength === 0 || widthM < minM) return null;
  // An island that only reaches a shoulder leaves the mouth as it is.
  if (widthM >= KEEP_SHARE * mouth.widthM) return mouth;
  const middle = -half + (2 * half * (runFrom + (runLength - 1) / 2)) / steps;
  // What is left between islands is often reef flat joining them, not a channel: dropped when most of its line is on
  // a reef top.
  if (reef) {
    let onReef = 0;
    for (let step = runFrom; step < runFrom + runLength; step += 1) if (reef.within(...point(-half + (2 * half * step) / steps, 0), 0)) onReef += 1;
    if (onReef > REEF_SHARE * runLength) return null;
  }
  const [lat, lon] = point(middle, 0);
  return { lat, lon, widthM };
}

/**
 * True when most of a crest-walk mouth's line (through its middle, parallel to the outline nearest it) lies on a reef
 * top: reef the Atlas mapped without a crest (Dhaalu's west rim near 2.83 N), not a gap.
 */
export function mostlyOnReefTop(mouth: { lat: number; lon: number; widthM: number }, ring: readonly LatLon[], reef: ReefIndex): boolean {
  const half = mouth.widthM / 2000;
  const [ux, uy] = outlineDirection(mouth, ring, reef.kmLonPerDeg, Math.max(half, DIRECTION_MIN_KM));
  const steps = Math.max(1, Math.round((2 * half) / STEP_KM));
  let onReef = 0;
  for (let step = 0; step <= steps; step += 1) {
    const s = -half + (2 * half * step) / steps;
    if (reef.within(mouth.lat + (uy * s) / 110.57, mouth.lon + (ux * s) / reef.kmLonPerDeg, 0)) onReef += 1;
  }
  return onReef > REEF_SHARE * (steps + 1);
}

/** A channel site this far beyond a mouth's half width is in it, km (as CHANNEL_GAP_MARGIN_KM in lib/site-type.ts). */
export const SITE_MARGIN_KM = 0.3;

/** Whether a catalog channel site lies in a mouth: within half its width plus SITE_MARGIN_KM of its middle. */
export function holdsChannelSite(mouth: { lat: number; lon: number; widthM: number }, sites: readonly { lat: number; lon: number }[], index: ReefIndex): boolean {
  return sites.some((site) => index.km(site.lat, site.lon, mouth.lat, mouth.lon) <= mouth.widthM / 2000 + SITE_MARGIN_KM);
}

/**
 * Whether a crest-walk mouth no island cuts is reef top, not a gap: mostly on a reef top (`reef` holds reef only, no
 * islands). A sill (`reefFlatBridges`: it opens no gate and stays a shallow gap for sea state and the boat route) and a
 * mouth holding a catalog channel site are left as found.
 */
export function reefTopNotGap(
  mouth: { lat: number; lon: number; widthM: number; reefFlatBridges?: boolean },
  channelSites: readonly { lat: number; lon: number }[],
  ring: readonly LatLon[],
  reef: ReefIndex,
): boolean {
  if (mouth.reefFlatBridges === true || holdsChannelSite(mouth, channelSites, reef)) return false;
  return mostlyOnReefTop(mouth, ring, reef);
}

/** The outline's direction at a mouth is taken over at least this far either side of its nearest point, km. */
const DIRECTION_MIN_KM = 0.25;

/**
 * The outline's direction (unit, x east and y north in km) at its point nearest `at`: from the point `reachKm` back
 * along it to the one `reachKm` on, so a short segment at a bend does not turn the mouth.
 */
function outlineDirection(at: { lat: number; lon: number }, ring: readonly LatLon[], kmLon: number, reachKm: number): [number, number] {
  const xy = ring.map(([lat, lon]) => [lon * kmLon, lat * 110.57] as const);
  const [x, y] = [at.lon * kmLon, at.lat * 110.57];
  let [bestKm, bestIndex, bestShare] = [Infinity, 0, 0];
  for (let index = 0; index + 1 < xy.length; index += 1) {
    const [[ax, ay], [bx, by]] = [xy[index], xy[index + 1]];
    const [dx, dy] = [bx - ax, by - ay];
    const share = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1e-12)));
    const km = Math.hypot(x - ax - share * dx, y - ay - share * dy);
    if (km < bestKm) [bestKm, bestIndex, bestShare] = [km, index, share];
  }
  const segments = xy.length - 1;
  // Walks `distance` km from the nearest point, forward (+1) or back (-1), round the closed outline.
  const walk = (direction: 1 | -1): readonly [number, number] => {
    let index = bestIndex;
    let [px, py] = [xy[index][0] + bestShare * (xy[index + 1][0] - xy[index][0]), xy[index][1] + bestShare * (xy[index + 1][1] - xy[index][1])];
    let left = reachKm;
    for (let guard = 0; guard <= segments; guard += 1) {
      const end = direction > 0 ? xy[index + 1] : xy[index];
      const km = Math.hypot(end[0] - px, end[1] - py);
      if (km >= left) return [px + ((end[0] - px) * left) / km, py + ((end[1] - py) * left) / km];
      left -= km;
      [px, py] = end;
      index = direction > 0 ? (index + 1) % segments : (index - 1 + segments) % segments;
      if (direction < 0) [px, py] = xy[index + 1];
    }
    return [px, py];
  };
  const [back, on] = [walk(-1), walk(1)];
  const [dx, dy] = [on[0] - back[0], on[1] - back[1]];
  const length = Math.hypot(dx, dy);
  return length > 0 ? [dx / length, dy / length] : [0, 1];
}

/** The grid `opensThrough` walks, km. */
const THROUGH_CELL_KM = 0.02;
/** At the outline `opensThrough` walks this far beyond a mouth's half width, km; inside it, as much further as it is deep (45°). */
const THROUGH_BESIDE_KM = 0.1;
/** It starts this far outside the outline and must get this far inside, or this far behind a mouth that lies deeper, km. */
const THROUGH_OUT_KM = 0.3;
const THROUGH_IN_KM = 0.7;
const THROUGH_BEHIND_KM = 0.3;

/**
 * Whether water can get through the rim at a mouth: a path clear of every reef top and island in `solid`, from
 * THROUGH_OUT_KM outside the outline to THROUGH_IN_KM inside it, or THROUGH_BEHIND_KM behind the mouth if that is deeper
 * (as deep as the atoll goes there, on an arm too narrow for either), off the stretch of outline the mouth faces (half its
 * width plus THROUGH_BESIDE_KM either side of its nearest point, wider with depth inside, as a channel can run at an
 * angle to the rim). The path may bend, so a channel at an angle or behind
 * a second reef counts. A crest-walk mouth without one is a break in the mapped crest over unbroken reef flat (Lhaviyani's
 * north rim, Dec 2026), not a gap.
 */
export function opensThrough(mouth: { lat: number; lon: number; widthM: number }, ring: readonly LatLon[], solid: ReefIndex): boolean {
  const kmLon = solid.kmLonPerDeg;
  const beside = mouth.widthM / 2000 + THROUGH_BESIDE_KM;
  const xs = Float64Array.from(ring, ([, lon]) => (lon - mouth.lon) * kmLon);
  const ys = Float64Array.from(ring, ([lat]) => (lat - mouth.lat) * 110.57);
  const footOn = (x: number, y: number, among: readonly number[]) => {
    let best = Infinity;
    let fx = 0;
    let fy = 0;
    for (const index of among) {
      const ax = xs[index];
      const ay = ys[index];
      const dx = xs[index + 1] - ax;
      const dy = ys[index + 1] - ay;
      const share = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1e-12)));
      const px = ax + share * dx;
      const py = ay + share * dy;
      const square = (x - px) * (x - px) + (y - py) * (y - py);
      if (square < best) {
        best = square;
        fx = px;
        fy = py;
      }
    }
    return { km: Math.sqrt(best), x: fx, y: fy };
  };
  const all = Array.from({ length: xs.length - 1 }, (_, index) => index);
  const rim = footOn(0, 0, all);
  const inside = (x: number, y: number) => {
    let result = false;
    for (let index = 0; index + 1 < xs.length; index += 1) {
      const ay = ys[index];
      const by = ys[index + 1];
      if (ay > y !== by > y && x < ((xs[index + 1] - xs[index]) * (y - ay)) / (by - ay) + xs[index]) result = !result;
    }
    return result;
  };
  const inKm = Math.max(THROUGH_IN_KM, inside(0, 0) ? rim.km + THROUGH_BEHIND_KM : 0);
  // The grid is centred on the outline, and holds everything the walk can reach.
  const half = Math.ceil((beside + 2 * inKm + 0.3) / THROUGH_CELL_KM);
  const reach = half * THROUGH_CELL_KM;
  // Any outline nearer a cell than the stretch the mouth faces lies within twice the grid's reach.
  const near = all.filter((index) => footOn(rim.x, rim.y, [index]).km <= 2 * Math.SQRT2 * reach);
  const size = 2 * half + 1;
  /**
   * How far inside the outline a cell is, km (outside negative), or null beyond the walk's bounds.
   */
  const depth = (col: number, row: number): number | null => {
    const [x, y] = [rim.x + (col - half) * THROUGH_CELL_KM, rim.y + (row - half) * THROUGH_CELL_KM];
    const foot = footOn(x, y, near);
    const aside = Math.hypot(foot.x - rim.x, foot.y - rim.y);
    if (foot.km > inKm + 0.1 || aside > beside + foot.km) return null;
    const signed = inside(x, y) ? foot.km : -foot.km;
    if (aside > beside + Math.max(0, signed)) return null;
    return signed < -THROUGH_OUT_KM - 0.1 || signed > inKm + 0.1 ? null : signed;
  };
  const depths = Array.from({ length: size * size }, (_, key) => depth(key % size, Math.floor(key / size)));
  // Reef within half a cell counts, so the walk does not slip through the hairlines between the Atlas' simplified shapes.
  const depthOf = (col: number, row: number) => {
    const at = depths[row * size + col];
    const [x, y] = [rim.x + (col - half) * THROUGH_CELL_KM, rim.y + (row - half) * THROUGH_CELL_KM];
    return at == null || solid.within(mouth.lat + y / 110.57, mouth.lon + x / kmLon, THROUGH_CELL_KM / 2) ? null : at;
  };
  let deepest = 0;
  for (const at of depths) if (at != null && at > deepest) deepest = at;
  // In an arm narrower than the walk is deep the goal is its middle, or where land or reef fills that, the deepest water
  // beside it. Water under half as deep is the strip a reef leaves along the outline, no way in.
  let water = deepest / 2;
  if (deepest - THROUGH_CELL_KM < inKm) {
    depths.forEach((at, key) => {
      if (at != null && at > water && depthOf(key % size, Math.floor(key / size)) != null) water = at;
    });
  }
  const goalKm = deepest - THROUGH_CELL_KM < inKm ? Math.max(water - THROUGH_CELL_KM, deepest / 2) : inKm;
  const seen = new Set<number>();
  const queue: [number, number][] = [];
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      if ((depths[row * size + col] ?? 0) > -THROUGH_OUT_KM || depthOf(col, row) == null) continue;
      seen.add(row * size + col);
      queue.push([col, row]);
    }
  }
  while (queue.length > 0) {
    const [col, row] = queue.pop()!;
    if (depths[row * size + col]! >= goalKm) return true;
    for (const [c, r] of [[col + 1, row], [col - 1, row], [col, row + 1], [col, row - 1]]) {
      if (c < 0 || r < 0 || c >= size || r >= size || seen.has(r * size + c) || depthOf(c, r) == null) continue;
      seen.add(r * size + c);
      queue.push([c, r]);
    }
  }
  return false;
}
