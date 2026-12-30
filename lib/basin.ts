/**
 * An atoll's lagoon as one body of water. Every hour it has one level, and the water that comes in through all its
 * openings, less what leaves, is what the tide lifts it by:
 *
 *   sum over the openings of  area × speed  =  lagoon area × the tide's rise
 *
 * Through each opening the water runs at the speed its level difference drives (Bernoulli, and quadratic bed friction
 * alike): speed = C·√(2g·|outside − lagoon|), toward the lower side. The sea stands higher outside one opening than
 * another by the current that runs at that side of the atoll, by the ocean model's mean sea level there, and by the
 * tide reaching one side before the other (openingHead). The one unknown, the lagoon's level, follows. Up to model 59 each
 * channel ran on its own tide slope and push, graded against its own peak, and nothing made the water in equal the water
 * out: the speeds shown would have filled a lagoon by 0.6 to 8 m an hour where the tide lifts it 0.17 at most.
 */
import { driftWeight } from "./drift-smoothing";
import { inwardDriftMs, meanSeaLevels, parseWall, tideLevels } from "./forecast";
import { distanceKm } from "./geometry";
import type { MarineHour } from "./types";

const GRAVITY = 9.81;
/** Discharge coefficient of an opening: friction and the jet's contraction hold it under the frictionless speed. */
export const DISCHARGE = 0.8;
/**
 * How high the current piles water against a side of the atoll, in velocity heads (u·|u|/2g) of the 25-hour mean current
 * running at it. 1 is a current brought to rest; the ocean model's 8 km cells, a few kilometres off, read the current
 * already slowed by the atoll. Set with TIDE_SIDE_SHARE against a flow simulation of Huvadhoo (25-26 Dec 2026): the
 * match is as good from 2 to 6.
 */
export const CURRENT_HEADS = 3;
/**
 * The share of the harmonic tide's difference between one side and the ring's mean that stands at an opening. The
 * constants are carried along the chain between three gauges, so half of a difference across one atoll is their error.
 */
export const TIDE_SIDE_SHARE = 0.5;
/** Openings farther than this from any with a series take the mean of all of them, km (e-folding of their weights). */
const FAR_KM = 8;
const HOUR_MS = 60 * 60 * 1000;

/** Where a head is read: an opening's own sample point, or a ring point's. `pushDeg` is the way its side of the atoll faces. */
export type HeadPlace = { lat: number; lon: number; pushDeg: number; hours: readonly MarineHour[] };
/** A place the water crosses the rim: a channel or a stretch of open rim. */
export type BasinOpening = { lat: number; lon: number; pushDeg: number; areaM2: number };

export type Basin = {
  /** Section-mean speed by hour through an opening here, m/s, positive in. Empty where no head is known. */
  speedsAt(place: Omit<BasinOpening, "areaM2">): Map<string, number>;
  /** How fast the tide lifts the lagoon, metres per hour, at each hour the basin is solved for. */
  riseMh: ReadonlyMap<string, number>;
};

/** The speed a level difference drives through an opening, m/s, with its sign. */
export function openingSpeed(headM: number): number {
  return DISCHARGE * Math.sign(headM) * Math.sqrt(2 * GRAVITY * Math.abs(headM));
}

/** A place's own head over the ring's mean, by hour, metres. */
function openingHead(place: HeadPlace, ringMean: ReadonlyMap<string, number>, ringTide: ReadonlyMap<string, number>): Map<string, number> {
  const drift = inwardDriftMs(place.hours, place.pushDeg);
  const mean = meanSeaLevels(place.hours);
  const tide = onTheHour(place.hours);
  const heads = new Map<string, number>();
  place.hours.forEach(({ time }, index) => {
    const u = drift[index];
    const level = mean[index];
    const across = ringMean.get(time);
    if (u == null || level == null || across == null) return;
    const here = tide[index];
    const round = ringTide.get(time);
    const side = here != null && round != null ? TIDE_SIDE_SHARE * (here - round) : 0;
    heads.set(time, (CURRENT_HEADS * u * Math.abs(u)) / (2 * GRAVITY) + (level - across) + side);
  });
  return heads;
}

/** The tide on the hour: tideLevels runs half an hour ahead, so the mean with the hour before. Null at the first. */
function onTheHour(hours: readonly MarineHour[]): (number | null)[] {
  const levels = tideLevels(hours);
  return levels.map((level, index) => {
    const before = index > 0 ? levels[index - 1] : null;
    return level == null || before == null ? null : (level + before) / 2;
  });
}

/** The mean over the series that have each hour; an hour fewer than half of them have is left out. */
function meanByTime(series: readonly ReadonlyMap<string, number>[]): Map<string, number> {
  const sums = new Map<string, { sum: number; count: number }>();
  for (const values of series) {
    for (const [time, value] of values) {
      const entry = sums.get(time) ?? { sum: 0, count: 0 };
      entry.sum += value;
      entry.count += 1;
      sums.set(time, entry);
    }
  }
  return new Map([...sums].filter(([, { count }]) => count * 2 >= series.length).map(([time, { sum, count }]) => [time, sum / count]));
}

const byTime = (hours: readonly MarineHour[], values: readonly (number | null)[]): Map<string, number> =>
  new Map(hours.flatMap(({ time }, index) => (values[index] == null ? [] : [[time, values[index] as number] as const])));

/**
 * Solves the lagoon for every hour. `ring` is the sea round the outline (the ring points): its mean is the level heads
 * are measured from, and its mean tide lifts the lagoon. `places` are where heads are read: the channels and the ring
 * points. An opening's head is the mean of those near it that face its way (driftWeight), so two channels side by side
 * run alike; the ocean model's cells say no more than that. Null when no opening has a head, or there is no ring.
 */
export function solveBasin(input: { areaM2: number; ring: readonly HeadPlace[]; places: readonly HeadPlace[]; openings: readonly BasinOpening[] }): Basin | null {
  const { areaM2, ring, openings } = input;
  if (ring.length === 0 || openings.length === 0) return null;
  const ringMean = meanByTime(ring.map(({ hours }) => byTime(hours, meanSeaLevels(hours))));
  const ringTide = meanByTime(ring.map(({ hours }) => byTime(hours, onTheHour(hours))));
  const riseMh = new Map<string, number>();
  const aheadTide = meanByTime(ring.map(({ hours }) => byTime(hours, tideLevels(hours))));
  const times = [...aheadTide.keys()].sort();
  times.forEach((time, index) => {
    // The change from the hour before is the slope centred on this hour (slopeFromResidual).
    if (index > 0 && parseWall(time) - parseWall(times[index - 1]) === HOUR_MS) riseMh.set(time, aheadTide.get(time)! - aheadTide.get(times[index - 1])!);
  });
  const known = input.places.map((place) => ({ place, heads: openingHead(place, ringMean, ringTide) })).filter(({ heads }) => heads.size > 0);
  if (known.length === 0) return null;

  const headsAt = (at: Omit<BasinOpening, "areaM2">): Map<string, number> => {
    const near = known.map(({ place }) => driftWeight(distanceKm(place, at), place.pushDeg - at.pushDeg));
    const far = known.map(({ place }) => Math.exp(-distanceKm(place, at) / FAR_KM));
    const heads = new Map<string, number>();
    for (const time of riseMh.keys()) {
      const blend = (weights: readonly number[]) => {
        let sum = 0;
        let total = 0;
        known.forEach(({ heads: own }, index) => {
          const value = weights[index] > 0 ? own.get(time) : undefined;
          if (value === undefined) return;
          sum += weights[index] * value;
          total += weights[index];
        });
        return total > 0 ? sum / total : null;
      };
      const head = blend(near) ?? blend(far);
      if (head != null) heads.set(time, head);
    }
    return heads;
  };

  const drives = openings.map((opening) => ({ areaM2: opening.areaM2, heads: headsAt(opening) }));
  const lagoon = new Map<string, number>();
  for (const [time, rise] of riseMh) {
    const heads = drives.flatMap(({ areaM2: size, heads: own }) => {
      const head = own.get(time);
      return head === undefined ? [] : [{ size, head }];
    });
    if (heads.length > 0) lagoon.set(time, lagoonLevel(heads, (rise / 3600) * areaM2));
  }
  return {
    riseMh,
    speedsAt: (place) => new Map([...headsAt(place)].flatMap(([time, head]) => (lagoon.has(time) ? [[time, openingSpeed(head - lagoon.get(time)!)] as const] : []))),
  };
}

/** The lagoon level at which the openings together let `inflow` (m³/s) in: the inflow falls as the level rises, so by halving. */
function lagoonLevel(openings: readonly { size: number; head: number }[], inflow: number): number {
  let low = Infinity;
  let high = -Infinity;
  let total = 0;
  for (const { size, head } of openings) {
    low = Math.min(low, head);
    high = Math.max(high, head);
    total += size;
  }
  // At these ends every opening runs one way, at least as hard as the inflow needs.
  const reach = total > 0 ? (inflow / total / DISCHARGE) ** 2 / (2 * GRAVITY) : 0;
  low -= reach;
  high += reach;
  for (let step = 0; step < 60; step += 1) {
    const level = (low + high) / 2;
    let sum = 0;
    for (const { size, head } of openings) sum += size * openingSpeed(head - level);
    if (sum > inflow) low = level;
    else high = level;
  }
  return (low + high) / 2;
}
