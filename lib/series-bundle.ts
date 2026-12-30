import { cacheGet, cachePut } from "./cache-bucket";
import { inFlightPerRequest, workerEnv } from "./cloudflare";
import { edgeRead, edgeWrite } from "./edge-cache";
import { marinePoints, type CachedSeries } from "./marine";
import { windPoints } from "./wind";

/**
 * Every current and wind series the map reads, in one R2 object. Each point has an object of its own (lib/marine.ts), and
 * building the map's flow for an hour nobody opened yet reads some 900 of them: on a fresh isolate, a few at a time and
 * each a trip to the Asia-Pacific bucket, that took up to a minute. The warm-up saves this file after it has refreshed
 * the series, and a build reads it first, so only points it lacks (a pin just added) are read one by one. It is a copy:
 * the points' own objects stay the store, and without the file everything works as before.
 *
 * Points in one model grid cell have the same hours, so hours are kept once each, as columns, and the hours' times once
 * per list: about a tenth of the points' own objects.
 */
const BUNDLE_KEY = "series-bundle/v1.json";
const HOUR_MS = 60 * 60 * 1000;
/** The warm-up starts at this minute of the hour (wrangler.jsonc). */
const RUN_MINUTE_MS = 50 * 60 * 1000;
/** How soon the file is looked for again while the last run's is not there: the run is under way, or was missed. */
const RETRY_MS = 5 * 60 * 1000;
const EDGE_SECONDS = 75 * 60;

type Row = { time: string };
/** A list of hours: which list of times it has, and its other columns by name. */
type PackedHours = { times: number; columns: Record<string, unknown[]> };
/** Point (file name), hours, fetchedAt, and where known the grid cell and cellCheckedAt. */
type PackedPoint = [name: string, hours: number, fetchedAt: number, cell?: string, cellCheckedAt?: number];
type Bundle = { savedAt: number; times: string[][]; hours: PackedHours[]; sources: Record<string, PackedPoint[]> };

/** The fetchers whose series the map's builds read. Their prefixes name them in the file. */
type Source = {
  prefix: string;
  readHours: (parsed: { hours?: unknown }) => Row[] | null;
  exportSeries: () => [string, CachedSeries<Row>][];
  importSeries: (points: Iterable<[string, CachedSeries<Row>]>, savedAt: number, nextRunAt: number) => void;
};
const sources = () => [marinePoints, windPoints] as unknown as Source[];

/** When this isolate reads the file again: a plain number, shared across requests. */
let readAgainAt = -Infinity;
/** Per request on a worker (perRequest): the read under way. */
const loading = inFlightPerRequest<void>();

/**
 * Takes in the last warm-up's series, once per run and isolate. Nothing on Node, whose files are at hand. A
 * failure leaves the points to be read one by one.
 */
export async function loadSeriesBundle(now = Date.now()): Promise<void> {
  const env = workerEnv();
  if (!env || now < readAgainAt) return;
  const running = loading().get(BUNDLE_KEY);
  if (running) return running;
  const load = (async () => {
    const lastRunAt = Math.floor((now - RUN_MINUTE_MS) / HOUR_MS) * HOUR_MS + RUN_MINUTE_MS;
    const isCurrent = (bundle: Bundle) => bundle.savedAt >= lastRunAt;
    let bundle = parseBundle(await edgeRead(BUNDLE_KEY));
    // The data centre's copy may be the run before's: R2 has the last one.
    if (!bundle || !isCurrent(bundle)) {
      const text = await cacheGet(env, BUNDLE_KEY);
      bundle = parseBundle(text);
      if (text && bundle) edgeWrite(BUNDLE_KEY, text, EDGE_SECONDS);
    }
    if (bundle) takeIn(bundle);
    readAgainAt = bundle && isCurrent(bundle) ? lastRunAt + HOUR_MS : now + RETRY_MS;
  })().catch((error: unknown) => console.warn("Failed to read the series file", error));
  // Kept for the whole request, so a read that failed is not tried again in it.
  loading().set(BUNDLE_KEY, load);
  return load;
}

/** Saves the series this request read (the warm-up, after its builds). A failure only leaves the file before it. */
export async function saveSeriesBundle(now = Date.now()): Promise<void> {
  const env = workerEnv();
  if (!env) return;
  try {
    const bundle = pack(now);
    if (Object.values(bundle.sources).some((points) => points.length > 0)) await cachePut(env, BUNDLE_KEY, JSON.stringify(bundle));
  } catch (error) {
    console.warn("Failed to save the series file", error);
  }
}

function pack(savedAt: number): Bundle {
  const times = indexed<string[]>();
  const hours = indexed<PackedHours>();
  const packed = Object.fromEntries(
    sources().map((source) => [
      source.prefix,
      source.exportSeries().map(([name, series]): PackedPoint => {
        const { time, ...columns } = columnsOf(series.hours);
        const at = hours.add({ times: times.add(time as string[]), columns });
        return series.cell ? [name, at, series.fetchedAt, series.cell, series.cellCheckedAt] : [name, at, series.fetchedAt];
      }),
    ]),
  );
  return { savedAt, times: times.items, hours: hours.items, sources: packed };
}

function columnsOf(rows: readonly Row[]): Record<string, unknown[]> {
  return Object.fromEntries(Object.keys(rows[0]).map((key) => [key, rows.map((row) => (row as Record<string, unknown>)[key])]));
}

/** A list that keeps equal items once. */
function indexed<T>() {
  const items: T[] = [];
  const at = new Map<string, number>();
  const add = (item: T): number => {
    const text = JSON.stringify(item);
    const known = at.get(text);
    if (known != null) return known;
    at.set(text, items.length);
    return items.push(item) - 1;
  };
  return { items, add };
}

function takeIn(bundle: Bundle): void {
  const nextRunAt = Math.floor((bundle.savedAt - RUN_MINUTE_MS) / HOUR_MS + 1) * HOUR_MS + RUN_MINUTE_MS;
  for (const source of sources()) {
    // Points with the same hours share one list, as points of one cell do when they share a fetch.
    const lists = new Map<number, Row[] | null>();
    const hoursAt = (at: number) => {
      if (!lists.has(at)) lists.set(at, source.readHours({ hours: rowsOf(bundle, at) }));
      return lists.get(at) ?? null;
    };
    const points = (bundle.sources[source.prefix] ?? []).flatMap(([name, at, fetchedAt, cell, cellCheckedAt]) => {
      const hours = hoursAt(at);
      if (!hours || hours.length === 0) return [];
      const series: CachedSeries<Row> = cell ? { fetchedAt, hours, cell, cellCheckedAt: cellCheckedAt ?? fetchedAt } : { fetchedAt, hours };
      return [[name, series] as [string, CachedSeries<Row>]];
    });
    source.importSeries(points, bundle.savedAt, nextRunAt);
  }
}

function rowsOf(bundle: Bundle, at: number): Row[] {
  const { times, columns } = bundle.hours[at];
  const named = Object.entries(columns);
  return bundle.times[times].map((time, index) => {
    const row: Record<string, unknown> = { time };
    for (const [key, values] of named) row[key] = values[index];
    return row as Row;
  });
}

function parseBundle(text: string | null): Bundle | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as Partial<Bundle>;
    const whole = typeof parsed.savedAt === "number" && Array.isArray(parsed.times) && Array.isArray(parsed.hours) && parsed.sources;
    return whole ? (parsed as Bundle) : null;
  } catch {
    return null;
  }
}
