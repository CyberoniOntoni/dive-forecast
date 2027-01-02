import type { LagoonPull } from "./lagoon-paths";
import { pointInRing, type RimRing } from "./rim";
import { STRENGTHS, type HourForecast, type Strength } from "./types";

/**
 * Lagoon current, m/s over a floor LAGOON_REF_DEPTH_M deep: slack below `slack`, then mild, strong, and very strong from
 * `strong` up. Lower than a channel's bands: a lagoon's drift a diver calls strong is a fraction of a pass's. Set for
 * the solved lagoon (lib/basin.ts, model 60) to keep the share of hours in each band the owner calibrated the model
 * before to (scripts/lagoon-calibrate.ts). Set again in model 63 to keep those shares on the speeds of the water that
 * goes round the reefs (lib/lagoon-paths.ts), twice as fast at the median and more in the narrows.
 */
export const LAGOON_BANDS = { slack: 0.03, mild: 0.3, strong: 1 };

/**
 * The same for the plain model, which a pin that data/lagoon-paths.json does not cover runs on (lagoonVelocity without
 * pulls): it knows no narrows, so its fast hours are slower. Twice model 62's 0.015 / 0.13 / 0.35: over 99 days
 * of real hours its speeds are 1.97 to 1.98 times model 62's from the 25th to the 90th percentile, and each band keeps its
 * share (18 / 68 / 14 / 0 % against 18 / 67 / 14 / 1; PLAIN=1 npm run lagoon-calibrate). An hour of tide alone gains less.
 */
export const PLAIN_LAGOON_BANDS = { slack: 0.03, mild: 0.26, strong: 0.7 };

/**
 * The lagoon floor the bands were calibrated at, metres: the median lagoon site's floor on the Rasheed (2021) grid
 * (`gridFloorDepthM`, readings under GRID_FLOOR_LIMIT_M counted as that limit). The model spreads each opening's
 * exchange as water per metre of width; over a deeper floor the same water moves slower, over a shallower one faster.
 */
export const LAGOON_REF_DEPTH_M = 22;
/**
 * The grid's satellite depths stop near 20 m: a reading under it may be a 40 m floor (South Malé and Vaavu lagoons read
 * mostly 10-18 m where their published means are 50 m and more). So a reading is taken as no shallower than this.
 */
export const GRID_FLOOR_LIMIT_M = 20;
/** The slowest a deep floor makes a lagoon site: half the calibrated speed. */
export const LAGOON_DEPTH_FACTOR_MIN = 0.5;

/** How much faster (above 1) or slower than calibrated the floor around a site makes its flow; 1 with no reading. */
export function lagoonDepthFactor(floorDepthM?: number): number {
  if (floorDepthM == null || !Number.isFinite(floorDepthM) || floorDepthM <= 0) return 1;
  return Math.max(LAGOON_DEPTH_FACTOR_MIN, LAGOON_REF_DEPTH_M / Math.max(GRID_FLOOR_LIMIT_M, floorDepthM));
}

/** Closer than this a source is treated as this far: a pin is never inside an opening. */
const MIN_DISTANCE_KM = 0.5;
const KM_PER_DEG_LAT = 110.57;
const KM_PER_DEG_LON = 111.32;

/**
 * An opening in the rim: where it is, how wide it would be at LAGOON_REF_DEPTH_M for its size, and its speed by hour,
 * m/s, positive in (lib/basin.ts). `siteId` marks a channel's opening; without it, a stretch of open rim.
 */
export type LagoonSource = {
  lat: number;
  lon: number;
  weightKm: number;
  flow: ReadonlyMap<string, number>;
  siteId?: string;
};

/** A stretch of open rim rather than a channel. */
export function isRimOpening(source: LagoonSource): boolean {
  return source.siteId == null;
}

type Point = { lat: number; lon: number };

/** Grid cells across the lagoon, for the rising or falling surface; at most about this many. */
const SINK_CELLS = 1500;

/**
 * Where the exchanged water goes: the lagoon surface rises or falls everywhere. Without it, openings spread evenly
 * round a closed rim give no flow inside at all (2-D sources on a ring cancel there), so the flood would not spread
 * inward. This is the pull at a site from a unit sink spread evenly over the lagoon (per km² per hour), from a grid
 * of cells inside the outline, plus the lagoon's area.
 */
export type LagoonSink = { east: number; north: number; areaKm2: number };

export function lagoonSink(site: Point, rim: RimRing): LagoonSink {
  return sinkAt(site, lagoonSinkCells(rim));
}

/** The lagoon's sink cells: the centres of the grid cells inside the outline, and each cell's area. */
export type SinkCells = { kmLon: number; cellKm2: number; lats: Float64Array; lons: Float64Array };

/** lagoonSink's cells for an outline, built once so a grid of points can share them. */
export function lagoonSinkCells(rim: RimRing): SinkCells {
  const lats = rim.map(([lat]) => lat);
  const lons = rim.map(([, lon]) => lon);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const kmLon = KM_PER_DEG_LON * Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const boxKm2 = (maxLat - minLat) * KM_PER_DEG_LAT * (maxLon - minLon) * kmLon;
  const stepKm = Math.max(0.5, Math.sqrt(boxKm2 / SINK_CELLS));
  const inLat: number[] = [];
  const inLon: number[] = [];
  for (let lat = minLat + stepKm / KM_PER_DEG_LAT / 2; lat < maxLat; lat += stepKm / KM_PER_DEG_LAT) {
    for (let lon = minLon + stepKm / kmLon / 2; lon < maxLon; lon += stepKm / kmLon) {
      if (!pointInRing(lat, lon, rim)) continue;
      inLat.push(lat);
      inLon.push(lon);
    }
  }
  return { kmLon, cellKm2: stepKm * stepKm, lats: Float64Array.from(inLat), lons: Float64Array.from(inLon) };
}

/** The sink's pull at a point from an outline's sink cells (lagoonSinkCells). */
export function sinkAt(site: Point, cells: SinkCells): LagoonSink {
  const { kmLon, cellKm2, lats, lons } = cells;
  let east = 0;
  let north = 0;
  for (let index = 0; index < lats.length; index += 1) {
    const dx = (site.lon - lons[index]) * kmLon;
    const dy = (site.lat - lats[index]) * KM_PER_DEG_LAT;
    const r = Math.max(MIN_DISTANCE_KM, Math.hypot(dx, dy));
    // A sink draws toward itself: the opposite of a source's push.
    const scale = -cellKm2 / (2 * Math.PI * r * r);
    east += scale * dx;
    north += scale * dy;
  }
  return { east, north, areaKm2: lats.length * cellKm2 };
}

/**
 * Lagoon current at a point and hour: each opening's exchange spreading from it (in) or drawing toward it (out),
 * as a 2-D source against the rim's wall, so over half a circle, and the same water taken up evenly by the lagoon surface
 * (the sink). East and north components.
 * With `pulls` (each source's, lib/lagoon-paths.ts) the water instead goes the way it finds round the reefs and islands.
 * Null when fewer than half the rim openings have that hour (half of all openings when there is no rim).
 */
export function lagoonVelocity(
  site: Point,
  sources: readonly LagoonSource[],
  time: string,
  sink?: LagoonSink,
  pulls?: readonly LagoonPull[] | null,
): { east: number; north: number } | null {
  let east = 0;
  let north = 0;
  let present = 0;
  let rimCount = 0;
  let rimPresent = 0;
  let exchange = 0;
  for (let index = 0; index < sources.length; index += 1) {
    const source = sources[index];
    const onRim = isRimOpening(source);
    if (onRim) rimCount += 1;
    const q = source.flow.get(time);
    if (q == null) continue;
    present += 1;
    if (onRim) rimPresent += 1;
    if (pulls) {
      east += q * source.weightKm * pulls[index].east;
      north += q * source.weightKm * pulls[index].north;
      continue;
    }
    exchange += q * source.weightKm;
    const dx = (site.lon - source.lon) * KM_PER_DEG_LON * Math.cos((site.lat * Math.PI) / 180);
    const dy = (site.lat - source.lat) * KM_PER_DEG_LAT;
    const r = Math.max(MIN_DISTANCE_KM, Math.hypot(dx, dy));
    const scale = (q * source.weightKm) / (Math.PI * r * r);
    east += scale * dx;
    north += scale * dy;
  }
  // Half the rim at least (or, with no rim, half of all openings): a field from one side alone would be lopsided.
  // Counted on the rim, so a lagoon with many channel pins (Ari: 31 against 24 rim points) neither drops an hour
  // the rim alone has nor runs on channels alone.
  if (present === 0 || (rimCount > 0 ? rimPresent * 2 < rimCount : present * 2 < sources.length)) return null;
  // The lagoon's rise is in the pulls already.
  if (!pulls && sink && sink.areaKm2 > 0) {
    const density = exchange / sink.areaKm2;
    east += density * sink.east;
    north += density * sink.north;
  }
  return { east, north };
}

/** Compass heading of the main axis of a set of vectors, in [0, 180). */
export function mainAxisDeg(vectors: readonly { east: number; north: number }[]): number {
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const { east, north } of vectors) {
    sxx += east * east;
    syy += north * north;
    sxy += east * north;
  }
  // Angle of the axis from east, counter-clockwise; compass heading is 90° minus that.
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const heading = 90 - (theta * 180) / Math.PI;
  return ((heading % 180) + 180) % 180;
}

export function lagoonStrength(speed: number, bands = LAGOON_BANDS): Strength {
  if (speed < bands.slack) return STRENGTHS[0];
  if (speed < bands.mild) return "mild";
  if (speed < bands.strong) return "strong";
  return "too_strong";
}

export type LagoonForecast = { hours: HourForecast[]; axisDeg: number | null };

/**
 * Hour by hour lagoon flow at a site, along its main axis: "incoming" runs toward axisDeg, "outgoing" the other way,
 * as along a reef. `levels` are the site's own residual levels by hour, for the tide line under the slider.
 * Confidence is always low. Empty with no axis when no hour has enough openings. `fixedAxisDeg` (a site's
 * flowAxisDeg) replaces the main axis where someone who knows the site says which way its current runs.
 * `depthFactor` (lagoonDepthFactor of the site's floor) scales the speed before it is banded; the direction is kept.
 */
export function lagoonHours(
  site: Point,
  sources: readonly LagoonSource[],
  levels: readonly { time: string; levelM: number }[],
  sink?: LagoonSink,
  fixedAxisDeg?: number,
  depthFactor = 1,
  pulls?: readonly LagoonPull[] | null,
): LagoonForecast {
  const flows = levels
    .map((level) => ({ level, u: lagoonVelocity(site, sources, level.time, sink, pulls) }))
    .filter((item): item is { level: { time: string; levelM: number }; u: { east: number; north: number } } => item.u != null);
  if (flows.length === 0) return { hours: [], axisDeg: null };
  const axisDeg = fixedAxisDeg ?? mainAxisDeg(flows.map((item) => item.u));
  const radians = (axisDeg * Math.PI) / 180;
  const hours = flows.map(({ level, u }) => {
    const along = u.east * Math.sin(radians) + u.north * Math.cos(radians);
    return {
      time: level.time,
      direction: along >= 0 ? ("incoming" as const) : ("outgoing" as const),
      strength: lagoonStrength(Math.abs(along) * depthFactor, pulls ? LAGOON_BANDS : PLAIN_LAGOON_BANDS),
      confidence: "low" as const,
      levelM: level.levelM,
    };
  });
  return { hours, axisDeg };
}
