import { residualLevels } from "./forecast";
import { inFlightPerRequest } from "./cloudflare";
import { addSeriesReads, fetchMarine, newSeriesReads, seawardPoint, inFlightKey, seriesWindowKey, type FetchOptions, type MarineFetch, type SeriesReads } from "./marine";
import { flowLayerRims, pointInRing, rimEdgeKm, rimForAtoll, rimInwardBearing, rimSideBearing, type RimRing } from "./rim";
import type { Atoll, MarineHour, RingLevel } from "./types";

/** Points spaced evenly round an atoll's outline. Their mean residual level stands for the lagoon's. */
export const RING_POINTS = 12;
/** With fewer ring points than this at an hour, the mean is lopsided and that hour has no ring level. */
export const MIN_RING_POINTS = 9;

const KM_PER_DEG_LAT = 110.57;
const KM_PER_DEG_LON = 111.32;

export type { RingLevel };

/**
 * A point on the outline, its inward normal there, and its sample point 3 km out to sea. `pushDeg` is the bearing the
 * ocean current pushes water across the rim on there: the way its side of the atoll faces, as at the channels beside it. `between` is the outline point
 * halfway along the outline to the next sample (the next in the list, round to the first), where the lagoon model's
 * porous rim puts the opening between the two.
 */
export type RingSample = {
  on: { lat: number; lon: number };
  inwardDeg: number;
  pushDeg: number;
  seaward: { lat: number; lon: number };
  between: { lat: number; lon: number };
};

/**
 * RING_POINTS points spaced evenly by distance along the outline, each with its sample point moved 3 km seaward
 * along the outline's inward normal there: the same offset as a site's sample point. Empty for a ring too small
 * to sample.
 */
export function ringSamples(ring: RimRing): RingSample[] {
  if (ring.length < 4) return [];
  const refLat = ring[0][0];
  const km = (a: readonly [number, number], b: readonly [number, number]) =>
    Math.hypot((b[0] - a[0]) * KM_PER_DEG_LAT, (b[1] - a[1]) * KM_PER_DEG_LON * Math.cos((refLat * Math.PI) / 180));
  const lengths = ring.slice(1).map((point, index) => km(ring[index], point));
  const perimeter = lengths.reduce((sum, value) => sum + value, 0);
  if (!(perimeter > 0)) return [];
  // The outline point `along` km round it from its first point.
  const pointAt = (along: number) => {
    let target = ((along % perimeter) + perimeter) % perimeter;
    let segment = 0;
    while (segment < lengths.length - 1 && target > lengths[segment]) {
      target -= lengths[segment];
      segment += 1;
    }
    const share = lengths[segment] > 0 ? Math.min(1, target / lengths[segment]) : 0;
    const [lat1, lon1] = ring[segment];
    const [lat2, lon2] = ring[segment + 1];
    return { lat: lat1 + share * (lat2 - lat1), lon: lon1 + share * (lon2 - lon1) };
  };
  const placed: { sample: Omit<RingSample, "between">; along: number }[] = [];
  for (let step = 0; step < RING_POINTS; step += 1) {
    const along = (step * perimeter) / RING_POINTS;
    const on = pointAt(along);
    const normal = rimInwardBearing(on, ring);
    if (normal == null) continue;
    // At an exact corner the normal can come out reversed; the sample point must be outside the atoll.
    // Ring points stay 3 km out. The GEBCO step-out is per catalog site, whose 3 km cell can sit on the reef.
    const out = seawardPoint(on.lat, on.lon, normal);
    const reversed = pointInRing(out.lat, out.lon, ring);
    const inwardDeg = reversed ? (normal + 180) % 360 : normal;
    placed.push({ sample: { on, inwardDeg, pushDeg: rimSideBearing(on, ring) ?? inwardDeg, seaward: reversed ? seawardPoint(on.lat, on.lon, inwardDeg) : out }, along });
  }
  // Halfway along the outline to the next sample, not the chord's midpoint: round a curve the chord cuts across the
  // lagoon, and an opening there was a spring or drain kilometres inside it (4 km at Ari's north end).
  return placed.map(({ sample, along }, index) => {
    const next = placed[(index + 1) % placed.length];
    const span = (next.along - along + perimeter) % perimeter || perimeter;
    return { ...sample, between: pointAt(along + span / 2) };
  });
}

/** The ring samples' sample points. */
export function ringPoints(ring: RimRing): { lat: number; lon: number }[] {
  return ringSamples(ring).map((sample) => sample.seaward);
}

/** Points in the sea round an atoll whose mean current is the one it stands in. */
export const APPROACH_POINTS = 6;
/**
 * How far off the outline they lie, km. The ocean model slows the current in the cells beside an atoll: at Huvadhoo on
 * 25 Dec 2026 the points round it averaged 0.25 m/s at 3 km, 0.53 at 15 and 0.60 at 25.
 */
const APPROACH_KM = 15;
/** A point nearer another atoll than this, or inside it, has that atoll's slowed water instead of the open sea's, km. */
const APPROACH_CLEAR_KM = 3;

/**
 * The points the approaching current is read at: on lines from the atoll's middle, evenly turned, APPROACH_KM off its
 * outline, but for those at another atoll (3 of them are left at Vattaru, 4 to 6 elsewhere).
 */
export function approachPoints(ring: RimRing): { lat: number; lon: number }[] {
  if (ring.length < 4) return [];
  const lat = ring.reduce((sum, point) => sum + point[0], 0) / ring.length;
  const lon = ring.reduce((sum, point) => sum + point[1], 0) / ring.length;
  const eastKm = KM_PER_DEG_LON * Math.cos((lat * Math.PI) / 180);
  const outline = ring.map((point) => [(point[0] - lat) * KM_PER_DEG_LAT, (point[1] - lon) * eastKm] as const);
  const others = [...flowLayerRims().values()].filter((other) => other !== ring);
  const points = Array.from({ length: APPROACH_POINTS }, (_, index) => {
    const turn = (2 * Math.PI * index) / APPROACH_POINTS;
    const [north, east] = [Math.cos(turn), Math.sin(turn)];
    // The farthest place on the line that is within APPROACH_KM of an outline point: just past it all are farther.
    const reach = outline.reduce((far, [y, x]) => {
      const along = y * north + x * east;
      const aside = Math.abs(x * north - y * east);
      return aside >= APPROACH_KM ? far : Math.max(far, along + Math.sqrt(APPROACH_KM * APPROACH_KM - aside * aside));
    }, APPROACH_KM);
    return { lat: lat + (reach * north) / KM_PER_DEG_LAT, lon: lon + (reach * east) / eastKm };
  });
  return points.filter((point) => !others.some((other) => pointInRing(point.lat, point.lon, other) || rimEdgeKm(point, other) < APPROACH_CLEAR_KM));
}

/** Hours of full coverage needed before a ring with points missing at an hour is filled in from the others. */
const MIN_FIT_HOURS = 48;
/**
 * Fill weights whose absolute values sum past this are not used (the plain mean is): large weights of opposite sign
 * would turn a small difference between two points, such as a kept older fetch, into a large ring level. Real rings
 * sum to 1.0 to 1.2 (all 20 atolls, 23 Nov 2026, 3 neighbouring points missing).
 */
const MAX_WEIGHT_SUM = 3;

/**
 * The mean residual level of the ring points by hour: the lagoon level a channel's head is measured against.
 * An hour present in fewer than MIN_RING_POINTS series is left out. A series that is null (no data at all), or with fewer
 * than MIN_FIT_HOURS of residual levels, is not a ring point; the mean is over the others.
 *
 * Series can cover different hours (one fetched on another Maldives date, or kept from an older fetch after a failed
 * one). A plain mean over whichever points an hour has would step by up to 3.7 cm where the set changes, which the
 * head's τ of 1 h turns into 0.04 m/h (0.15 m/h at the 0.25 h before model 42): a fair part of a typical tide slope. So at an hour with points missing, the
 * mean of all the ring's points is predicted from the points it has, by least squares over the hours where every
 * point has data. The ring's levels are tidal and span a few constituents, so that prediction holds to under 0.5 cm
 * (checked on all 20 atolls, 23 Nov 2026, 1 to 3 neighbouring points missing). With fewer than MIN_FIT_HOURS of full
 * coverage, or weights summing past MAX_WEIGHT_SUM, it falls back to the plain mean.
 */
export function ringLevelFromSeries(series: readonly (readonly MarineHour[] | null)[]): RingLevel[] {
  const points = series
    .filter((hours): hours is readonly MarineHour[] => hours != null)
    .map((hours) => {
      const residual = residualLevels(hours);
      const byTime = new Map<string, number>();
      hours.forEach((hour, index) => {
        const level = residual[index];
        if (level != null) byTime.set(hour.time, level);
      });
      return byTime;
    });
  return [...meanOfPoints(points, MIN_RING_POINTS)].map(([time, levelM]) => ({ time, levelM }));
}

/**
 * The mean of the points' values at every hour at least `minPoints` of them have, in time order, as if all had it: at an
 * hour with some missing it is predicted from the others, each taken from its own mean over the hours all have, since a
 * point may stand higher than the rest the whole week. A fragment (a partial response, or all
 * its values missing) is no point: kept, it would leave fewer than MIN_FIT_HOURS where every point has data, and so no
 * fill for any hour. A real series has days.
 */
export function meanOfPoints(all: readonly ReadonlyMap<string, number>[], minPoints: number): Map<string, number> {
  const points = all.filter((byTime) => byTime.size >= MIN_FIT_HOURS);
  const times = [...new Set(points.flatMap((byTime) => [...byTime.keys()]))].sort();
  const full = times.filter((time) => points.every((byTime) => byTime.has(time)));
  const meanOf = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const normals = full.length >= MIN_FIT_HOURS ? points.map((byTime) => meanOf(full.map((time) => byTime.get(time)!))) : null;
  const fits = new Map<string, number[] | null>();
  const fitFor = (present: readonly number[], normal: readonly number[]): number[] | null => {
    const key = present.join(",");
    let fit = fits.get(key);
    if (fit === undefined) {
      const round = meanOf(normal);
      fit = leastSquares(
        full.map((time) => present.map((index) => points[index].get(time)! - normal[index])),
        full.map((time) => meanOf(points.map((byTime) => byTime.get(time)!)) - round),
      );
      fits.set(key, fit);
    }
    return fit;
  };
  const means = new Map<string, number>();
  for (const time of times) {
    const present = points.flatMap((byTime, index) => (byTime.has(time) ? [index] : []));
    if (present.length < minPoints) continue;
    if (present.length === points.length || !normals) {
      means.set(time, meanOf(present.map((index) => points[index].get(time)!)));
      continue;
    }
    const off = present.map((index) => points[index].get(time)! - normals[index]);
    const weights = fitFor(present, normals);
    const held = weights != null && weights.reduce((sum, weight) => sum + Math.abs(weight), 0) <= MAX_WEIGHT_SUM;
    means.set(time, meanOf(normals) + (held ? off.reduce((sum, value, at) => sum + weights[at] * value, 0) : meanOf(off)));
  }
  return means;
}

/**
 * Weights w minimising |A·w − b|², by the normal equations with a tiny ridge (the points' levels are close to
 * collinear), solved by Gaussian elimination with partial pivoting. Null when the system is singular.
 */
function leastSquares(rows: readonly (readonly number[])[], target: readonly number[]): number[] | null {
  const size = rows[0]?.length ?? 0;
  if (size === 0) return null;
  const matrix = Array.from({ length: size }, () => new Array<number>(size + 1).fill(0));
  rows.forEach((row, r) => {
    for (let i = 0; i < size; i += 1) {
      matrix[i][size] += row[i] * target[r];
      for (let j = 0; j < size; j += 1) matrix[i][j] += row[i] * row[j];
    }
  });
  const scale = Math.max(...matrix.map((row, i) => row[i]));
  if (!(scale > 0)) return null;
  for (let i = 0; i < size; i += 1) matrix[i][i] += scale * 1e-9;
  for (let column = 0; column < size; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < size; row += 1) {
      if (Math.abs(matrix[row][column]) > Math.abs(matrix[pivot][column])) pivot = row;
    }
    if (!(Math.abs(matrix[pivot][column]) > 0)) return null;
    [matrix[column], matrix[pivot]] = [matrix[pivot], matrix[column]];
    for (let row = column + 1; row < size; row += 1) {
      const factor = matrix[row][column] / matrix[column][column];
      for (let j = column; j <= size; j += 1) matrix[row][j] -= factor * matrix[column][j];
    }
  }
  const weights = new Array<number>(size).fill(0);
  for (let i = size - 1; i >= 0; i -= 1) {
    let sum = matrix[i][size];
    for (let j = i + 1; j < size; j += 1) sum -= matrix[i][j] * weights[j];
    weights[i] = sum / matrix[i][i];
  }
  return weights.every(Number.isFinite) ? weights : null;
}

const MEMO_MS = 10 * 60 * 1000;

/**
 * An atoll's ring: its samples, each sample's series (null where it has none yet), and the mean level. `pending`
 * counts the samples still waiting on their first fetch (asked not to wait); a ring with any is not kept. A sample
 * whose fetch failed is null but not pending.
 */
export type AtollRing = {
  samples: RingSample[];
  series: (MarineHour[] | null)[];
  level: RingLevel[];
  pending?: number;
  /** Whether half or more of its samples' series are old ones (a refresh failed or a model run was missed). */
  stale?: boolean;
  /** What its samples' fetches read; every caller adds it to its own options.reads, memo hits too. */
  reads?: SeriesReads;
};

const memo = new Map<string, { at: number; ring: AtollRing }>();
/** Per request on a worker (perRequest); the memo above holds plain data and is shared. */
const ringLoadsInFlight = inFlightPerRequest<AtollRing>();
const EMPTY: AtollRing = { samples: [], series: [], level: [] };

/**
 * The atoll's ring from the marine cache (fetching points it has not seen, unless told not to wait). Its level is
 * empty when the atoll has no outline or too few points have data. Kept for ten minutes per atoll, so a map load
 * does not reread twelve files for every site; every site asking at once shares one read. A ring with points still
 * pending their first fetch is not kept, so the next load picks them up instead of a lopsided ring for ten minutes.
 */
export async function atollRing(atoll: Atoll, options: FetchOptions = {}): Promise<AtollRing> {
  const ring = await loadRing(atoll, options);
  addSeriesReads(options.reads, ring.reads);
  return ring;
}

async function loadRing(atoll: Atoll, options: FetchOptions): Promise<AtollRing> {
  const rim = rimForAtoll(atoll);
  if (!rim) return EMPTY;
  // The long past window (options.past) is another ring: kept apart.
  const key = seriesWindowKey(options, atoll.rimSourceUrl);
  const kept = memo.get(key);
  if (kept && Date.now() - kept.at < MEMO_MS && kept.ring.level.length > 0) return kept.ring;
  const loading = ringLoadsInFlight();
  const flightKey = inFlightKey(options, key);
  const running = loading.get(flightKey);
  if (running) return running;
  const samples = ringSamples(rim);
  const started = Date.now();
  const reads = newSeriesReads();
  const own = { ...options, reads };
  const load = Promise.all(samples.map((sample) => fetchMarine(sample.seaward.lat, sample.seaward.lon, own)))
    .then((fetched) => {
      const series = fetched.map((result) => (result.ok ? result.hours : null));
      const usable = series.filter((hours): hours is MarineHour[] => hours != null);
      const pending = fetched.filter((result) => !result.ok && result.pending).length;
      const level = usable.length >= MIN_RING_POINTS ? ringLevelFromSeries(series) : [];
      const ring: AtollRing = { samples, series, level, pending, stale: mostlyStale(fetched), reads };
      if (pending === 0) memo.set(key, { at: Date.now(), ring });
      // Drops only an older ring: a full one a parallel load (the other wait mode) stored meanwhile stays.
      else if ((memo.get(key)?.at ?? 0) < started) memo.delete(key);
      return ring;
    })
    .finally(() => loading.delete(flightKey));
  loading.set(flightKey, load);
  return load;
}

/** Whether half or more of the series these fetches gave are old: what is worked out from them all is then old too. */
export function mostlyStale(fetched: readonly MarineFetch[]): boolean {
  const given = fetched.filter((result) => result.ok);
  return given.length > 0 && 2 * given.filter((result) => result.stale).length >= given.length;
}

/** The atoll's ring level: empty when it has none. */
export async function atollRingLevel(atoll: Atoll, options: FetchOptions = {}): Promise<RingLevel[]> {
  return (await atollRing(atoll, options)).level;
}

/** For tests. */
export function clearRingMemo(): void {
  memo.clear();
  ringLoadsInFlight().clear();
}
