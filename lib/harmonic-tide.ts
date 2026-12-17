import { dataFileReady, readDataFileIfPresent } from "./data-files";
import { parseWall } from "./forecast";
import { tideConstantsAt, tideResiduals, type TideConstants, type TideTable } from "./tide";
import type { MarineHour } from "./types";

/**
 * Puts the harmonic tide on a series' hours (MarineHour.tideM), from data/tide-constants.json. Every Open-Meteo series
 * gets it where it is fetched (lib/marine.ts), at the point it was fetched for. Without the file the hours are returned
 * unchanged and the forecast reads the tide from the feed's sea level, as before model 45.
 */

const HOUR_MS = 60 * 60 * 1000;
/** Maldives time is UTC+5 all year; series times are its wall clock. */
const MALDIVES_OFFSET_MS = 5 * HOUR_MS;
/** tideM is the tide half an hour after the hour (see MarineHour.tideM). */
const AHEAD_MS = HOUR_MS / 2;
/** Points whose constants are kept; cleared when full. A map load reads a few thousand. */
const CONSTANTS_MAX = 20_000;

let table: TideTable | null | undefined;
const constantsByPoint = new Map<string, TideConstants>();
/** The hours with the tide on, per series array and point, so a series shared by many loads is done once. */
const done = new WeakMap<readonly MarineHour[], Map<string, MarineHour[]>>();

/**
 * The constants table, or null when the build has none (or it does not read as one). On a worker before the data
 * files are loaded (every server action loads them first, lib/ready.ts) it is null for now and read again next time.
 */
export function tideTable(): TideTable | null {
  if (table !== undefined) return table;
  if (!dataFileReady("tide-constants.json")) return null;
  let parsed: unknown = null;
  try {
    const text = readDataFileIfPresent("tide-constants.json");
    parsed = text == null ? null : JSON.parse(text);
  } catch {
    // Unreadable now (a test's stand-in file system): go without, and try again next time.
    return null;
  }
  table = isTideTable(parsed) ? parsed : null;
  return table;
}

function isTideTable(value: unknown): value is TideTable {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<TideTable>;
  return (
    Array.isArray(candidate.constituents) &&
    Array.isArray(candidate.gauges) &&
    candidate.gauges.length > 0 &&
    candidate.gauges.every(
      (gauge) =>
        gauge.amplitudeM?.length === candidate.constituents?.length &&
        gauge.phaseDeg?.length === candidate.constituents?.length,
    ) &&
    !!candidate.grid &&
    Array.isArray(candidate.grid.refs) &&
    Array.isArray(candidate.grid.lats) &&
    Array.isArray(candidate.grid.lons) &&
    candidate.grid.amplitudeM?.length === candidate.grid.refs.length &&
    candidate.grid.phaseDeg?.length === candidate.grid.refs.length
  );
}

/** Short-period tidal constants at a point (lib/tide.ts tideConstantsAt), or null without the table. */
export function tideConstantsFor(lat: number, lon: number): TideConstants | null {
  const loaded = tideTable();
  if (!loaded || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const key = pointKey(lat, lon);
  let constants = constantsByPoint.get(key);
  if (!constants) {
    if (constantsByPoint.size >= CONSTANTS_MAX) constantsByPoint.clear();
    constants = tideConstantsAt(loaded, lat, lon);
    constantsByPoint.set(key, constants);
  }
  return constants;
}

/**
 * The hours with tideM set at every hour, for the point (lat, lon). Unchanged when there is no table or an hour's
 * time cannot be read (the forecast then reads the feed for the whole series).
 */
export function withHarmonicTide<T extends readonly MarineHour[]>(lat: number, lon: number, hours: T): T | MarineHour[] {
  if (hours.length === 0) return hours;
  const constants = tideConstantsFor(lat, lon);
  if (!constants) return hours;
  const key = pointKey(lat, lon);
  const known = done.get(hours)?.get(key);
  if (known) return known;
  const instants = hours.map((hour) => parseWall(hour.time) - MALDIVES_OFFSET_MS + AHEAD_MS);
  if (instants.some((ms) => !Number.isFinite(ms))) return hours;
  const tide = tideResiduals(constants, instants);
  const result = hours.map((hour, index) => ({ ...hour, tideM: tide[index] }));
  let byPoint = done.get(hours);
  if (!byPoint) {
    byPoint = new Map();
    done.set(hours, byPoint);
  }
  byPoint.set(key, result);
  return result;
}

/** About 100 m: closer points share constants (the tide changes by well under a minute over that). */
function pointKey(lat: number, lon: number): string {
  return `${lat.toFixed(3)},${lon.toFixed(3)}`;
}
