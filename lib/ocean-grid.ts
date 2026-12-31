import fs from "fs";
import path from "path";
import { cacheGet, cachePut } from "./cache-bucket";
import { runInBackground, workerEnv } from "./cloudflare";
import { edgeRead, edgeWrite } from "./edge-cache";
import { encodeVectors, KNOTS_PER_MS, type FlowSea } from "./flow-wire";
import { fetchOpenMeteoJson, marineCacheDir, marineHoursFromBatch, withRequestSlot } from "./marine";
import { latestRunReadyAt } from "./model-runs";

/**
 * The ocean model's surface current on an even grid over the whole chain, for the map's current-flow layer. The forecast
 * reads the ocean only 3 km off the reefs, and a sea drawn from those points alone smears the streams between the
 * atolls (0.8 knots off the model on average, against 0.1 from this grid). The forecast does not read it.
 *
 * Every second cell of the model (SMOC, 1/12 degree, cell centres on its multiples), row 0 in the south. Open-Meteo counts
 * each point as a call and allows 600 a minute, so the grid is asked for in bands of rows, a few at each hourly
 * warm-up, once per model run (some 680 calls a day).
 */
const STEP_DEG = 1 / 6;
const SOUTH = -1;
const WEST = 72 + STEP_DEG;
const ROWS = 52;
const COLUMNS = 13;
const BAND_ROWS = 8;
const BANDS = Math.ceil(ROWS / BAND_ROWS);
/** Bands one refresh asks for at most. */
const BANDS_PER_REFRESH = 4;
/** Without a known model run a band is asked for again at this age: SMOC runs once a day. */
const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;
/** The open sea passes the 3.2 knots a vector byte reaches (lib/flow-wire.ts), so the speeds are sent halved. */
const SCALE = 2;
const FILE = "ocean-grid-v1.json";
const KEY = `marine-cache/${FILE}`;
const EDGE_SECONDS = 65 * 60;
/** How long a process uses its copy before it looks for a newer one. */
const KEEP_MS = 10 * 60 * 1000;

/** One band of rows: when it was fetched, its first hour, and each hour's vectors (encodeVectors, at half speed). */
type Band = { fetchedAt: number; times: string[]; vectors: string[] };
type Grid = { bands: (Band | null)[] };

/** This process's copy: plain values, shared across requests. */
let kept: { at: number; grid: Grid } | null = null;
/** On Node, the refresh under way, and when the last one began. */
let refreshing: Promise<unknown> | null = null;
let askedAt = -Infinity;
const ASK_EVERY_MS = 60 * 1000;

const emptyGrid = (): Grid => ({ bands: Array.from({ length: BANDS }, () => null) });
const rowsOf = (band: number) => Math.min(BAND_ROWS, ROWS - band * BAND_ROWS);

/** The current over the whole chain at a wall hour ("YYYY-MM-DDTHH:00"), or null until every band has that hour. */
export async function oceanGridAt(time: string): Promise<FlowSea | null> {
  const grid = await readGrid();
  // A worker's warm-up keeps the grid; on Node a page asks for what is due, behind its answer.
  if (!workerEnv() && !refreshing && Date.now() - askedAt >= ASK_EVERY_MS && dueBands(grid).length > 0) {
    askedAt = Date.now();
    refreshing = refreshOceanGrid().finally(() => (refreshing = null));
    runInBackground(refreshing);
  }
  const parts: string[] = [];
  for (const band of grid.bands) {
    const vectors = band?.vectors[band.times.indexOf(time)];
    if (vectors == null) return null;
    parts.push(vectors);
  }
  return { south: SOUTH - STEP_DEG / 2, west: WEST - STEP_DEG / 2, stepLat: STEP_DEG, stepLon: STEP_DEG, rows: ROWS, columns: COLUMNS, scale: SCALE, vectors: joinVectors(parts) };
}

/** Asks for the bands that are due, oldest first, at most BANDS_PER_REFRESH, and saves the grid. Returns how many came. */
export async function refreshOceanGrid(now = Date.now()): Promise<number> {
  const grid = await readGrid(true);
  const due = dueBands(grid, now).slice(0, BANDS_PER_REFRESH);
  if (due.length === 0) return 0;
  const fetched = await Promise.all(due.map((band) => fetchBand(band, now)));
  const bands = [...grid.bands];
  due.forEach((band, index) => (bands[band] = fetched[index] ?? bands[band]));
  const came = fetched.filter((band) => band != null).length;
  kept = { at: Date.now(), grid: { bands } };
  if (came > 0) await saveGrid({ bands });
  return came;
}

function dueBands(grid: Grid, now = Date.now()): number[] {
  const run = latestRunReadyAt("meteofrance_currents", now);
  const age = (band: number) => grid.bands[band]?.fetchedAt ?? -Infinity;
  return grid.bands
    .map((_, band) => band)
    .filter((band) => (run != null ? age(band) < run : now - age(band) >= REFRESH_AFTER_MS))
    .sort((a, b) => age(a) - age(b));
}

async function fetchBand(band: number, now: number): Promise<Band | null> {
  const lats: string[] = [];
  const lons: string[] = [];
  for (let row = band * BAND_ROWS; row < band * BAND_ROWS + rowsOf(band); row += 1) {
    for (let column = 0; column < COLUMNS; column += 1) {
      lats.push((SOUTH + row * STEP_DEG).toFixed(4));
      lons.push((WEST + column * STEP_DEG).toFixed(4));
    }
  }
  const query = new URLSearchParams({
    latitude: lats.join(","),
    longitude: lons.join(","),
    hourly: "ocean_current_velocity,ocean_current_direction",
    models: "meteofrance_currents",
    cell_selection: "sea",
    timezone: "Indian/Maldives",
    past_days: "1",
    // A day more than the map shows, so a grid from before the day changed still reaches its end.
    forecast_days: "8",
  });
  const body = await withRequestSlot(() => fetchOpenMeteoJson(`https://marine-api.open-meteo.com/v1/marine?${query}`, "Ocean grid"));
  const points = marineHoursFromBatch(body);
  if (!points || points.length !== lats.length) return null;
  const times = points[0].map((hour) => hour.time);
  if (points.some((hours) => hours.length !== times.length)) return null;
  const vectors: string[] = [];
  for (let at = 0; at < times.length; at += 1) {
    const east: number[] = [];
    const north: number[] = [];
    let known = 0;
    for (const hours of points) {
      const { currentVelocityMs: speed, currentDirectionDeg: direction } = hours[at];
      if (speed == null || direction == null) {
        east.push(0);
        north.push(0);
        continue;
      }
      known += 1;
      const radians = (direction * Math.PI) / 180;
      east.push((speed * KNOTS_PER_MS * Math.sin(radians)) / SCALE);
      north.push((speed * KNOTS_PER_MS * Math.cos(radians)) / SCALE);
    }
    // The model's last hours can be empty: the grid ends there.
    if (known < points.length / 2) {
      times.length = at;
      break;
    }
    vectors.push(encodeVectors(east, north));
  }
  return times.length > 0 ? { fetchedAt: now, times, vectors } : null;
}

/** Vector strings of consecutive rows as one (encodeVectors): their bytes end to end. */
function joinVectors(parts: readonly string[]): string {
  return btoa(parts.map((part) => atob(part)).join(""));
}

async function readGrid(fresh = false): Promise<Grid> {
  const now = Date.now();
  if (!fresh && kept && now - kept.at >= 0 && now - kept.at < KEEP_MS) return kept.grid;
  let grid: Grid | null = null;
  const env = workerEnv();
  try {
    if (!env) grid = parseGrid(fs.readFileSync(/*turbopackIgnore: true*/ gridFile(), "utf8"));
    else {
      if (!fresh) grid = parseGrid(await edgeRead(KEY));
      if (!grid) {
        const text = await cacheGet(env, KEY);
        grid = parseGrid(text);
        if (text && grid) edgeWrite(KEY, text, EDGE_SECONDS);
      }
    }
  } catch {
    // None yet, or the store failed: the copy this process has, else none.
  }
  grid ??= kept?.grid ?? emptyGrid();
  kept = { at: now, grid };
  return grid;
}

async function saveGrid(grid: Grid): Promise<void> {
  const text = JSON.stringify(grid);
  const env = workerEnv();
  try {
    if (env) {
      await cachePut(env, KEY, text);
      edgeWrite(KEY, text, EDGE_SECONDS);
      return;
    }
    const file = gridFile();
    fs.mkdirSync(/*turbopackIgnore: true*/ marineCacheDir(), { recursive: true });
    fs.writeFileSync(/*turbopackIgnore: true*/ `${file}.tmp`, text);
    fs.renameSync(/*turbopackIgnore: true*/ `${file}.tmp`, file);
  } catch (error) {
    console.warn("Failed to save the ocean grid", error);
  }
}

const gridFile = () => path.join(/*turbopackIgnore: true*/ marineCacheDir(), FILE);

function parseGrid(text: string | null): Grid | null {
  if (!text) return null;
  try {
    const { bands } = JSON.parse(text) as Partial<Grid>;
    if (!Array.isArray(bands) || bands.length !== BANDS) return null;
    return { bands: bands.map((band) => (band && Array.isArray(band.times) && Array.isArray(band.vectors) ? band : null)) };
  } catch {
    return null;
  }
}

/** Forgets the process's copy. For tests. */
export function clearOceanGrid(): void {
  kept = null;
  refreshing = null;
  askedAt = -Infinity;
}
