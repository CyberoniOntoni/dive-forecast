import fs from "fs";
import path from "path";
import { cacheGet, cachePut } from "./cache-bucket";
import { workerEnv } from "./cloudflare";
import { edgeRead, edgeWrite } from "./edge-cache";
import { encodeVectors, KNOTS_PER_MS, type FlowSea } from "./flow-wire";
import { fetchOpenMeteoJson, marineCacheDir, marineHoursFromBatch, marineRequestsInFlight, SMOC_STALE_MS, withRequestSlot } from "./marine";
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
/** On Node, whether a refresh is under way, and when the last one began. */
let refreshing = false;
let askedAt = -Infinity;
/** As often as the warm-up on Cloudflare, so a store or a feed that keeps failing costs one band an hour. */
const ASK_EVERY_MS = 60 * 60 * 1000;
const BAND_EVERY_MS = 20 * 1000;
/** Looks in a row, BAND_EVERY_MS apart, that must find no other Open-Meteo request: its calls count for a minute. */
const QUIET_LOOKS = 3;

const emptyGrid = (): Grid => ({ bands: Array.from({ length: BANDS }, () => null) });
const rowsOf = (band: number) => Math.min(BAND_ROWS, ROWS - band * BAND_ROWS);

/**
 * The current over the whole chain at a wall hour ("YYYY-MM-DDTHH:00"). Null until every band has that hour, and once
 * one is older than a missed model run, as the forecast's own series are then stale: the ring points are newer.
 */
export async function oceanGridAt(time: string, now = Date.now()): Promise<FlowSea | null> {
  // A store that failed this once: no grid for this answer, and the next one looks again.
  const grid = await readGrid().catch(() => null);
  const parts: string[] = [];
  for (const band of grid?.bands ?? []) {
    const vectors = band?.vectors[band.times.indexOf(time)];
    if (!band || vectors == null || now - band.fetchedAt > SMOC_STALE_MS) return null;
    parts.push(vectors);
  }
  if (parts.length === 0) return null;
  return { south: SOUTH - STEP_DEG / 2, west: WEST - STEP_DEG / 2, stepLat: STEP_DEG, stepLon: STEP_DEG, rows: ROWS, columns: COLUMNS, scale: SCALE, vectors: joinVectors(parts) };
}

/**
 * On Node, which has no warm-up: asks for the bands that are due behind a page, once no series of the forecast
 * has been on its way for a minute (a first map load asks for hundreds, after its page has gone out), one at a time and
 * far enough apart to leave the forecast most of the minute's calls and all but one of its slots.
 */
export function refreshOceanGridBehind(): void {
  if (workerEnv() || refreshing || Date.now() - askedAt < ASK_EVERY_MS) return;
  askedAt = Date.now();
  refreshing = true;
  let quiet = 0;
  const later = () => void setTimeout(next, BAND_EVERY_MS).unref();
  const next = (): void => {
    quiet = marineRequestsInFlight() > 0 ? 0 : quiet + 1;
    if (quiet < QUIET_LOOKS) return later();
    void refreshOceanGrid(Date.now(), 1)
      .catch((error: unknown) => {
        console.warn("Ocean grid refresh failed", error);
        return 0;
      })
      .then((came) => {
        if (came === 0) refreshing = false;
        else later();
      });
  };
  later();
}

/**
 * Asks for the bands that are due, oldest first, at most `most`, and saves the grid. Returns how many came. Throws when
 * the kept grid cannot be read, as what is asked for now would be saved over it, and when the new one cannot be saved.
 */
export async function refreshOceanGrid(now = Date.now(), most = BANDS_PER_REFRESH): Promise<number> {
  const grid = await readGrid(true);
  const due = dueBands(grid, now).slice(0, most);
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
    let whole = true;
    for (const hours of points) {
      const { currentVelocityMs: speed, currentDirectionDeg: direction } = hours[at];
      if (speed == null || direction == null) {
        whole = false;
        break;
      }
      const radians = (direction * Math.PI) / 180;
      east.push((speed * KNOTS_PER_MS * Math.sin(radians)) / SCALE);
      north.push((speed * KNOTS_PER_MS * Math.cos(radians)) / SCALE);
    }
    // The model's last hours can be empty, at every point alike: the grid ends there. It has every point
    // (cell_selection), so a hole with values beside or after it is a broken answer: the band kept stands, and is due still.
    if (!whole) {
      if (points.some((hours) => hours.slice(at).some((hour) => hour.currentVelocityMs != null))) return null;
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

/** The kept grid, empty when there is none yet. Throws when the store cannot be read. */
async function readGrid(fresh = false): Promise<Grid> {
  const now = Date.now();
  if (!fresh && kept && now - kept.at >= 0 && now - kept.at < KEEP_MS) return kept.grid;
  const env = workerEnv();
  let grid = env ? (fresh ? null : parseGrid(await edgeRead(KEY))) : parseGrid(readFile());
  if (env && !grid) {
    const text = await cacheGet(env, KEY);
    grid = parseGrid(text);
    if (text && grid) edgeWrite(KEY, text, EDGE_SECONDS);
  }
  grid ??= emptyGrid();
  kept = { at: now, grid };
  return grid;
}

function readFile(): string | null {
  try {
    return fs.readFileSync(/*turbopackIgnore: true*/ gridFile(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function saveGrid(grid: Grid): Promise<void> {
  const text = JSON.stringify(grid);
  const env = workerEnv();
  if (env) {
    await cachePut(env, KEY, text);
    edgeWrite(KEY, text, EDGE_SECONDS);
    return;
  }
  const file = gridFile();
  fs.mkdirSync(/*turbopackIgnore: true*/ marineCacheDir(), { recursive: true });
  fs.writeFileSync(/*turbopackIgnore: true*/ `${file}.tmp`, text);
  fs.renameSync(/*turbopackIgnore: true*/ `${file}.tmp`, file);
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
  refreshing = false;
  askedAt = -Infinity;
}
