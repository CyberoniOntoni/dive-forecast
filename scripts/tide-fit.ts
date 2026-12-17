import fs from "fs";
import path from "path";
import { parseWall } from "../lib/forecast";
import { isTideTable } from "../lib/harmonic-tide";
import { FIT_CONSTITUENTS, fitTide, type TideTable } from "../lib/tide";
import { GAUGES, gaugeRecord } from "./tide-gauges";
import { limited, longSeries } from "./long-series";

/**
 * Writes data/tide-constants.json, the tidal constants the forecast's tide is built from (lib/tide.ts,
 * FORECAST_MODEL.md § The data).
 *
 * 1. Each UHSLC gauge (Hanimaadhoo, Malé, Gan) is fitted for every constituent in lib/tide.ts over its last
 *    GAUGE_YEARS years of hourly levels.
 * 2. Open-Meteo's sea level (about 99 days, the longest the marine API gives) is fitted on a lattice over the chain for
 *    a few main constituents, to give the tide's shape between and beside the gauges: tideConstantsAt carries the
 *    gauges' constants across it.
 *
 * Rerun every year or two (gauge records grow; the lattice window moves with the season but the tide's shape does
 * not), then check with npm run tide-check and bump FORECAST_MODEL_VERSION (new constants change the forecast for the
 * same inputs). Needs uhslc.soest.hawaii.edu and marine-api.open-meteo.com; takes a few
 * minutes. Usage: npm run tide-fit [-- --dry] (--dry prints and writes nothing).
 */

const GAUGE_YEARS = 19;
/**
 * The lattice: every pin lies inside it, and so does every gauge (their own grid value must not be extrapolated).
 * Maamakunudhoo's ocean point (72.4° E, the fallback when its seaward fetch fails) lies just west of it and reads the
 * 72.5° column: across the next quarter degree M2's phase moves about 1°, so the clamp costs it about a minute.
 */
const LATS = [-1, -0.5, 0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7];
const LONS = [72.5, 72.75, 73, 73.25, 73.5, 73.75, 74];
/** The grid's constituents: the main line of each species (lib/tide.ts gridReference), plus the lines 99 days need to keep them apart. */
const GRID_REFS = ["M2", "S2", "K1", "O1", "M4"];
const GRID_FIT = ["M2", "S2", "N2", "K1", "O1", "Q1", "M4", "MS4", "MN4"];
/** A lattice point needs this many hours of sea level (30 days) to keep its constituents apart. */
const MIN_GRID_HOURS = 30 * 24;
const MALDIVES_OFFSET_MS = 5 * 60 * 60 * 1000;
const YEAR_MS = 365.25 * 24 * 60 * 60 * 1000;

const round = (value: number, digits: number) => Number(value.toFixed(digits));
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

async function fitGauges(): Promise<TideTable["gauges"]> {
  const gauges: TideTable["gauges"] = [];
  for (const gauge of GAUGES) {
    const record = await gaugeRecord(gauge);
    if (!record || record.utcMs.length === 0) throw new Error(`${gauge.name}: no gauge data from UHSLC`);
    const end = record.utcMs[record.utcMs.length - 1];
    const from = end - GAUGE_YEARS * YEAR_MS;
    const keep = record.utcMs.map((ms) => ms >= from);
    const utcMs = record.utcMs.filter((_, index) => keep[index]);
    const levels = record.levelsM.filter((_, index) => keep[index]);
    const fit = fitTide(utcMs, levels, FIT_CONSTITUENTS);
    console.log(`${gauge.name}: ${fit.samples} hours, ${day(utcMs[0])} to ${day(end)}, ${(fit.rmsM * 100).toFixed(1)} cm left after the fit`);
    gauges.push({
      ...gauge,
      from: day(utcMs[0]),
      to: day(end),
      samples: fit.samples,
      rmsM: round(fit.rmsM, 4),
      amplitudeM: fit.amplitudeM.map((value) => round(value, 5)),
      phaseDeg: fit.phaseDeg.map((value) => round(value, 2)),
    });
  }
  return gauges;
}

async function fitGrid(): Promise<TideTable["grid"]> {
  const points = LATS.flatMap((lat) => LONS.map((lon) => ({ lat, lon })));
  let from = Number.POSITIVE_INFINITY;
  let to = Number.NEGATIVE_INFINITY;
  const fits = await limited(
    points.map((point) => async () => {
      const hours = await longSeries(point.lat, point.lon);
      if (!hours) throw new Error(`no Open-Meteo sea level at ${point.lat}, ${point.lon}`);
      const usable = hours.filter((hour) => hour.seaLevelM != null && Number.isFinite(hour.seaLevelM));
      if (usable.length < MIN_GRID_HOURS) {
        throw new Error(`only ${usable.length} hours of Open-Meteo sea level at ${point.lat}, ${point.lon} (need ${MIN_GRID_HOURS}): move or drop that lattice point`);
      }
      const utcMs = usable.map((hour) => parseWall(hour.time) - MALDIVES_OFFSET_MS);
      from = Math.min(from, utcMs[0]);
      to = Math.max(to, utcMs[utcMs.length - 1]);
      try {
        return fitTide(utcMs, usable.map((hour) => hour.seaLevelM as number), GRID_FIT);
      } catch (error) {
        throw new Error(`could not fit the tide at ${point.lat}, ${point.lon}: ${(error as Error).message}`);
      }
    }),
  );
  const amplitudeM = GRID_REFS.map(() => LATS.map(() => LONS.map(() => 0)));
  const phaseDeg = GRID_REFS.map(() => LATS.map(() => LONS.map(() => 0)));
  fits.forEach((fit, index) => {
    const i = Math.floor(index / LONS.length);
    const k = index % LONS.length;
    GRID_REFS.forEach((ref, r) => {
      const column = fit.names.indexOf(ref);
      amplitudeM[r][i][k] = round(fit.amplitudeM[column], 5);
      phaseDeg[r][i][k] = round(fit.phaseDeg[column], 2);
    });
  });
  console.log(`Open-Meteo lattice: ${points.length} points, ${day(from)} to ${day(to)}`);
  return { from: day(from), to: day(to), lats: LATS, lons: LONS, refs: GRID_REFS, amplitudeM, phaseDeg };
}

async function main() {
  const dry = process.argv.includes("--dry");
  const gauges = await fitGauges();
  const grid = await fitGrid();
  const table: TideTable = {
    source: "UHSLC fast-delivery hourly sea level (Malé 108, Gan 109, Hanimaadhoo 117); Open-Meteo marine sea_level_height_msl",
    constituents: [...FIT_CONSTITUENTS],
    gauges,
    grid,
  };
  const out = path.join(process.cwd(), "data", "tide-constants.json");
  // The app's own test for the file (a zero amplitude after rounding, say): one it would refuse is never written.
  if (!isTideTable(JSON.parse(JSON.stringify(table)))) throw new Error("the fitted table does not pass isTideTable");
  if (dry) {
    console.log("--dry: not written");
    return;
  }
  fs.writeFileSync(out, `${JSON.stringify(table, null, 2)}\n`);
  console.log(`Wrote ${path.relative(process.cwd(), out)}`);
}

main().catch((error: unknown) => {
  console.error(`tide-fit: ${error instanceof Error ? error.message : String(error)} (nothing written)`);
  process.exitCode = 1;
});
