/**
 * The ocean series at any point on an outline, from the atoll's ring points: shared by the map's reef gaps
 * (lib/flow-gaps.ts) and the lagoon's openings (gapSources in lib/lagoon-flow.ts).
 */
import type { AtollRing } from "./atoll-ring";
import { withHarmonicTide } from "./harmonic-tide";
import { KM_PER_DEG_LAT, KM_PER_DEG_LON } from "./rim";
import type { MarineHour } from "./types";

/** A catalog channel site this close to a gap's edge is that gap: its forecast and reports speak for the whole gap, km. */
export const GAP_SITE_KM = 0.6;

/** Kilometres between two points, flat earth at their mean latitude. */
export function kmBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const kmLon = KM_PER_DEG_LON * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.hypot((a.lat - b.lat) * KM_PER_DEG_LAT, (a.lon - b.lon) * kmLon);
}

/**
 * Two series blended hour by hour with weights summing to 1: sea level as a weighted mean, the current as a weighted
 * mean of its east and north parts. An hour either series lacks takes the other's. The harmonic tide is left off: a
 * blend of two points' tides steps where one series starts before the other, so the caller works it out at the
 * blend's own point (withHarmonicTide, as seriesNear does).
 */
export function blendHours(a: readonly MarineHour[], b: readonly MarineHour[], weightA: number): MarineHour[] {
  const byTime = new Map(b.map((hour) => [hour.time, hour]));
  return a.map((hour) => {
    const other = byTime.get(hour.time);
    if (!other) {
      const bare = { ...hour };
      delete bare.tideM;
      return bare;
    }
    const mix = (x: number | null, y: number | null) =>
      x == null ? y : y == null ? x : x * weightA + y * (1 - weightA);
    const parts = (item: MarineHour) =>
      item.currentVelocityMs == null || item.currentDirectionDeg == null
        ? null
        : [
            item.currentVelocityMs * Math.sin((item.currentDirectionDeg * Math.PI) / 180),
            item.currentVelocityMs * Math.cos((item.currentDirectionDeg * Math.PI) / 180),
          ];
    const pa = parts(hour);
    const pb = parts(other);
    let velocity: number | null = null;
    let direction: number | null = null;
    const blended = pa && pb ? [pa[0] * weightA + pb[0] * (1 - weightA), pa[1] * weightA + pb[1] * (1 - weightA)] : pa ?? pb;
    if (blended) {
      velocity = Math.hypot(blended[0], blended[1]);
      direction = ((Math.atan2(blended[0], blended[1]) * 180) / Math.PI + 360) % 360;
    }
    return {
      time: hour.time,
      seaLevelM: mix(hour.seaLevelM, other.seaLevelM),
      currentVelocityMs: velocity,
      currentDirectionDeg: direction,
    };
  });
}

/** The series at a point on the rim: the two nearest ring points that have one, blended by inverse distance. */
export function seriesNear(point: { lat: number; lon: number }, ring: AtollRing): MarineHour[] | null {
  const near = ring.samples
    .map((sample, index) => ({ km: kmBetween(point, sample.on), hours: ring.series[index] }))
    .filter((item): item is { km: number; hours: MarineHour[] } => item.hours != null && item.hours.length > 0)
    .sort((a, b) => a.km - b.km);
  if (near.length === 0) return null;
  const [first, second] = near;
  const hours =
    near.length === 1
      ? first.hours
      : blendHours(
          first.hours,
          second.hours,
          1 / Math.max(first.km, 0.1) / (1 / Math.max(first.km, 0.1) + 1 / Math.max(second.km, 0.1)),
        );
  // The harmonic tide is known at any point and hour, so it is worked out at the gap itself, not blended: where one
  // ring series starts a day before the other, a blend would step from one point's tide to the mix (a false slope).
  return withHarmonicTide(point.lat, point.lon, hours);
}

