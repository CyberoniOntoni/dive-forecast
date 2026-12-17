import { dataFileReady, readDataFileIfPresent } from "./data-files";
import { parseWall } from "./forecast";
import { FIT_CONSTITUENTS, tideConstantsAt, tideResiduals, type TideConstants, type TideTable } from "./tide";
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
/**
 * Tide series kept (per point and span: 8 bytes an hour, about 1.5 KB a week); cleared when full. Only the numbers are
 * kept, not the hours they go on: those are the cache's own series, which a worker already holds, and a second copy per
 * point would double that.
 */
const TIDES_MAX = 4_000;

let table: TideTable | null | undefined;
const constantsByPoint = new Map<string, TideConstants>();
const tidesBySpan = new Map<string, Float64Array>();

/**
 * The constants table, or null when the build has none (or it does not read as one). On a worker before the data
 * files are loaded (every server action loads them first, lib/ready.ts) it is null for now and read again next time.
 */
export function tideTable(): TideTable | null {
  if (table !== undefined) return table;
  if (!dataFileReady("tide-constants.json")) return null;
  let text: string | null;
  try {
    text = readDataFileIfPresent("tide-constants.json");
  } catch {
    // Unreadable now (a test's stand-in file system): go without, and try again next time.
    return null;
  }
  let parsed: unknown = null;
  try {
    parsed = text == null ? null : JSON.parse(text);
  } catch {
    // Read but not JSON: it will not be any better next time.
  }
  table = isTideTable(parsed) ? parsed : null;
  // Present but unusable: every series then reads the feed's tide, so say so once rather than forecast on it quietly.
  if (!table && text != null) console.error("tide-constants.json does not read as a tide table: forecasting on the feed's tide");
  return table;
}

const KNOWN = new Set(FIT_CONSTITUENTS);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const numbers = (value: unknown, length: number) =>
  Array.isArray(value) && value.length === length && value.every(isNumber);
/** Ascending numbers, at least one. */
const axis = (value: unknown) =>
  Array.isArray(value) && value.length > 0 && value.every((item, index) => isNumber(item) && (index === 0 || item > value[index - 1]));

/** The whole shape the tide is worked out from, so a table that does not fit is never half used. */
export function isTideTable(value: unknown): value is TideTable {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<TideTable>;
  const names = candidate.constituents;
  if (!Array.isArray(names) || names.length === 0 || !names.every((name) => KNOWN.has(name))) return false;
  const gauges = candidate.gauges;
  if (!Array.isArray(gauges) || gauges.length === 0) return false;
  const gaugesFit = gauges.every(
    (gauge) =>
      !!gauge &&
      isNumber(gauge.lat) &&
      isNumber(gauge.lon) &&
      numbers(gauge.amplitudeM, names.length) &&
      numbers(gauge.phaseDeg, names.length),
  );
  const grid = candidate.grid;
  if (!gaugesFit || !grid || !axis(grid.lats) || !axis(grid.lons)) return false;
  if (!Array.isArray(grid.refs) || !grid.refs.every((ref) => KNOWN.has(ref))) return false;
  const layers = (value: unknown) =>
    Array.isArray(value) &&
    value.length === grid.refs.length &&
    value.every((layer) => Array.isArray(layer) && layer.length === grid.lats.length && layer.every((row) => numbers(row, grid.lons.length)));
  return layers(grid.amplitudeM) && layers(grid.phaseDeg);
}

/** Short-period tidal constants at a point (lib/tide.ts tideConstantsAt), or null without the table. */
export function tideConstantsFor(lat: number, lon: number): TideConstants | null {
  const loaded = tideTable();
  if (!loaded || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const key = pointKey(lat, lon);
  let constants = constantsByPoint.get(key);
  if (!constants) {
    try {
      // Worked out at the key's own point, so every point that shares the key gets the same tide whichever came first.
      constants = tideConstantsAt(loaded, Number(lat.toFixed(3)), Number(lon.toFixed(3)));
    } catch {
      return null;
    }
    if (constantsByPoint.size >= CONSTANTS_MAX) constantsByPoint.clear();
    constantsByPoint.set(key, constants);
  }
  return constants;
}

/**
 * The hours with tideM set at every hour, for the point (lat, lon). Unchanged when there is no table or an hour's
 * time cannot be read (the forecast then reads the feed for the whole series). Each call makes new hours: a copy kept
 * per cached series would double the marine cache a worker holds, and copying a week's 192 hours costs a few
 * microseconds, while the tide itself is worked out once per point and span (tidesBySpan).
 */
export function withHarmonicTide<T extends readonly MarineHour[]>(lat: number, lon: number, hours: T): T | MarineHour[] {
  if (hours.length === 0) return hours;
  const tide = tideFor(lat, lon, hours);
  return tide ? hours.map((hour, index) => ({ ...hour, tideM: tide[index] })) : hours;
}

/** The harmonic tide for each hour of the series at the point, or null when it cannot be worked out. */
function tideFor(lat: number, lon: number, hours: readonly MarineHour[]): Float64Array | null {
  const constants = tideConstantsFor(lat, lon);
  if (!constants) return null;
  // The tide depends only on the point and the hours' times: a refreshed series over the same span shares it. Only a
  // series with every hour of its span, once and in order, is kept, so its first time and length say which hours it
  // holds.
  const firstMs = parseWall(hours[0].time);
  const lastMs = parseWall(hours[hours.length - 1].time);
  // Whole: every hour of the span once, in order (a repeated hour beside a missing one keeps the count).
  let whole = Number.isFinite(firstMs) && Number.isFinite(lastMs) && Math.round((lastMs - firstMs) / HOUR_MS) + 1 === hours.length;
  for (let index = 1; whole && index < hours.length - 1; index += 1) {
    whole = parseWall(hours[index].time) - firstMs === index * HOUR_MS;
  }
  const span = whole ? `${pointKey(lat, lon)}|${hours[0].time}|${hours.length}` : null;
  const known = span == null ? undefined : tidesBySpan.get(span);
  if (known) return known;
  const instants = hours.map((hour) => parseWall(hour.time) - MALDIVES_OFFSET_MS + AHEAD_MS);
  if (instants.some((ms) => !Number.isFinite(ms))) return null;
  let tide: Float64Array;
  try {
    tide = Float64Array.from(tideResiduals(constants, instants));
  } catch {
    // A table this code cannot read through: the feed's tide, as without one.
    return null;
  }
  if (span == null) return tide;
  if (tidesBySpan.size >= TIDES_MAX) tidesBySpan.clear();
  tidesBySpan.set(span, tide);
  return tide;
}

/** About 100 m: closer points share constants (the tide changes by well under a minute over that). */
function pointKey(lat: number, lon: number): string {
  return `${lat.toFixed(3)},${lon.toFixed(3)}`;
}
