import type { SiteNowcast } from "./nowcast";
import type { Confidence, Direction, HourForecast, Strength } from "./types";

/**
 * Every site's forecast for about a week, as the map's time picker takes it: one letter an hour, so 345 sites' week is
 * a few kilobytes on the way. Shared by the server, which writes it (lib/nowcast-cache.ts), and the map, which reads it.
 */
export type WeekSite = Pick<
  SiteNowcast,
  "siteId" | "inwardBearingDeg" | "outgoingBearingDeg" | "bearingSource" | "forecastRoute" | "alongHeadingDeg" | "stale" | "fetchedAt"
> & {
  /** The first letter's Maldives wall hour, "YYYY-MM-DDTHH:00". Null when the site has no hours. */
  from: string | null;
  /** A letter per hour from `from` on; "." where that hour has no forecast. */
  codes: string;
};

/** What a map arrow needs of an hour. */
export type WeekHour = Pick<HourForecast, "direction" | "strength" | "confidence">;

const DIRECTIONS: readonly Direction[] = ["incoming", "outgoing"];
const STRENGTHS: readonly Strength[] = ["slack", "mild", "strong", "too_strong"];
const CONFIDENCES: readonly Confidence[] = ["low", "medium", "high"];
const NONE = ".";
const HOUR_MS = 60 * 60 * 1000;
/** No series runs longer; one that says so holds a broken time, and is not written out hour by hour. */
const MAX_HOURS = 24 * 31;

/** Hours since 1970 of a wall hour, read as if it were UTC. NaN when it does not parse. */
function hourNumber(wall: string): number {
  return Date.parse(`${wall.slice(0, 13)}:00Z`) / HOUR_MS;
}

/** The wall hour `hours` after `wall`, "YYYY-MM-DDTHH:00". */
export function addWallHours(wall: string, hours: number): string {
  return new Date((hourNumber(wall) + hours) * HOUR_MS).toISOString().slice(0, 16);
}

/** How many hours after `from` a wall hour is. */
export function wallHoursBetween(from: string, to: string): number {
  return hourNumber(to) - hourNumber(from);
}

function letter(hour: WeekHour): string {
  const place =
    (DIRECTIONS.indexOf(hour.direction) * STRENGTHS.length + STRENGTHS.indexOf(hour.strength)) * CONFIDENCES.length +
    CONFIDENCES.indexOf(hour.confidence);
  return String.fromCharCode(97 + place);
}

export function encodeWeek(hours: readonly HourForecast[]): Pick<WeekSite, "from" | "codes"> {
  if (hours.length === 0) return { from: null, codes: "" };
  const from = `${hours[0].time.slice(0, 13)}:00`;
  const codes: string[] = [];
  for (const hour of hours) {
    const at = wallHoursBetween(from, hour.time);
    if (!(at >= 0 && at < MAX_HOURS)) continue;
    while (codes.length < at) codes.push(NONE);
    codes[at] = letter(hour);
  }
  return { from, codes: codes.join("") };
}

/** The site's forecast for a wall hour, or null when it has none. */
export function weekHour(site: Pick<WeekSite, "from" | "codes">, wall: string): WeekHour | null {
  if (site.from == null) return null;
  const place = (site.codes.codePointAt(wallHoursBetween(site.from, wall)) ?? 0) - 97;
  if (!(place >= 0 && place < DIRECTIONS.length * STRENGTHS.length * CONFIDENCES.length)) return null;
  const band = Math.floor(place / CONFIDENCES.length);
  return {
    direction: DIRECTIONS[Math.floor(band / STRENGTHS.length)],
    strength: STRENGTHS[band % STRENGTHS.length],
    confidence: CONFIDENCES[place % CONFIDENCES.length],
  };
}

/** How many hours the picker offers from the start of `today` ("YYYY-MM-DD"): to the last hour any site has. */
export function weekLength(sites: Iterable<Pick<WeekSite, "from" | "codes">>, today: string): number {
  let length = 0;
  for (const { from, codes } of sites) {
    if (from != null) length = Math.max(length, wallHoursBetween(`${today}T00:00`, from) + codes.length);
  }
  return length;
}
