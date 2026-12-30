import { parseWall } from "./forecast";
import { distanceKm } from "./geometry";
import type { MarineHour } from "./types";

/**
 * The ocean model's current comes on a grid of about 8 km, so two channels a few hundred metres apart can draw their
 * drift from different cells: one gets 0.3 m/s along its axis and runs in all week, the other gets none and turns with
 * every tide (Prisca Head and Prisca Corner, North Malé, Nov 2026). Neither cell knows the reef that well. Nor does the
 * rim's own turning tell two neighbours apart: 15 degrees between two channels 1.4 km apart had one run out all week
 * beside one running in (Meedhuffushi and Meedhoo, Dhaalu, Dec 2026). The ocean current pushes water across a rim by
 * the sea level it piles up there, and that varies over the size of the atoll, not from one opening to the next.
 *
 * So what a channel shares with its neighbours is the push itself: each one's current is taken along the way its own
 * side of the atoll faces (its push bearing), and a channel's push is the mean of its own and theirs, weighted by
 * driftWeight. A lone channel keeps its own. The tide and sea level stay the channel's own; only the current is shared.
 */
export const PUSH_SHARE_SIGMA_KM = 5;
/** Channels further apart than this share nothing (weight under 6%). */
export const PUSH_SHARE_MAX_KM = 12;

/** A neighbour's series, its current already turned onto the channel's bearing (pushedOnBearing), and its weight. */
export type DriftSample = { weight: number; hours: readonly MarineHour[] };

/**
 * A lender's series can end earlier or start later than the site's: series are refreshed at different times. Past
 * either end, for up to this long, it lends the mean of its 25 hours at that end, so the weights hold steady to the
 * end of the week instead of the site falling back to its own cell. Its tide averages out over 25 hours.
 */
export const DRIFT_EDGE_HOLD_HOURS = 48;
const EDGE_MEAN_HOURS = 25;
const HOUR_MS = 60 * 60 * 1000;

/**
 * A neighbour's weight: a Gaussian of the distance between the channels, times the cosine of the turn between the ways
 * their sides of the atoll face. 1 for a channel at the same place facing the same way; 0 past the cut-off, and for one
 * facing 90 degrees or more another way: the far side of a narrow atoll is not pushed as this one is.
 */
export function driftWeight(distance: number, turnDeg: number): number {
  if (!(distance <= PUSH_SHARE_MAX_KM)) return 0;
  const facing = Math.max(0, Math.cos((turnDeg * Math.PI) / 180));
  return facing * Math.exp(-(distance * distance) / (2 * PUSH_SHARE_SIGMA_KM * PUSH_SHARE_SIGMA_KM));
}

/**
 * The channel's hours with each hour's current replaced by the weighted vector mean of its own current (weight 1) and
 * the neighbours' current at the same hour. An hour where the channel has no current takes the neighbours' mean alone,
 * and keeps none only when no neighbour lends then either (the seasonal curve stands in later). A neighbour lends at an
 * hour it has, or past the ends of its series for up to DRIFT_EDGE_HOLD_HOURS its 25-hour mean at that end; otherwise it
 * lends nothing that hour. Sea level is untouched.
 */
export function smoothedDriftHours(own: readonly MarineHour[], neighbours: readonly DriftSample[]): MarineHour[] {
  const others = neighbours
    .map((sample) => ({ weight: sample.weight, lend: currentLookup(sample.hours) }))
    .filter((item) => item.weight > 0 && item.lend != null);
  if (others.length === 0) return [...own];
  return own.map((hour) => {
    // A cell with no current at this hour (masked near the reef) takes its neighbours' alone, not the seasonal curve.
    const mine = currentVector(hour);
    const weight = mine ? 1 : 0;
    let east = mine ? weight * mine.east : 0;
    let north = mine ? weight * mine.north : 0;
    let total = weight;
    for (const other of others) {
      const theirs = other.lend!(hour.time);
      if (!theirs) continue;
      east += other.weight * theirs.east;
      north += other.weight * theirs.north;
      total += other.weight;
    }
    if (!(total > 0)) return hour;
    return withCurrent(hour, { east: east / total, north: north / total });
  });
}

function withCurrent(hour: MarineHour, { east, north }: Vector): MarineHour {
  const speed = Math.hypot(east, north);
  return { ...hour, currentVelocityMs: speed, currentDirectionDeg: speed > 0 ? ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360 : 0 };
}

/**
 * The hours with each current turned so that its component along `bearing` is the one along `pushBearing`: the
 * through-flow (projected on the channel's own bearing) then pushes as on the way its side of the atoll faces. The
 * component across the bearing is kept.
 */
export function pushedOnBearing(hours: readonly MarineHour[], bearing: number, pushBearing: number): MarineHour[] {
  const from = unit(bearing);
  const to = unit(pushBearing);
  return hours.map((hour) => {
    const current = currentVector(hour);
    if (!current) return hour;
    const by = along(current, to) - along(current, from);
    return by === 0 ? hour : withCurrent(hour, { east: current.east + by * from.east, north: current.north + by * from.north });
  });
}

/** One of a small lagoon's channels: its own series (empty when it has none), its push bearing and the size of its opening. */
export type LagoonChannel = { lat: number; lon: number; hours: readonly MarineHour[]; pushDeg: number; areaM2: number };

/**
 * A channel's hours, its push already shared with its neighbours, less the mean push of every channel of its lagoon,
 * weighted by the size of their openings: what the ocean current drives in through some of them leaves through the
 * others. A lagoon a few kilometres across with reef all round has no other way out, and it levels within minutes, so
 * water piled up by one side's current stands at every channel. Before, all of Rasdhoo's ran in at 3 knots for most of
 * the week with no way out (Dec 2026). The mean is that of the shared pushes: each channel's own current weighted by
 * its share in all of them, so the pushes times the openings add up to nothing. At an hour a channel's series does not
 * have, it counts as a neighbour's does in smoothedDriftHours; where those with a current then make up less than half of
 * the openings, the last mean known stands in, so the push does not jump where old series stop; before any, it stays as it is. A channel with no current at any hour, its own or a
 * neighbour's, then gets a still one: the others already balance without it, and the seasonal curve would push water in
 * on top. One that lacks some hours keeps the gap, which the forecast fills with its nearest drift.
 */
export function lessMeanPush(hours: readonly MarineHour[], bearing: number, channels: readonly LagoonChannel[]): MarineHour[] {
  const lenders = channels.map((channel) => ({ ...channel, toward: unit(channel.pushDeg), lend: currentLookup(channel.hours) }));
  const weights = channels.map((taker) =>
    channels.map((lender) => (lender === taker ? 1 : driftWeight(distanceKm(lender, taker), lender.pushDeg - taker.pushDeg))),
  );
  const areaM2 = channels.reduce((sum, channel) => sum + channel.areaM2, 0);
  /** Each lender's share in the mean while only those marked have a current; null when they are too few. Kept by the marks. */
  const known = new Map<string, number[] | null>();
  const sharesOf = (has: readonly boolean[]): number[] | null => {
    const key = has.map(Number).join("");
    let shares = known.get(key);
    if (shares === undefined) {
      shares = null;
      if (channels.reduce((sum, channel, index) => sum + (has[index] ? channel.areaM2 : 0), 0) >= areaM2 / 2) {
        const sums = channels.map(() => 0);
        let taken = 0;
        channels.forEach((taker, at) => {
          const total = weights[at].reduce((sum, weight, index) => sum + (has[index] ? weight : 0), 0);
          if (!(total > 0)) return;
          taken += taker.areaM2;
          weights[at].forEach((weight, index) => (sums[index] += has[index] ? (taker.areaM2 * weight) / total : 0));
        });
        if (taken > 0) shares = sums.map((sum) => sum / taken);
      }
      known.set(key, shares);
    }
    return shares;
  };
  const toward = unit(bearing);
  const none = hours.every((hour) => !currentVector(hour));
  let mean: number | null = null;
  return hours.map((hour) => {
    const currents = lenders.map((lender) => lender.lend?.(hour.time) ?? null);
    const shares = sharesOf(currents.map((current) => current != null));
    if (shares) mean = currents.reduce((sum, current, index) => sum + (current ? shares[index] * along(current, lenders[index].toward) : 0), 0);
    if (mean == null) return hour;
    const own = currentVector(hour);
    if (!own) return none ? { ...hour, currentVelocityMs: 0, currentDirectionDeg: 0 } : hour;
    return withCurrent(hour, { east: own.east - mean * toward.east, north: own.north - mean * toward.north });
  });
}

const unit = (deg: number): Vector => ({ east: Math.sin((deg * Math.PI) / 180), north: Math.cos((deg * Math.PI) / 180) });
const along = (current: Vector, toward: Vector): number => current.east * toward.east + current.north * toward.north;

type Vector = { east: number; north: number };

/**
 * A lookup of a neighbour's current by hour. Inside its series it gives the hour's own current, or null where that
 * hour has none (masked); past either end of the series, for up to DRIFT_EDGE_HOLD_HOURS, the mean of the 25 hours
 * with a current at that end. Null when the series has no current at all.
 */
function currentLookup(hours: readonly MarineHour[]): ((time: string) => Vector | null) | null {
  const byTime = currentByTime(hours);
  const times = [...byTime.keys()].sort();
  if (times.length === 0) return null;
  const mean = (picked: readonly string[]): Vector => {
    let east = 0;
    let north = 0;
    for (const time of picked) {
      east += byTime.get(time)!.east;
      north += byTime.get(time)!.north;
    }
    return { east: east / picked.length, north: north / picked.length };
  };
  // The series' own ends, its hours without a current included: a masked hour inside it lends nothing.
  const spanMs = hours.map((hour) => parseWall(hour.time)).filter((ms) => Number.isFinite(ms));
  const firstMs = Math.min(...spanMs);
  const lastMs = Math.max(...spanMs);
  const head = mean(times.slice(0, EDGE_MEAN_HOURS));
  const tail = mean(times.slice(-EDGE_MEAN_HOURS));
  const holdMs = DRIFT_EDGE_HOLD_HOURS * HOUR_MS;
  return (time) => {
    const exact = byTime.get(time);
    if (exact) return exact;
    const at = parseWall(time);
    if (!Number.isFinite(at)) return null;
    if (at > lastMs && at - lastMs <= holdMs) return tail;
    if (at < firstMs && firstMs - at <= holdMs) return head;
    return null;
  };
}

function currentVector(hour: MarineHour): Vector | null {
  const speed = hour.currentVelocityMs;
  const direction = hour.currentDirectionDeg;
  if (speed == null || direction == null || !Number.isFinite(speed) || !Number.isFinite(direction)) return null;
  const radians = (direction * Math.PI) / 180;
  return { east: speed * Math.sin(radians), north: speed * Math.cos(radians) };
}

function currentByTime(hours: readonly MarineHour[]): Map<string, Vector> {
  const map = new Map<string, Vector>();
  for (const hour of hours) {
    const vector = currentVector(hour);
    if (vector) map.set(hour.time, vector);
  }
  return map;
}
