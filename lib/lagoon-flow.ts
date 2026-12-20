import type { AtollRing } from "./atoll-ring";
import { pointInRing, rimInwardBearing, type RimRing } from "./rim";
import type { ReefOpening } from "./openings";
import { GAP_SITE_KM, kmBetween, seriesNear } from "./ring-series";
import { landBackedShares } from "./rim-land";
import { netFlowSeries, parseWall } from "./forecast";
import { distanceKm } from "./geometry";
import { STRENGTHS, type HourForecast, type MarineHour, type Strength } from "./types";

/**
 * How much a known channel counts as an opening, in km of rim. The rim between channels leaks too, so each rim
 * point counts for the length of rim it stands for; a dive-site channel is a bigger, deeper gap on top of that.
 * Calibrated with the owner (scripts/lagoon-calibrate.ts, HYDRODYNAMICS_PLAN §4.10).
 */
export const CHANNEL_WEIGHT_KM = 2;

/**
 * Lagoon flow index, residual metres per hour of exchange spread over the lagoon: slack below `slack`, then mild,
 * strong, and very strong from `strong` up. Refit for model 46's openings (rimLessGaps) to keep the share of hours in each
 * band that 0.02 / 0.2 / 0.55 gave on the old ones over 99 days (scripts/lagoon-calibrate.ts, check 5).
 */
export const LAGOON_BANDS = { slack: 0.015, mild: 0.13, strong: 0.29 };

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
 * An opening in the rim: where it is, how much rim it stands for, and its net flow (positive in) by hour. `siteId`
 * marks a channel dive site's opening (channelSource); without it, a stretch of rim.
 */
export type LagoonSource = {
  lat: number;
  lon: number;
  weightKm: number;
  flow: ReadonlyMap<string, number>;
  siteId?: string;
  /** Every catalog channel pin in a reef gap that runs on their flow (gapSources); siteId is the first of them. */
  siteIds?: readonly string[];
};

/** A stretch of rim (reef flat or unpinned gap) rather than a channel dive site: the openings that give the lagoon's water back. */
export function isRimOpening(source: LagoonSource): boolean {
  return source.siteId == null;
}

type Point = { lat: number; lon: number };

function flowByTime(hours: readonly MarineHour[], flow: readonly (number | null)[]): Map<string, number> {
  const byTime = new Map<string, number>();
  hours.forEach((hour, index) => {
    const value = flow[index];
    if (value != null && Number.isFinite(value)) byTime.set(hour.time, value);
  });
  return byTime;
}

/**
 * The porous rim: each ring sample on the outline and a midpoint between each pair of neighbours (halfway along the
 * outline, RingSample.between, since model 42; the chord's midpoint before, which round a curve lay inside), so 24 openings
 * for 12 samples, each standing for its share of the perimeter. A sample's flow is the channel model's net flow at
 * its sample point, along its inward normal, against the ring level; a midpoint takes the mean of its neighbours.
 * Samples with no series are left out with their midpoints.
 */
export function rimSources(ring: AtollRing, headTauHours?: number): LagoonSource[] {
  const count = ring.samples.length;
  if (count < 3 || ring.level.length === 0) return [];
  const flows = ring.samples.map((sample, index) => {
    const hours = ring.series[index];
    if (!hours) return null;
    return flowByTime(
      hours,
      netFlowSeries({ hours, inwardBearingDeg: sample.inwardDeg, ringLevel: ring.level, headTauHours }),
    );
  });
  let perimeter = 0;
  for (let index = 0; index < count; index += 1) perimeter += distanceKm(ring.samples[index].on, ring.samples[(index + 1) % count].on);
  const weightKm = perimeter / (2 * count);
  const sources: LagoonSource[] = [];
  for (let index = 0; index < count; index += 1) {
    const here = flows[index];
    if (!here) continue;
    const point = ring.samples[index].on;
    sources.push({ lat: point.lat, lon: point.lon, weightKm, flow: here });
    const nextIndex = (index + 1) % count;
    const next = flows[nextIndex];
    if (!next) continue;
    const between = ring.samples[index].between;
    const mean = new Map<string, number>();
    for (const [time, value] of here) {
      const other = next.get(time);
      if (other != null) mean.set(time, (value + other) / 2);
    }
    sources.push({ lat: between.lat, lon: between.lon, weightKm, flow: mean });
  }
  return sources;
}

/**
 * The porous rim's openings with land taken out: each one's weight scaled by the share of its stretch of rim that has
 * no island behind it (`landBackedShares`). Water does not cross the rim through an island, so a stretch backed by
 * land is closed. Without this, at Addu, whose west and south rims are one chain of islands and causeways, the
 * equatorial jet's drift "entered" through Hithadhoo and Gan and held the lagoon sites one way, strong, all week.
 * An opening that is all land keeps a zero weight, so it still counts as present for lagoonVelocity's half-the-
 * openings test. Returned in the order given.
 */
export function openRimSources(sources: readonly LagoonSource[], rim: RimRing, islands: readonly RimRing[]): LagoonSource[] {
  const backed = landBackedShares(rim, sources, islands);
  return sources.map((source, index) => ({ ...source, weightKm: source.weightKm * (1 - backed[index]) }));
}

/**
 * Channel pins this close together are dives in one channel (a pass and its thila or corner), not two openings.
 * Checked on the catalog: every pair within 0.5 km sits in one channel (Embudhoo Express and Thila 0.08 km, Kandooma
 * Thila, Caves and Cocoa Corner, Fushifaru Kandu and Giri); from about 0.8 km neighbouring kandus start to pair up
 * (Felidhoo and Keyodhoo, 0.99 km).
 */
export const SAME_CHANNEL_KM = 0.5;
/** The widest one channel's pins may spread: neighbouring kandus pair up from about 0.8 km (Felidhoo–Keyodhoo 0.99). */
const CHANNEL_SPAN_KM = 0.8;

/**
 * Each channel pin's share of a channel's weight (CHANNEL_WEIGHT_KM unless given): pins chained within SAME_CHANNEL_KM
 * of each other are one channel and split its weight evenly, so a channel with three dive sites counts once, not three
 * times. A pin joins a group only when it is also within CHANNEL_SPAN_KM of every pin already in it, so a pin between
 * two neighbouring kandus cannot chain them into one. Each pin keeps its own net flow. Returned in the order given.
 */
export function channelWeights(points: readonly Point[], weightKm: number = CHANNEL_WEIGHT_KM): number[] {
  const groups: number[][] = [];
  const groupOf: number[] = [];
  // Pins with the most neighbours go first, then by position, so a pin between two others seeds their group and the
  // result does not depend on the order the pins are listed in.
  const neighbours = points.map(
    (point) => points.filter((other) => other !== point && distanceKm(other, point) <= SAME_CHANNEL_KM).length,
  );
  const order = points
    .map((_, index) => index)
    .sort(
      (a, b) =>
        neighbours[b] - neighbours[a] || points[a].lat - points[b].lat || points[a].lon - points[b].lon || a - b,
    );
  order.forEach((index) => {
    const point = points[index];
    const found = groups.findIndex(
      (members) =>
        members.some((member) => distanceKm(points[member], point) <= SAME_CHANNEL_KM) &&
        members.every((member) => distanceKm(points[member], point) <= CHANNEL_SPAN_KM),
    );
    if (found >= 0) {
      groups[found].push(index);
      groupOf[index] = found;
    } else {
      groupOf[index] = groups.push([index]) - 1;
    }
  });
  return points.map((_, index) => weightKm / groups[groupOf[index]].length);
}

/** How far from the outline a gap's inward normal is looked for, km (as the map's gaps, lib/flow-gaps.ts). */
const GAP_NORMAL_REACH_KM = 1.5;

/** A channel dive site's opening and the widths measured for its channel, for gapSources. */
export type ChannelOpening = { source: LagoonSource; widthM?: number };

/**
 * The lagoon's channel openings are the reef gaps of the outline, not the dive sites (owner, 20 Dec 2026: the
 * channels drive the exchange; a dive site in one only tells what its channel does). Each gap of data/openings.json
 * on the outline counts once, by its width in km, however many pins sit in it. A gap with catalog channel pins
 * (within GAP_SITE_KM of its edge, each with its nearest gap only) runs on their net flow, averaged hour by hour, and
 * keeps it as a channel opening (siteId, so the water budget leaves it alone); one with none runs the channel model on
 * the ring's series at the gap (seriesNear) and gives water back like the rest of the rim. A gap a reef flat bridges is
 * a sill, not a channel, and is left to the porous rim. A channel pin by no mapped gap (a cut the gap list misses)
 * stands for its channel: pins in one channel (channelWeights) share one opening as wide as their measured channel, or
 * CHANNEL_WEIGHT_KM where none is measured. `headTauHours` Infinity drops the head across the atoll at unpinned gaps,
 * as for the rim of a flow-only outline.
 */
export function gapSources(
  openings: readonly ReefOpening[],
  rim: RimRing,
  ring: AtollRing,
  channels: readonly ChannelOpening[],
  headTauHours?: number,
): LagoonSource[] {
  const gaps = openings
    .filter((opening) => !opening.reefFlatBridges)
    .map((opening) => ({ opening, inward: rimInwardBearing(opening, rim, GAP_NORMAL_REACH_KM), pins: [] as LagoonSource[] }));
  const edgeKm = (point: Point, opening: ReefOpening) => kmBetween(point, opening) - opening.widthM / 2000;
  const loose: ChannelOpening[] = [];
  for (const channel of channels) {
    let best: (typeof gaps)[number] | null = null;
    for (const gap of gaps) if (!best || edgeKm(channel.source, gap.opening) < edgeKm(channel.source, best.opening)) best = gap;
    if (best && edgeKm(channel.source, best.opening) <= GAP_SITE_KM) best.pins.push(channel.source);
    else loose.push(channel);
  }
  const sources: LagoonSource[] = [];
  for (const { opening, inward, pins } of gaps) {
    const weightKm = opening.widthM / 1000;
    if (pins.length > 0) {
      sources.push({
        lat: opening.lat,
        lon: opening.lon,
        weightKm,
        flow: meanFlow(pins.map((pin) => pin.flow)),
        siteId: pins[0].siteId,
        siteIds: pins.flatMap((pin) => pin.siteId ?? []),
      });
      continue;
    }
    if (inward == null) continue;
    const hours = seriesNear(opening, ring);
    if (!hours) continue;
    const flow = netFlowSeries({ hours, inwardBearingDeg: inward, ringLevel: ring.level, headTauHours });
    sources.push({ lat: opening.lat, lon: opening.lon, weightKm, flow: flowByTime(hours, flow) });
  }
  const shares = channelWeights(loose.map((channel) => channel.source), 1);
  loose.forEach((channel, index) => {
    const widthKm = channel.widthM != null && channel.widthM > 0 ? channel.widthM / 1000 : CHANNEL_WEIGHT_KM;
    sources.push({ ...channel.source, weightKm: widthKm * shares[index] });
  });
  return sources;
}

/**
 * The porous rim (rimSources, openRimSources) stands for every stretch of the outline not backed by land, the reef
 * gaps included, so once the gaps are openings of their own (gapSources) their width comes off the rim: each channel
 * opening's width is taken from the rim openings nearest it, the nearest first, the next taking what it has not
 * room for, so a stretch of rim is counted once, as reef flat or as gap. Returned in the order given; channel
 * openings unchanged.
 */
export function rimLessGaps(rim: readonly LagoonSource[], openings: readonly LagoonSource[]): LagoonSource[] {
  const left = rim.map((source) => source.weightKm);
  for (const opening of openings) {
    let owed = opening.weightKm;
    const nearest = rim
      .map((source, index) => ({ index, km: kmBetween(source, opening) }))
      .filter((item) => left[item.index] > 0)
      .sort((a, b) => a.km - b.km);
    for (const { index } of nearest) {
      if (!(owed > 0)) break;
      const taken = Math.min(owed, left[index]);
      left[index] -= taken;
      owed -= taken;
    }
  }
  return rim.map((source, index) => ({ ...source, weightKm: left[index] }));
}

/** Hour by hour mean of several flows, over the hours each has. */
function meanFlow(flows: readonly ReadonlyMap<string, number>[]): Map<string, number> {
  if (flows.length === 1) return new Map(flows[0]);
  const sum = new Map<string, { total: number; count: number }>();
  for (const flow of flows) {
    for (const [time, value] of flow) {
      const item = sum.get(time) ?? { total: 0, count: 0 };
      item.total += value;
      item.count += 1;
      sum.set(time, item);
    }
  }
  return new Map([...sum].map(([time, { total, count }]) => [time, total / count]));
}

/** Hours each side of an hour over which the lagoon's net exchange must come to nothing (balancedSources): 25 in all. */
const BALANCE_HALF_HOURS = 12;
const HOUR_MS = 60 * 60 * 1000;

/** Which openings an hour has and which of them take the correction, as a key: one letter per opening, in order. */
function presenceKey(openings: readonly LagoonSource[], time: string, takers: ReadonlySet<LagoonSource>): string {
  return openings.map((source) => (!source.flow.has(time) ? "-" : takers.has(source) ? "T" : "p")).join("");
}

/**
 * The openings with the lagoon's water budget closed. Water in must equal water out over a tide or two, or the lagoon
 * would rise for good. Real atolls do this by setting up: windward reef flats and passes take water in, the lagoon
 * stands a few centimetres above the sea, and the lee passes carry it out (Rocas Atoll; Cocos Keeling; Callaghan et
 * al. 2006). The openings as modelled do not: catalog channel pins cluster on the east rims, each a 2 km opening
 * with the monsoon pushing in, and nothing on the lee carries their water out. In the first NE-monsoon week (6 Dec
 * 2026) the mean net exchange into North Malé was 0.42 of its tidal swing and into Baa 0.69.
 *
 * So each hour's correction is the net exchange of the openings present at that hour over the 25 clock hours
 * centred on it, per km of the rim openings among them, and the rim openings give it back: a uniform setup of the
 * lagoon, to first order, let out over the reef flats and unpinned gaps. Channel dive sites keep their own
 * model flow (before reports), so the lagoon no longer turns a channel opening against the channel's own model
 * (with the correction on the channels too, 2.8 % of North Malé's channel hours flipped in the first NE-monsoon
 * week). A channel page shifted by its reports, or a lagoon site summing every opening, can still differ. Only an hour with no rim opening present corrects the channels. The window reads only the
 * openings present at the hour corrected, and counts only if each of them has all 25 hours, so a channel whose series
 * ends early (series are refreshed at different times) neither counts its inflow after it ends nor is taken out of
 * the others. An hour whose window runs off the series (the first and last 12) takes the nearest full window, read
 * over its own openings all the same: a short window would not cancel the tide's own exchange, which a full 25
 * hours does. Returned in the order given; an hour with no full window for its openings, and every opening with no
 * weight, unchanged.
 */
export function balancedSources(sources: readonly LagoonSource[]): LagoonSource[] {
  const weighted = sources.filter((source) => source.weightKm > 0);
  const times = [...new Set(weighted.flatMap((source) => [...source.flow.keys()]))].sort();
  if (times.length === 0) return [...sources];
  const ms = times.map((time) => parseWall(time));
  const reach = BALANCE_HALF_HOURS * HOUR_MS;
  // Each hour's ±12 h window as an index range of the sorted times.
  const from: number[] = [];
  const to: number[] = [];
  for (let index = 0, lo = 0, hi = 0; index < times.length; index += 1) {
    while (ms[index] - ms[lo] > reach) lo += 1;
    if (hi < index) hi = index;
    while (hi + 1 < times.length && ms[hi + 1] - ms[index] <= reach) hi += 1;
    from.push(lo);
    to.push(hi);
  }
  // Hours with the same openings present share one set of windows: worked out once per set.
  const groups = new Map<string, { present: LagoonSource[]; takers: ReadonlySet<LagoonSource>; hours: number[] }>();
  times.forEach((time, index) => {
    const present = weighted.filter((source) => source.flow.has(time));
    // The rim takes the correction; the channels keep their own forecast's flow, so a lagoon site by a channel never
    // reads it running the other way from its page. Only with no rim present do the channels take it.
    const rim = present.filter(isRimOpening);
    const takers = new Set(rim.length > 0 ? rim : present);
    const key = presenceKey(weighted, time, takers);
    const group = groups.get(key) ?? { present, takers, hours: [] };
    group.hours.push(index);
    groups.set(key, group);
  });
  const offset = new Map<string, number>();
  const takersAt = new Map<string, ReadonlySet<LagoonSource>>();
  for (const { present, takers, hours } of groups.values()) {
    // Net exchange of these openings over each centre's 25 clock hours, per km of those taking it; null unless all
    // 25 have one.
    // Worked out only for the centres asked about: each hour's own and, if that is not full, the nearest full one.
    const known = new Map<number, number | null>();
    const perKmAt = (center: number): number | null => {
      if (!known.has(center)) known.set(center, windowPerKm(center));
      return known.get(center) ?? null;
    };
    const windowPerKm = (center: number): number | null => {
      if (to[center] - from[center] !== 2 * BALANCE_HALF_HOURS) return null;
      let exchange = 0;
      let weightKm = 0;
      // Every opening present at the hour corrected must have all 25 hours here: an opening with part of a window
      // would leave its tide uncancelled and lay the others' exchange on too few of its hours.
      for (let other = from[center]; other <= to[center]; other += 1) {
        for (const source of present) {
          const value = source.flow.get(times[other]);
          if (value == null) return null;
          exchange += value * source.weightKm;
          if (takers.has(source)) weightKm += source.weightKm;
        }
      }
      return weightKm > 0 ? exchange / weightKm : null;
    };
    for (const index of hours) {
      // The hour's own window, else the nearest full one (read over this hour's openings all the same).
      let best: number | null = null;
      for (let step = 0; step < times.length && best == null; step += 1) {
        const candidates = [index - step, index + step].filter((at) => at >= 0 && at < times.length && perKmAt(at) != null);
        if (candidates.length > 0) {
          best = candidates.reduce((a, b) => (Math.abs(ms[b] - ms[index]) < Math.abs(ms[a] - ms[index]) ? b : a));
        }
      }
      if (best != null) offset.set(times[index], perKmAt(best) as number);
      takersAt.set(times[index], takers);
    }
  }
  // Openings with no weight carry none of the exchange, so none of its correction: returned as they came.
  return sources.map((source) =>
    source.weightKm > 0
      ? {
          ...source,
          flow: new Map(
            [...source.flow].map(([time, value]) => [time, takersAt.get(time)?.has(source) ? value - (offset.get(time) ?? 0) : value]),
          ),
        }
      : source,
  );
}

/** A known channel as an opening: its own net flow from the channel model, weighted CHANNEL_WEIGHT_KM, stamped with its site id. */
export function channelSource(
  site: Point & { id: string },
  hours: readonly MarineHour[],
  inwardBearingDeg: number,
  ringLevel: AtollRing["level"] | undefined,
  weightKm: number = CHANNEL_WEIGHT_KM,
  headTauHours?: number,
): LagoonSource {
  const flow = netFlowSeries({ hours: [...hours], inwardBearingDeg, ringLevel, headTauHours });
  return { lat: site.lat, lon: site.lon, weightKm, flow: flowByTime(hours, flow), siteId: site.id };
}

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
 * as a 2-D source, and the same water taken up evenly by the lagoon surface (the sink). East and north components.
 * Null when fewer than half the rim openings have that hour (half of all openings when there is no rim).
 */
export function lagoonVelocity(
  site: Point,
  sources: readonly LagoonSource[],
  time: string,
  sink?: LagoonSink,
): { east: number; north: number } | null {
  let east = 0;
  let north = 0;
  let present = 0;
  let rimCount = 0;
  let rimPresent = 0;
  let exchange = 0;
  for (const source of sources) {
    const onRim = isRimOpening(source);
    if (onRim) rimCount += 1;
    const q = source.flow.get(time);
    if (q == null) continue;
    present += 1;
    if (onRim) rimPresent += 1;
    exchange += q * source.weightKm;
    const dx = (site.lon - source.lon) * KM_PER_DEG_LON * Math.cos((site.lat * Math.PI) / 180);
    const dy = (site.lat - source.lat) * KM_PER_DEG_LAT;
    const r = Math.max(MIN_DISTANCE_KM, Math.hypot(dx, dy));
    const scale = (q * source.weightKm) / (2 * Math.PI * r * r);
    east += scale * dx;
    north += scale * dy;
  }
  // Half the rim at least (or, with no rim, half of all openings): a field from one side alone would be lopsided.
  // Counted on the rim, so a lagoon with many channel pins (Ari: 31 against 24 rim points) neither drops an hour
  // the rim alone has nor runs on channels alone.
  if (present === 0 || (rimCount > 0 ? rimPresent * 2 < rimCount : present * 2 < sources.length)) return null;
  if (sink && sink.areaKm2 > 0) {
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

export function lagoonStrength(speed: number): Strength {
  if (speed < LAGOON_BANDS.slack) return STRENGTHS[0];
  if (speed < LAGOON_BANDS.mild) return "mild";
  if (speed < LAGOON_BANDS.strong) return "strong";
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
): LagoonForecast {
  const flows = levels
    .map((level) => ({ level, u: lagoonVelocity(site, sources, level.time, sink) }))
    .filter((item): item is { level: { time: string; levelM: number }; u: { east: number; north: number } } => item.u != null);
  if (flows.length === 0) return { hours: [], axisDeg: null };
  const axisDeg = fixedAxisDeg ?? mainAxisDeg(flows.map((item) => item.u));
  const radians = (axisDeg * Math.PI) / 180;
  const hours = flows.map(({ level, u }) => {
    const along = u.east * Math.sin(radians) + u.north * Math.cos(radians);
    return {
      time: level.time,
      direction: along >= 0 ? ("incoming" as const) : ("outgoing" as const),
      strength: lagoonStrength(Math.abs(along) * depthFactor),
      confidence: "low" as const,
      levelM: level.levelM,
    };
  });
  return { hours, axisDeg };
}
