import { dataFileReady, readDataFileIfPresent } from "./data-files";
import { parseWall } from "./forecast";
import { FIT_CONSTITUENTS, gridReference, smallestGaugeReference, tideConstantsAt, tideResiduals, type TideConstants, type TideTable } from "./tide";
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
const constantsByPoint = new Map<string, TideConstants | null>();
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

/** The smallest reference amplitude at a gauge a table may have, metres (smallestGaugeReference). */
const GAUGE_REFERENCE_FLOOR_M = 0.0005;

/** The whole shape the tide is worked out from, so a table that does not fit is never half used. */
export function isTideTable(value: unknown): value is TideTable {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<TideTable>;
  const names = candidate.constituents;
  if (!Array.isArray(names) || names.length === 0 || !names.every((name) => KNOWN.has(name))) return false;
  // Each once: the constants are looked up by name, so a second copy would read the first's column and count it twice.
  if (new Set(names).size !== names.length) return false;
  // Without M2 (the main tide here) the short-period tide would be empty or lopsided: flat slack, not the feed.
  if (!names.includes("M2")) return false;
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
  // Every species' reference the constants are carried by: one left out would keep a gauge's phase unchanged everywhere.
  if (!names.every((name) => { const ref = gridReference(name); return ref == null || grid.refs.includes(ref); })) return false;
  const layers = (value: unknown, positive = false) =>
    Array.isArray(value) &&
    value.length === grid.refs.length &&
    value.every(
      (layer) =>
        Array.isArray(layer) &&
        layer.length === grid.lats.length &&
        layer.every((row) => numbers(row, grid.lons.length) && (!positive || (row as number[]).every((item) => item > 0))),
    );
  // The lattice's amplitudes divide (the ratio carrying a gauge's constants to a point), so none may be 0.
  if (!layers(grid.amplitudeM, true) || !layers(grid.phaseDeg)) return false;
  // Nor may their interpolated value at a gauge come close to 0 (smallestGaugeReference): 1.5 mm in the fitted table.
  return smallestGaugeReference(candidate as TideTable) >= GAUGE_REFERENCE_FLOOR_M;
}

/** Short-period tidal constants at a point (lib/tide.ts tideConstantsAt), or null without the table. */
export function tideConstantsFor(lat: number, lon: number): TideConstants | null {
  const loaded = tideTable();
  if (!loaded || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const key = pointKey(lat, lon);
  let constants = constantsByPoint.get(key);
  if (constants !== undefined) {
    // Used again: to the back of the line, so the points in use are the last to go when it fills.
    constantsByPoint.delete(key);
    constantsByPoint.set(key, constants);
  } else {
    try {
      // Worked out at the key's own point, so every point that shares the key gets the same tide whichever came first.
      constants = tideConstantsAt(loaded, Number(lat.toFixed(3)), Number(lon.toFixed(3)));
    } catch {
      return null;
    }
    // A point the constants do not read through at is kept as none, so it is not worked out again on every call.
    if (!constants.amplitudeM.every(Number.isFinite) || !constants.phaseDeg.every(Number.isFinite)) constants = null;
    // Full: the entry used least recently goes, not every one.
    if (constantsByPoint.size >= CONSTANTS_MAX) constantsByPoint.delete(constantsByPoint.keys().next().value as string);
    constantsByPoint.set(key, constants);
  }
  return constants;
}

/**
 * The hours with tideM set at every hour, for the point (lat, lon). Without a tide there (no table, or an hour's time
 * cannot be read) they carry none, so the forecast reads the feed for the whole series. Each call makes new hours: a copy kept
 * per cached series would double the marine cache a worker holds, and copying a week's 192 hours costs a few
 * microseconds, while the tide itself is worked out once per point and span (tidesBySpan).
 */
export function withHarmonicTide<T extends readonly MarineHour[]>(lat: number, lon: number, hours: T): T | MarineHour[] {
  if (hours.length === 0) return hours;
  const tide = tideFor(lat, lon, hours);
  if (tide) return hours.map((hour, index) => ({ ...hour, tideM: tide[index] }));
  // No tide here: hours that carry another point's (moved to this point) drop it, so the forecast reads the feed.
  if (!hours.some((hour) => hour.tideM !== undefined)) return hours;
  return hours.map((hour) => {
    const bare = { ...hour };
    delete bare.tideM;
    return bare;
  });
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
  let whole = Number.isFinite(firstMs) && Number.isFinite(lastMs) && lastMs - firstMs === (hours.length - 1) * HOUR_MS;
  for (let index = 1; whole && index < hours.length - 1; index += 1) {
    whole = parseWall(hours[index].time) - firstMs === index * HOUR_MS;
  }
  const span = whole ? `${pointKey(lat, lon)}|${hours[0].time}|${hours.length}` : null;
  const known = span == null ? undefined : tidesBySpan.get(span);
  if (known && span != null) {
    // Used again: to the back of the line, as with the constants.
    tidesBySpan.delete(span);
    tidesBySpan.set(span, known);
    return known;
  }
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
  // Full: the span used least recently goes.
  if (tidesBySpan.size >= TIDES_MAX) tidesBySpan.delete(tidesBySpan.keys().next().value as string);
  tidesBySpan.set(span, tide);
  return tide;
}

/** About 100 m: closer points share constants (the tide changes by well under a minute over that). */
function pointKey(lat: number, lon: number): string {
  return `${lat.toFixed(3)},${lon.toFixed(3)}`;
}
