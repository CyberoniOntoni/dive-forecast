import { bearingDeg, distanceKm, type LatLon } from "./geometry";

/** The limits and words for divers' pin moves (lib/pin-moves.ts), with no heavy imports, so the form can use them. */

/** The diver's note to the moderators, and a moderator's reason for a rejection. */
export const PIN_NOTE_MAX = 300;
/** A move shorter than this is the same spot: the pin is not wrong. Metres. */
export const PIN_MOVE_MIN_M = 10;
/** A "wrong pin" is wrong by a reef or a channel, not by an atoll: farther than this is another site. Kilometres. */
export const PIN_MOVE_MAX_KM = 10;
/** Moves one diver can have waiting for review at once, over all sites. */
export const PENDING_MOVES_MAX = 10;
/** New moves one diver can ask for in 24 hours (changing one still waiting is not a new one). */
export const MOVES_PER_DAY = 10;
/** A withdraw that came too late: a moderator looked at the request (or it was withdrawn) in the meantime. */
export const MOVE_ALREADY_LOOKED_AT = "That request was already looked at.";
/** Two pins closer than this stand on the same spot (an applied catalog move, a pin unchanged since). Metres. */
export const SAME_SPOT_M = 5;

/** "350 m" or "1.4 km": how far a move takes the pin. */
export function moveDistanceLabel(metres: number): string {
  if (metres < 1000) return `${Math.round(metres)} m`;
  return `${(metres / 1000).toFixed(metres < 10_000 ? 1 : 0)} km`;
}

/** The compass point a move heads toward, from its bearing in degrees: "north-east". */
export function moveDirectionLabel(bearingDeg: number): string {
  const names = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
  return names[Math.round((((bearingDeg % 360) + 360) % 360) / 45) % 8];
}

/** "4.17312, 73.44521": a spot as the forms and the moderators read it. */
export function spotLabel(spot: { lat: number; lon: number }): string {
  return `${spot.lat.toFixed(5)}, ${spot.lon.toFixed(5)}`;
}

/** Metres between two spots. */
export function metresBetween(a: LatLon, b: LatLon): number {
  return distanceKm(a, b) * 1000;
}

/** Why a move from `from` to `to` is not one to ask for, or null when it is. */
export function moveDistanceRefusal(from: LatLon, to: LatLon): string | null {
  const metres = metresBetween(from, to);
  if (metres < PIN_MOVE_MIN_M) return "That is where the pin is already. Put it where the site is.";
  if (metres > PIN_MOVE_MAX_KM * 1000) return `That is over ${PIN_MOVE_MAX_KM} km away: add it as a new site instead.`;
  return null;
}

/** "350 m north-east": how far and which way a move takes the pin. */
export function moveSummary(from: LatLon, to: LatLon): string {
  return `${moveDistanceLabel(metresBetween(from, to))} ${moveDirectionLabel(bearingDeg(from, to))}`;
}
