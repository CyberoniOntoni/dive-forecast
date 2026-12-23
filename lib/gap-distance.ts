import { KM_PER_DEG_LAT, KM_PER_DEG_LON } from "./rim";

/** A catalog channel site this close to a gap's edge is that gap: its forecast and reports speak for the whole gap, km. */
export const GAP_SITE_KM = 0.6;

/** Kilometres between two points, flat earth at their mean latitude. */
export function kmBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const kmLon = KM_PER_DEG_LON * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.hypot((a.lat - b.lat) * KM_PER_DEG_LAT, (a.lon - b.lon) * kmLon);
}
