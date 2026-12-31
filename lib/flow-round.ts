/**
 * How the sea's current presses on each side of an atoll it runs round. The atoll is taken as the ellipse that is as long,
 * as wide and as turned as it: the water's way round that is known in full (potential flow), and a current along a
 * long atoll goes by nearly undisturbed where one round a circle has to run twice as fast. Bays and headlands do not count:
 * water stands in the bays, and a place in one is pressed like the side it is in.
 *
 * Up to model 61 every atoll was a circle and a place's side was read from the way its own reef faced. Down
 * Thiladhunmathi's east side, 140 km long with a bay in it, that swung from +3 cm to -2 and back within 40 km, and the
 * lagoon ran in a loop between the two at a knot. At Huvadhoo, nearly round, both do as well against the flow
 * simulation; the outline's every corner (a panel method) did worse there. HYDRODYNAMICS_PLAN.md § 4.17.
 */
import { longWay } from "./lagoon-parts";
import { KM_PER_DEG_LAT, KM_PER_DEG_LON, type RimRing } from "./rim";

/** The fastest water runs along a side over the current the atoll stands in: a circle's 2. Round a sharper end it lets go of the reef. */
const TOP_SPEED_UP = 2;

/** An outline's ellipse: its middle, half its length and half its width in km, and which way its length runs (a unit vector, east and north). */
export type AtollEllipse = { lat: number; lon: number; longKm: number; shortKm: number; east: number; north: number };

/** The ellipse whose area is spread out as the outline's is. Null for an outline with no area. */
export function atollEllipse(rim: RimRing): AtollEllipse | null {
  if (rim.length < 4) return null;
  const [lat0, lon0] = rim[0];
  const kmLon = KM_PER_DEG_LON * Math.cos((lat0 * Math.PI) / 180);
  const { middle, along, spreads } = longWay(rim.map(([lat, lon]) => [(lon - lon0) * kmLon, (lat - lat0) * KM_PER_DEG_LAT]));
  // An ellipse's variance along an axis is a quarter of its half-length squared.
  const [longKm, shortKm] = spreads.map((spread) => 2 * Math.sqrt(spread));
  if (!(shortKm > 0) || !Number.isFinite(longKm)) return null;
  return { lat: lat0 + middle[1] / KM_PER_DEG_LAT, lon: lon0 + middle[0] / kmLon, longKm, shortKm, east: along[0], north: along[1] };
}

/**
 * The current's pressure at a place on the atoll's side, in velocity heads (U²/2g), for a current of any speed running
 * `eastMs`, `northMs`: 1 less the square of how much faster the water runs along the side there, and the wake's part, 1
 * where the current meets the atoll to -1 where it leaves it. A constant all round drives nothing. Round a circle it is
 * 1 − 4·sin² + cos of the turn from the current's way in.
 */
export function pressureRoundEllipse({ lat, lon, longKm, shortKm, east, north }: AtollEllipse, place: { lat: number; lon: number }, eastMs: number, northMs: number): number {
  const speed = Math.hypot(eastMs, northMs);
  if (!(speed > 0)) return 0;
  const x = (place.lon - lon) * KM_PER_DEG_LON * Math.cos((lat * Math.PI) / 180);
  const y = (place.lat - lat) * KM_PER_DEG_LAT;
  // The place on the ellipse, by the angle a circle squeezed into it had, and the current, both along and across it.
  const at = Math.atan2((y * east - x * north) / shortKm, (x * east + y * north) / longKm);
  const [cos, sin] = [Math.cos(at), Math.sin(at)];
  const along = (eastMs * east + northMs * north) / speed;
  const across = (northMs * east - eastMs * north) / speed;
  const speedUp = ((longKm + shortKm) * (sin * along - cos * across)) / Math.hypot(longKm * sin, shortKm * cos);
  const wake = -(longKm * cos * along + shortKm * sin * across) / Math.hypot(longKm * along, shortKm * across);
  return 1 - Math.min(speedUp * speedUp, TOP_SPEED_UP * TOP_SPEED_UP) + wake;
}
