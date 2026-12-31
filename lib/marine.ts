import fs from "fs";
import path from "path";
import { appSetting, inFlightPerRequest, perRequest, runInBackground, workerEnv } from "./cloudflare";
import { cacheGet, cachePut } from "./cache-bucket";
import { edgeRead, edgeWrite } from "./edge-cache";
import { withHarmonicTide } from "./harmonic-tide";
import { checkModelRun, checkModelRunWithin, latestRunReadyAt, type MarineModel } from "./model-runs";
import type { MarineHour } from "./types";

const DEFAULT_CACHE_DIR = path.join(process.cwd(), "data", "marine-cache");
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
/**
 * How old a cached series may be before it is refreshed (behind the response, unless refreshOlderThanMs asks to wait),
 * for a source with no model run or while its run is unknown; a series on a known run is refreshed per run instead.
 */
export const MARINE_CACHE_TTL_MS = CACHE_TTL_MS;
const SERIES_STALE_MS = 12 * 60 * 60 * 1000;
/**
 * SMOC publishes one run a day, so a series refreshed once per run (and once per Maldives day) is up to a day old in
 * normal running: it is stale only past a day and six hours, when a run was missed.
 */
export const SMOC_STALE_MS = 30 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * How long a data centre keeps its edge copy of a series: as long as a SMOC series can be current. A copy that is due
 * (past the 6-hour TTL, or behind a newer model run) is only used once R2 has been read and holds nothing newer
 * (fetchPoint); Open-Meteo is then asked behind the response.
 */
const EDGE_KEEP_MS = SMOC_STALE_MS;
/** A point is checked again behind a response at most this often per isolate. */
const REVALIDATE_EVERY_MS = 60 * 1000;
/**
 * How long a load waits to learn the model's newest run when its isolate does not know it yet. Series on a model run are
 * normally hours past the 6-hour TTL, so without the run a cold isolate would read R2 for every point (and the warm-up
 * would fetch them all again); a slow metadata host costs at most this, then the load goes by age.
 */
const RUN_CHECK_WAIT_MS = 2000;
/**
 * A copy that is due is checked against R2 once per clock hour per point and isolate. Until the warm-up rewrites R2, a
 * copy due by a newer run or a new day finds nothing newer there, so every request would read R2 for it again. The
 * warm-up starts at :50 and has written its series by the top of the hour, so one read after that is enough. A series
 * the warm-up writes later than that is still picked up by the page's own refresh once it is overdue.
 */
const R2_RECHECK_EVERY_MS = 60 * 60 * 1000;
/**
 * How long a series may be due by a newer run or a new day before a visitor refreshes it behind the response: the
 * hourly warm-up (at :50) refreshes the whole catalog, so a visitor steps in only once it has missed its chance. Before
 * that, every map rebuild would start hundreds of refreshes in visitors' requests, in every isolate, for series the
 * warm-up is about to fetch once. Only where a warm-up can run: on a worker with AUTH_SECRET set (the token /api/warm
 * asks for, lib/warm.ts). Node has no scheduled warm-up. A preview with the token but no cron keeps a due series up to
 * these 75 minutes, which is fine for a preview.
 */
const WARM_UP_GRACE_MS = 75 * 60 * 1000;
/**
 * A point given its cell's series (another point's fetch) asks Open-Meteo for itself at least this often, so a point
 * whose cell has moved (Open-Meteo's sea mask or grid changed) finds its own cell again.
 */
const CELL_RECHECK_MS = 7 * DAY_MS;
const MALDIVES_OFFSET_MS = 5 * 60 * 60 * 1000;
const SEAWARD_KM = 3;
/** Open-Meteo requests running at once. Hundreds of sites must not fire hundreds of requests together. */
const MAX_REQUESTS = 4;
const EARTH_RADIUS_KM = 6371;
/** Where a worker keeps the cache files in its R2 bucket. */
const WORKER_CACHE_PREFIX = "marine-cache/";

/**
 * Fetched Open-Meteo hours on Node. MARINE_CACHE_DIR points tests at a throwaway directory. A worker keeps them in R2
 * under WORKER_CACHE_PREFIX instead.
 */
export function marineCacheDir(): string {
  return process.env.MARINE_CACHE_DIR || DEFAULT_CACHE_DIR;
}

/**
 * A cache file's path on Node. The directory is only known at run time, so the build is told not to trace it: without
 * the ignore comment Turbopack would bundle the whole project into the server output.
 */
function marineCacheFile(name: string): string {
  return path.join(/*turbopackIgnore: true*/ marineCacheDir(), name);
}

/**
 * marine-api.open-meteo.com is the live marine host. api.open-meteo.com/v1/marine
 * returns 404 and is the fallback.
 */
const MARINE_ENDPOINTS = [
  "https://marine-api.open-meteo.com/v1/marine",
  "https://api.open-meteo.com/v1/marine",
];

/**
 * A point's marine series. From siteMarineHours, `fromFallback` says the hours are the atoll's ocean point's, not
 * the site's seaward point's.
 */
export type MarineFetch = PointFetch<MarineHour> & { fromFallback?: true };

type HourlyColumns = {
  time: unknown[];
  seaLevelM: unknown[];
  velocity: unknown[];
  direction: unknown[];
  velocityUnit: string | undefined;
};

/**
 * Open-Meteo at the seaward point, for both sea level and current.
 * The point is 3 km out unless options.seawardKm steps it further. That step comes from the GEBCO
 * check: a 3 km cell on the reef or on land moves out until the cell is open ocean.
 * A failed or stale seaward fetch uses the fallback point instead.
 * When both fail or their hours are stale, the last cached series is used and marked stale.
 * A seaward point still pending its first fetch (wait: false) is unavailable, not failed: the fallback point's tide
 * and drift would show as the site's own.
 * Every point it fetches counts in options.reads: a fallback taken because the seaward point failed leaves the read
 * incomplete, so a saved build tries the site again soon and its own series joins once the point is back.
 */
export async function siteMarineHours(
  lat: number,
  lon: number,
  inwardBearingDeg: number,
  fallbackLat: number,
  fallbackLon: number,
  options: FetchOptions = {},
): Promise<MarineFetch> {
  const point = seawardPoint(lat, lon, inwardBearingDeg, options.seawardKm);
  const tided = (hours: MarineHour[]) => (options.tide === false ? hours : withHarmonicTide(point.lat, point.lon, hours));
  const seaward = await fetchMarine(point.lat, point.lon, options);
  if (!seaward.ok && seaward.pending) return seaward;
  if (seaward.ok && !marineSeriesStale(seaward.hours)) return usableMarine(seaward);
  // Its tide is worked out at the site's own seaward point below, not at the ocean point.
  const fallback = await fetchMarine(fallbackLat, fallbackLon, { ...options, tide: false });
  // The harmonic tide needs no feed, so a site on the atoll's ocean point keeps the tide at its own seaward point: the
  // ocean point can be across the atoll, where the tide runs up to about an hour apart.
  if (fallback.ok && !marineSeriesStale(fallback.hours)) {
    return { ...usableMarine({ ...fallback, hours: tided(fallback.hours) }), fromFallback: true };
  }
  const points = pointsFor(options);
  const ownCached = await points.readCached(point.lat, point.lon);
  const cached = ownCached ?? (await points.readCached(fallbackLat, fallbackLon));
  // The fallback point may itself still be on its first fetch: then the site is waiting too, not failed.
  if (!cached) return !fallback.ok && fallback.pending ? fallback : { ok: false, unavailable: true };
  const hours = tided(cached.hours);
  return { ok: true, hours, fetchedAt: cached.fetchedAt, stale: true, ...(ownCached ? {} : { fromFallback: true as const }) };
}

/** A series whose hours still reach ahead, keeping the point's stale flag (seriesOld: fetched long ago). */
function usableMarine(fetched: { hours: MarineHour[]; fetchedAt: number; stale: boolean }): MarineFetch {
  return { ok: true, hours: fetched.hours, fetchedAt: fetched.fetchedAt, stale: fetched.stale };
}

/** Seaward of the site, opposite its inward bearing. The distance is 3 km unless a GEBCO check stepped it out. */
export function seawardPoint(
  lat: number,
  lon: number,
  inwardBearingDeg: number,
  distanceKm = SEAWARD_KM,
): { lat: number; lon: number } {
  // Opposite the inward bearing. The extra +360 keeps a negative bearing inside 0-360.
  const outwardBearing = ((inwardBearingDeg + 180) % 360 + 360) % 360;
  const km = distanceKm > 0 ? distanceKm : SEAWARD_KM;
  return destinationKm(lat, lon, outwardBearing, km);
}

/**
 * wait: false queues the first fetch for a point with no cache and returns at once as unavailable and pending (or
 * just unavailable when its last fetch failed). The map uses it, so a batch of new sites fills in over the next
 * loads instead of holding the page.
 */
export type FetchOptions = {
  wait?: boolean;
  /**
   * Only what is cached already: a point with no series is unavailable, and nothing is asked of Open-Meteo. For points a
   * visitor's request can name anywhere on the map.
   */
  cachedOnly?: boolean;
  /**
   * Don't wait again for a point with no cache whose last fetch failed: answer unavailable at once and retry in the
   * background, as the wave and wind points always do. Set for drift lenders, which are an extra a page can do without.
   */
  skipFailed?: boolean;
  /**
   * Leave the harmonic tide off the hours (true by default): for a caller that reads only the current, or that works
   * the tide out at another point anyway, so its CPU and the tide memos are not spent on a point nobody reads.
   */
  tide?: boolean;
  /**
   * The long past window instead of the forecast week: REPORT_PAST_DAYS past days and 2 forecast days (today and
   * tomorrow), cached apart (prefix
   * `past_`). For a report whose dive is too far back for the week's series to hold its tide (lib/actions.ts).
   */
  past?: boolean;
  /** Seaward distance in km. Absent means 3. The GEBCO table sets it when the 3 km cell is not open ocean. */
  seawardKm?: number;
  /**
   * Wait for a refresh of any series that is due, instead of serving it and refreshing behind the response. Due means,
   * for a series on a known model run, a newer run or a new Maldives day (this age is then not used); else older than
   * this (ms). The scheduled warm-up (lib/warm.ts) sets it a little under the TTL, so visitors find R2 fresh. A point
   * whose refresh already failed in this request is not tried again by it.
   */
  refreshOlderThanMs?: number;
  /**
   * Where a build records what it read (lib/map-inputs.ts): each point's series, or that a point gave none. Reads
   * that share a memo or a load in flight (the atoll ring, the lagoon openings) are added to it as well.
   */
  reads?: SeriesReads;
};

/** What a build read: when its oldest series was fetched (Infinity while none), and whether a point gave none. */
export type SeriesReads = { oldest: number; incomplete: boolean };

/** No reads yet. */
export function newSeriesReads(): SeriesReads {
  return { oldest: Number.POSITIVE_INFINITY, incomplete: false };
}

/** Adds `more` to `reads`. Adding the same reads twice changes nothing, so a load's reads may be added by every caller. */
export function addSeriesReads(reads: SeriesReads | undefined, more: SeriesReads | undefined): void {
  if (!reads || !more) return;
  reads.oldest = Math.min(reads.oldest, more.oldest);
  reads.incomplete ||= more.incomplete;
}

/**
 * Hours for one point. A cached series is returned at once; if it is due (a newer SMOC run or a new Maldives day, or
 * past the 6-hour TTL while the run is unknown), a worker first reads R2 (the warm-up keeps it fresh), and Open-Meteo is
 * asked in the background once the warm-up has missed it, so a page never waits on Open-Meteo for a point it has seen
 * before. A point with no cache at all waits for its first fetch, unless the caller asked not to wait.
 */
export async function fetchMarine(lat: number, lon: number, options: FetchOptions = {}): Promise<MarineFetch> {
  const fetched = await pointsFor(options).fetch(lat, lon, options);
  addSeriesReads(options.reads, readOf(fetched));
  // The harmonic tide at this point rides with the hours (MarineHour.tideM): the forecast's tide reads it.
  if (!fetched.ok || options.tide === false) return fetched;
  return { ...fetched, hours: withHarmonicTide(lat, lon, fetched.hours) };
}

/** What one fetch adds to a build's reads. */
function readOf(fetched: PointFetch<unknown>): SeriesReads {
  return fetched.ok ? { oldest: fetched.fetchedAt, incomplete: false } : { oldest: Number.POSITIVE_INFINITY, incomplete: true };
}

/** The week's points, or the long past window's (options.past). */
function pointsFor(options: Pick<FetchOptions, "past">) {
  return options.past ? marinePastPoints : marinePoints;
}

export type PointFetch<T> =
  | { ok: true; hours: T[]; fetchedAt: number; stale: boolean }
  | { ok: false; unavailable: true; pending?: true };

/** What differs between the Open-Meteo series cached per point: the series' own edge. */
export type PointSource<T> = {
  /** Put before each cache file name, so two series for the same point never share a file. */
  prefix: string;
  /**
   * Fetches and parses the series. Null or no hours is a failure. `cell` names the model grid cell Open-Meteo answered
   * from (the response's own latitude and longitude), so points in one cell share one request.
   */
  request: (lat: number, lon: number) => Promise<RequestedSeries<T> | null>;
  /** The hours in a cache file read back as JSON, or null when it holds none. */
  readHours: (parsed: { hours?: unknown; body?: unknown }) => T[] | null;
  /**
   * True: a point whose last fetch failed is not waited on again, even by a caller that would wait; it retries in the
   * background. False: only wait: false skips the wait.
   */
  skipFailedPoints: boolean;
  /**
   * The Open-Meteo model the series comes from, when it is one model on a fixed run schedule. Its series are then
   * refreshed once per model run (lib/model-runs.ts) instead of by age, and marked stale after staleAfterMs.
   */
  run?: { model: MarineModel; staleAfterMs: number };
};

/** A fetched series, with the model grid cell it came from when the source reports one. */
export type RequestedSeries<T> = { hours: T[]; cell?: string };

/**
 * A series as cached: hours, when they were fetched and, when known, the model grid cell they came from and when this
 * point last asked Open-Meteo itself (cellCheckedAt; a point given another point's fetch keeps its own).
 */
export type CachedSeries<T> = { fetchedAt: number; hours: T[]; cell?: string; cellCheckedAt?: number };

/**
 * One cached Open-Meteo series per point: the file cache, the 6-hour background refresh, one shared request per point
 * in flight, the failed-point set and the shared request slots. Every per-point Open-Meteo fetch goes through this,
 * so their cache and failure rules cannot drift apart.
 */
export function pointFetcher<T>(source: PointSource<T>) {
  /** Per request on a worker (perRequest). */
  const fetchesInFlight = inFlightPerRequest<CachedSeries<T> | null>();
  /**
   * The model grid cell behind each point (by file name) and the newest series seen per cell: plain values, shared
   * across requests. Points in one cell get identical series, so a point whose cell already has a series as new as its
   * own refresh needs is given that series instead of a request of its own. Learnt from fetches and cache files.
   */
  const pointCells = new Map<string, { cell: string; checkedAt: number }>();
  const cellSeries = new Map<string, CachedSeries<T>>();
  /** Per request on a worker (perRequest): fetches in flight by cell, for points whose cell is known beforehand. */
  const cellFetchesInFlight = inFlightPerRequest<CachedSeries<T> | null>();
  /** Points whose last fetch failed, until one succeeds. */
  const failedPoints = new Set<string>();
  const fileName = (lat: number, lon: number) => `${source.prefix}${marineCacheName(lat, lon)}`;

  /** On a worker: series this isolate read or wrote, so a map load reads each point from R2 once per 6 hours. */
  const remembered = new Map<string, CachedSeries<T>>();
  /** The points this request asked for, by file name: what the warm-up puts in the shared file (exportSeries). */
  const askedFor = perRequest(() => new Set<string>());
  /** On a worker: when this isolate last read each point from R2 (plain times, shared across requests). */
  const r2ReadAt = new Map<string, number>();
  /** On a worker: each point's series in the shared file, when the file was saved, and when the next one is due (importSeries). */
  const inSharedFile = new Map<string, { fetchedAt: number; savedAt: number; nextRunAt: number }>();

  /**
   * When a series on a known model run becomes due: once a newer run is ready, once a new Maldives day has shifted the
   * requested window, or past staleAfterMs, whichever is first; refreshing it sooner would fetch the same numbers
   * again. Null when the source has no run or its metadata is unread: it is then due by age.
   */
  function runDueAt(series: { fetchedAt: number }): number | null {
    const readyAt = source.run ? latestRunReadyAt(source.run.model) : null;
    if (!source.run || readyAt == null) return null;
    const nextDay = (maldivesDay(series.fetchedAt) + 1) * DAY_MS - MALDIVES_OFFSET_MS;
    const stale = series.fetchedAt + source.run.staleAfterMs + 1;
    return Math.min(nextDay, stale, series.fetchedAt < readyAt ? readyAt : Infinity);
  }

  /** Whether a series should be refreshed when the caller accepts maxAgeMs: by its model run (runDueAt), else by age. */
  function isDue(series: { fetchedAt: number }, maxAgeMs: number, now = Date.now()): boolean {
    const dueAt = runDueAt(series);
    return dueAt == null ? now - series.fetchedAt > maxAgeMs : dueAt <= now;
  }

  /**
   * Past the age at which the series is marked stale: a missed run for a source on a model run, whether or not this
   * isolate knows the run now (so every isolate marks a series alike), else SERIES_STALE_MS.
   */
  function seriesOld(series: { fetchedAt: number }): boolean {
    return Date.now() - series.fetchedAt > (source.run?.staleAfterMs ?? SERIES_STALE_MS);
  }

  /**
   * Whether a page should refresh the series behind its response: one the warm-up should have refreshed by now (due by
   * a newer run or a new day for over WARM_UP_GRACE_MS), or past the TTL while the source has no known run.
   */
  function overdue(series: { fetchedAt: number }, now = Date.now()): boolean {
    const dueAt = runDueAt(series);
    if (dueAt == null) return now - series.fetchedAt > CACHE_TTL_MS;
    // Without a warm-up (Node, or a worker without the warm-up's token) there is nothing to wait for.
    const warmUpRuns = workerEnv() != null && appSetting("AUTH_SECRET") != null;
    return now - dueAt > (warmUpRuns ? WARM_UP_GRACE_MS : 0);
  }

  /**
   * The behind-the-response refresh of a copy a page judged overdue. A source on a model run first learns the run (it
   * may wait here: no one does), since judged by age, as an isolate that does not know the run yet must, almost every
   * series looks overdue: a series is kept a whole run, up to a day.
   */
  async function refreshOverdue(lat: number, lon: number, copy: { fetchedAt: number }): Promise<void> {
    if (source.run) await checkModelRun(source.run.model);
    if (overdue(copy)) await revalidate(lat, lon, CACHE_TTL_MS);
  }

  /**
   * Whether R2 was read for the point in this request, or by this isolate since the top of the clock hour, or the shared
   * file's series is still as new as R2's (importSeries).
   */
  function checkedR2Lately(name: string, now = Date.now()): boolean {
    const hourStart = Math.floor(now / R2_RECHECK_EVERY_MS) * R2_RECHECK_EVERY_MS;
    if (readFromR2().has(name) || (r2ReadAt.get(name) ?? -Infinity) >= hourStart) return true;
    // Judged here, not when the file was read: an isolate may not have known the newest run yet then.
    const inFile = inSharedFile.get(name);
    if (!inFile || now >= inFile.nextRunAt) return false;
    // By age (wind, or the run unknown) a page refreshes a series as soon as it is due, so R2 may hold a newer one.
    const dueAt = runDueAt(inFile);
    return dueAt != null && dueAt > inFile.savedAt;
  }

  /** Notes the cell a series came from, and keeps the cell's newest series. */
  function learnCell(name: string, series: CachedSeries<T> | null) {
    if (!series?.cell) return;
    pointCells.set(name, { cell: series.cell, checkedAt: series.cellCheckedAt ?? series.fetchedAt });
    cellSeries.set(series.cell, newest(series, cellSeries.get(series.cell))!);
  }

  async function readCached(lat: number, lon: number): Promise<CachedSeries<T> | null> {
    const name = fileName(lat, lon);
    const env = workerEnv();
    if (!env) {
      try {
        const series = parsePointCache(fs.readFileSync(/*turbopackIgnore: true*/ marineCacheFile(name), "utf8"), source.readHours);
        learnCell(name, series);
        return series;
      } catch {
        return null;
      }
    }
    const known = remembered.get(name);
    // Within the TTL, or past it but already checked against R2 in this request (R2 had nothing newer, as after an
    // Open-Meteo outage): `remembered` is the newest there is, so neither the edge nor R2 is asked again. Without the
    // second case every later ask in the request (a channel point is lent to several neighbours) spent another edge
    // call of EDGE_CALLS_PER_REQUEST.
    if (known && (!isDue(known, CACHE_TTL_MS) || checkedR2Lately(name))) return known;
    // Many loads ask for one point at once (a channel site's own series is its neighbours' drift lender): those that
    // overlap share one edge or R2 read, so they spend one call of the request's edge budget (EDGE_CALLS_PER_REQUEST).
    const reading = readsInFlight();
    const running = reading.get(name);
    if (running) return running;
    const read = (async () => {
      // This data centre's copy first: an R2 read is far slower (lib/edge-cache.ts). For a copy past the TTL,
      // fetchPoint reads R2 before using it.
      const edgeText = await edgeRead(workerKey(name));
      const local = newest(edgeText ? parsePointCache(edgeText, source.readHours) : null, known);
      if (local) return remember(name, local);
      return readR2(name, null);
    })().finally(() => reading.delete(name));
    reading.set(name, read);
    return read;
  }
  /** Per request on a worker (perRequest): cache reads in flight by file name. */
  const readsInFlight = inFlightPerRequest<CachedSeries<T> | null>();

  /** The series in R2 (or `local` when R2 has nothing newer), copied to this data centre's edge. */
  async function readR2(name: string, local: CachedSeries<T> | null): Promise<CachedSeries<T> | null> {
    const env = workerEnv();
    if (!env) return local;
    const key = workerKey(name);
    try {
      const text = await cacheGet(env, key);
      readFromR2().add(name);
      r2ReadAt.set(name, Date.now());
      const parsed = text ? parsePointCache(text, source.readHours) : null;
      if (parsed && (!local || parsed.fetchedAt > local.fetchedAt)) edgeWrite(key, text!, edgeSeconds(parsed.fetchedAt));
      return remember(name, newest(parsed, local));
    } catch {
      return remember(name, local);
    }
  }

  /** Points whose refresh failed in this request: the warm-up does not ask Open-Meteo for them again in the same run. */
  const failedThisRequest = perRequest(() => new Set<string>());
  /** Points this request has already read from R2, so a revalidate right after does not read them again. */
  const readFromR2 = perRequest(() => new Set<string>());
  /** Per request on a worker (perRequest), by point and age limit. */
  const revalidationsInFlight = inFlightPerRequest<CachedSeries<T> | null>();
  /** When this isolate last checked each point behind a response: plain times, shared across requests. */
  const lastRevalidated = new Map<string, number>();

  /**
   * A series newer than maxAgeMs if one can be had: on a worker another isolate or the scheduled warm-up may have put
   * one in R2 already, so R2 is read before Open-Meteo is asked. Null when neither has one (the caller keeps what it had).
   */
  function revalidate(lat: number, lon: number, maxAgeMs: number): Promise<CachedSeries<T> | null> {
    const name = fileName(lat, lon);
    // By age limit too: the warm-up's stricter check must not settle for a page's laxer one.
    const flightKey = `${name}|${maxAgeMs}`;
    const inFlight = revalidationsInFlight();
    const running = inFlight.get(flightKey);
    if (running) return running;
    const check = (async () => {
      lastRevalidated.set(name, Date.now());
      const local = remembered.get(name) ?? null;
      const stored = readFromR2().has(name) ? local : await readR2(name, local);
      if (stored && !isDue(stored, maxAgeMs)) return stored;
      if (failedThisRequest().has(name)) return stored;
      const fetched = await refresh(lat, lon, maxAgeMs);
      if (!fetched) failedThisRequest().add(name);
      return fetched ?? stored;
    })().finally(() => inFlight.delete(flightKey));
    inFlight.set(flightKey, check);
    return check;
  }

  /**
   * Keeps the newest series this isolate has seen, and returns it: a read that began before a newer one came in
   * (importSeries, another request's fetch) must not put the older one back.
   */
  function remember(name: string, read: CachedSeries<T> | null) {
    const series = newest(remembered.get(name), read);
    if (series) remembered.set(name, series);
    learnCell(name, series);
    return series;
  }

  async function writeCached(lat: number, lon: number, series: CachedSeries<T>) {
    const name = fileName(lat, lon);
    const { fetchedAt, hours, cell, cellCheckedAt } = series;
    const text = JSON.stringify(cell ? { fetchedAt, hours, cell, cellCheckedAt: cellCheckedAt ?? fetchedAt } : { fetchedAt, hours });
    learnCell(name, series);
    try {
      const env = workerEnv();
      if (env) {
        remembered.set(name, series);
        const key = workerKey(name);
        await cachePut(env, key, text);
        edgeWrite(key, text, edgeSeconds(fetchedAt));
        return;
      }
      fs.mkdirSync(marineCacheDir(), { recursive: true });
      fs.writeFileSync(/*turbopackIgnore: true*/ marineCacheFile(name), text);
    } catch (error) {
      console.warn("Failed to write marine cache", error);
    }
  }

  /**
   * Fetches a point and caches it. Callers asking for the same point while it runs share one request, and at most
   * MAX_REQUESTS run at once. A point whose cell already has a series that is not due for maxAgeMs gets that series
   * (and the time it was fetched) instead of a request, and points of one known cell share one request in flight. A failed
   * fetch leaves the cache as it was.
   */
  function refresh(lat: number, lon: number, maxAgeMs = CACHE_TTL_MS): Promise<CachedSeries<T> | null> {
    const key = fileName(lat, lon);
    const inFlight = fetchesInFlight();
    const running = inFlight.get(key);
    // A stricter caller does not settle for a cell's series that a laxer one accepted: it refreshes again once the
    // shared fetch is done (a series the point fetched itself is never due).
    if (running) return running.then((series) => (series && isDue(series, maxAgeMs) ? refresh(lat, lon, maxAgeMs) : series));
    const request = fetchSeries(lat, lon, pointCells.get(key), maxAgeMs)
      .then(async (series) => {
        if (!series) {
          failedPoints.add(key);
          return null;
        }
        failedPoints.delete(key);
        await writeCached(lat, lon, series);
        return series;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, request);
    return request;
  }

  /**
   * The point's series: its cell's when that will do, else one Open-Meteo request (shared by its cell while it runs). A
   * point shares only while it asked for itself within CELL_RECHECK_MS, so a cell learnt once is not trusted for good.
   */
  function fetchSeries(
    lat: number,
    lon: number,
    known: { cell: string; checkedAt: number } | undefined,
    maxAgeMs: number,
  ): Promise<CachedSeries<T> | null> {
    // fetchedAt is when the request went out, not when it came back: an answer that arrives just after a run's ready
    // time may still be the run before, and must not pass for the new one.
    const ask = () =>
      withRequestSlot(async (): Promise<CachedSeries<T> | null> => {
        const fetchedAt = Date.now();
        if (fetchedAt >= requestSlots().until) return null;
        const fetched = await source.request(lat, lon);
        if (!fetched || fetched.hours.length === 0) return null;
        return { fetchedAt, hours: fetched.hours, cell: fetched.cell, cellCheckedAt: fetchedAt };
      });
    if (!known || Date.now() - known.checkedAt >= CELL_RECHECK_MS) return ask();
    const { cell, checkedAt } = known;
    /** Another point's series of this cell, as this point's own: it keeps the time it last asked for itself. */
    const borrow = (series: CachedSeries<T>): CachedSeries<T> => ({ ...series, cellCheckedAt: checkedAt });
    const shared = cellSeries.get(cell);
    if (shared && !isDue(shared, maxAgeMs)) return Promise.resolve(borrow(shared));
    const inFlight = cellFetchesInFlight();
    const running = inFlight.get(cell);
    // The shared answer is this point's only if it came from the cell it was grouped under: a point whose grid cell has
    // moved (Open-Meteo's sea mask or grid changed) would otherwise be given, and learn, a neighbour's cell. A failed
    // shared request is not this point's failure either: it asks for itself.
    if (running) return running.then((series) => (series && series.cell === cell ? borrow(series) : ask()));
    const request = ask().finally(() => inFlight.delete(cell));
    inFlight.set(cell, request);
    return request;
  }

  /** Learns the model's newest run before a copy is judged (usually from memory: the warm-up learns it first). */
  async function knowRun(options: FetchOptions): Promise<void> {
    if (!source.run) return;
    const model = source.run.model;
    // Node (local runs, scripts, tests) waits for the answer, as long as a worker would, before a refresh it waits on;
    // its pages never wait, and read again behind the response (at most once per ten minutes) so a newer run is noticed.
    if (!workerEnv()) {
      if (options.refreshOlderThanMs != null) await checkModelRunWithin(model, RUN_CHECK_WAIT_MS);
      else runInBackground(checkModelRun(model));
      return;
    }
    // The map waits too, within the request's one deadline: judged by age, a cold isolate would find nearly every
    // series due and read R2 for each.
    await checkModelRunWithin(model, RUN_CHECK_WAIT_MS);
  }

  async function fetchPoint(lat: number, lon: number, options: FetchOptions = {}): Promise<PointFetch<T>> {
    // A series is refreshed once per model run, not by age; judged by age alone, every copy past the TTL looks due.
    await knowRun(options);
    askedFor().add(fileName(lat, lon));
    let cached = await readCached(lat, lon);
    if (cached) {
      const name = fileName(lat, lon);
      // A due copy from this data centre's edge or this isolate's memory can be up to EDGE_KEEP_MS old while R2, which
      // the hourly warm-up keeps current, holds a newer one. R2 is read before such a copy is used (Open-Meteo is still
      // only asked behind the response), so no page or map list is made from it; once per clock hour while
      // R2 has nothing newer, as from a new run until the warm-up.
      if (workerEnv() && isDue(cached, CACHE_TTL_MS) && !checkedR2Lately(name)) cached = (await readR2(name, cached)) ?? cached;
      if (options.cachedOnly) return { ok: true, hours: cached.hours, fetchedAt: cached.fetchedAt, stale: seriesOld(cached) };
      const limit = options.refreshOlderThanMs;
      if (limit != null && isDue(cached, limit)) {
        const latest = newest(await revalidate(lat, lon, limit), cached)!;
        return { ok: true, hours: latest.hours, fetchedAt: latest.fetchedAt, stale: seriesOld(latest) };
      }
      const checkedLately = Date.now() - (lastRevalidated.get(name) ?? 0) < REVALIDATE_EVERY_MS;
      // Behind the response, once a minute per point and isolate, for a copy the warm-up should have refreshed (overdue).
      if (overdue(cached) && !checkedLately) {
        lastRevalidated.set(name, Date.now());
        runInBackground(refreshOverdue(lat, lon, cached));
      }
      return { ok: true, hours: cached.hours, fetchedAt: cached.fetchedAt, stale: seriesOld(cached) };
    }
    if (options.cachedOnly) return { ok: false, unavailable: true };
    const failed = failedPoints.has(fileName(lat, lon));
    if (options.wait === false || (failed && (source.skipFailedPoints || options.skipFailed))) {
      // A point whose last fetch failed is not waiting on anything: the caller falls back as when it waits.
      runInBackground(refresh(lat, lon));
      return failed ? { ok: false, unavailable: true } : { ok: false, unavailable: true, pending: true };
    }
    const fetched = await refresh(lat, lon);
    if (!fetched) return { ok: false, unavailable: true };
    return { ok: true, hours: fetched.hours, fetchedAt: fetched.fetchedAt, stale: false };
  }

  /** On a worker: the series this request asked for, by file name, as this isolate now holds them (lib/series-bundle.ts). */
  function exportSeries(): [string, CachedSeries<T>][] {
    return [...askedFor()].flatMap((name) => {
      const series = remembered.get(name);
      return series ? [[name, series] as [string, CachedSeries<T>]] : [];
    });
  }

  /**
   * On a worker: takes in many points' series read in one go (lib/series-bundle.ts), keeping any newer one this isolate
   * has. A series on a model run that was not due when the file was saved, by the last warm-up, stays as new as R2's until the next one
   * (`nextRunAt`): no page refreshes it sooner (WARM_UP_GRACE_MS). One the warm-up failed to refresh may have been fetched
   * by a page since, so R2 is still checked before it is used, and so is every due one when `nextRunAt` is past.
   */
  function importSeries(points: Iterable<[string, CachedSeries<T>]>, savedAt: number, nextRunAt: number): void {
    for (const [name, series] of points) {
      remember(name, series);
      inSharedFile.set(name, { fetchedAt: series.fetchedAt, savedAt, nextRunAt });
    }
  }

  return { fetch: fetchPoint, readCached, exportSeries, importSeries, prefix: source.prefix, readHours: source.readHours };
}

/** How long an edge copy of a series is worth keeping: EDGE_KEEP_MS from its fetch (edgeWrite skips one already past it). */
function edgeSeconds(fetchedAt: number): number {
  return (fetchedAt + EDGE_KEEP_MS - Date.now()) / 1000;
}

/** The Maldives calendar day of a time: Open-Meteo's past_days and forecast_days windows move on at its midnight. */
function maldivesDay(time: number): number {
  return Math.floor((time + MALDIVES_OFFSET_MS) / DAY_MS);
}

/** A cache file's key in the worker's R2 bucket (and its edge copy). */
function workerKey(name: string): string {
  return `${WORKER_CACHE_PREFIX}${name}`;
}

/** The most recently fetched of the series, or null when there are none. */
function newest<S extends { fetchedAt: number }>(...series: (S | null | undefined)[]): S | null {
  let best: S | null = null;
  for (const item of series) if (item && (!best || item.fetchedAt > best.fetchedAt)) best = item;
  return best;
}

/** GETs an Open-Meteo URL and returns its JSON body, or null on an HTTP error, a timeout or bad JSON. */
export async function fetchOpenMeteoJson(url: string, label: string): Promise<unknown | null> {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "dive-current/0.1 (Maldives dive-site forecast prototype)",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      if (response.status === 429 || response.status >= 500) console.warn(`${label} fetch HTTP`, response.status);
      return null;
    }
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

/**
 * The request slots. Per request on a worker, so each request there has its own MAX_REQUESTS: a request may only wait
 * on its own fetches.
 */
const requestSlots = perRequest(() => ({ active: 0, waiting: [] as (() => void)[], until: Number.POSITIVE_INFINITY }));

/**
 * Stops asking Open-Meteo in this request after `ms`: a load past that uses what is cached, or goes without. For the
 * hourly warm-up, which has a set time to finish in however slow Open-Meteo is. Null lifts it.
 */
export function limitOpenMeteoTime(ms: number | null): void {
  requestSlots().until = ms == null ? Number.POSITIVE_INFINITY : Date.now() + ms;
}

/** Runs an Open-Meteo request once one of the MAX_REQUESTS slots is free. Shared by every pointFetcher. */
export async function withRequestSlot<T>(task: () => Promise<T>): Promise<T> {
  const slots = requestSlots();
  if (slots.active >= MAX_REQUESTS) await new Promise<void>((resolve) => slots.waiting.push(resolve));
  slots.active += 1;
  try {
    return await task();
  } finally {
    slots.active -= 1;
    slots.waiting.shift()?.();
  }
}

/** Open-Meteo requests running now. For tests. */
export function marineRequestsInFlight(): number {
  return requestSlots().active;
}

export function marineHoursFromApi(body: unknown): MarineHour[] | null {
  const hourly = readHourly(body);
  if (!hourly) return null;
  return hourly.time.map((time, index) => ({
    time: String(time),
    seaLevelM: asNumber(hourly.seaLevelM[index]),
    currentVelocityMs: velocityToMs(asNumber(hourly.velocity[index]), hourly.velocityUnit),
    currentDirectionDeg: asNumber(hourly.direction[index]),
  }));
}

/** The currents of an answer to a request for several points, in the order asked for; null when any is missing. */
export function marineHoursFromBatch(body: unknown): MarineHour[][] | null {
  if (!Array.isArray(body)) return null;
  const points = body.map((item: unknown) => {
    const hourly = item && typeof item === "object" ? (item as { hourly?: { time?: unknown } }).hourly : undefined;
    // Sea level is not asked for: an empty column stands in.
    return hourly ? marineHoursFromApi({ ...(item as object), hourly: { sea_level_height_msl: [], ...hourly } }) : null;
  });
  return points.every((hours) => hours != null) ? points : null;
}

function readHourly(body: unknown): HourlyColumns | null {
  if (!body || typeof body !== "object") return null;
  const record = body as {
    error?: boolean;
    hourly_units?: { ocean_current_velocity?: string };
    hourly?: {
      time?: unknown;
      sea_level_height_msl?: unknown;
      ocean_current_velocity?: unknown;
      ocean_current_direction?: unknown;
    };
  };
  if (record.error) return null;

  const hourly = record.hourly;
  const time = hourly?.time;
  const seaLevelM = hourly?.sea_level_height_msl;
  if (!Array.isArray(time) || !Array.isArray(seaLevelM)) return null;

  const velocity = Array.isArray(hourly?.ocean_current_velocity) ? hourly.ocean_current_velocity : [];
  const direction = Array.isArray(hourly?.ocean_current_direction) ? hourly.ocean_current_direction : [];
  return {
    time,
    seaLevelM,
    velocity,
    direction,
    velocityUnit: record.hourly_units?.ocean_current_velocity,
  };
}

/** A memo key for something built from fetched series: the long past window (options.past) gets its own. */
export function seriesWindowKey(options: Pick<FetchOptions, "past">, key: string): string {
  return options.past ? `past|${key}` : key;
}

/**
 * A key for a load in flight: the memo key and the wait mode, so a caller that waits never joins a load that skips
 * first fetches (the map's `{ wait: false }`), which would hand it a ring or lagoon with points missing.
 */
export function inFlightKey(options: Pick<FetchOptions, "wait">, key: string): string {
  return `${key}|${options.wait === false ? "now" : "wait"}`;
}

/**
 * Past days in the long window: a report can be filed up to 14 days after the dive (REPORT_MAX_AGE_DAYS in
 * lib/actions.ts), and its residual needs 12 hours and its slope window 6 more before the dive.
 */
export const REPORT_PAST_DAYS = 16;

/**
 * Whether the hours hold any current. An answer with times but nothing under them is a failed fetch: kept, it would
 * replace a good series for up to a day. A missing sea level alone is not: the tide is the harmonic one (tideSeries).
 */
function hasMarineValues(hours: readonly MarineHour[]): boolean {
  return hours.some((hour) => hour.currentVelocityMs != null && hour.currentDirectionDeg != null);
}

async function requestMarine(lat: number, lon: number, past = false): Promise<RequestedSeries<MarineHour> | null> {
  const query = marineQuery(lat, lon, past);
  for (const endpoint of MARINE_ENDPOINTS) {
    const body = await fetchOpenMeteoJson(`${endpoint}?${query}`, "Marine");
    const hours = body == null ? null : marineHoursFromApi(body);
    if (hours && hasMarineValues(hours)) return { hours, cell: responseCell(body) };
  }
  return null;
}

/**
 * The model grid cell a marine response came from: Open-Meteo answers with the centre of the cell it read, so every
 * point in one cell gets the same latitude and longitude back (and the same hours). Undefined when the body has none.
 */
export function responseCell(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const { latitude, longitude } = body as { latitude?: unknown; longitude?: unknown };
  if (typeof latitude !== "number" || typeof longitude !== "number") return undefined;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
  return pointKey(latitude, longitude);
}

function marineQuery(lat: number, lon: number, past = false): string {
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    hourly: "sea_level_height_msl,ocean_current_velocity,ocean_current_direction",
    // SMOC by name, not best match: the series is refreshed on SMOC's runs, and points share a request by the grid cell
    // the response names, so every value and the cell must be SMOC's. Sea level is in this dataset too (Open-Meteo,
    // github.com/open-meteo/open-meteo/issues/1373: "sea level height is in the meteofrance_currents datasets").
    models: "meteofrance_currents",
    cell_selection: "sea",
    timezone: "Indian/Maldives",
    past_days: "1",
    // Seven days shows six days ahead to the day's end, for planning a trip: the harmonic tide covers every hour
    // (since model 45; the feed's own tide lost the last 12), and the current runs to the end of it.
    forecast_days: "7",
  });
  if (past) {
    // The past window: 2 forecast days (today and tomorrow) cover the slope window and residual of any dive already done.
    params.set("past_days", String(REPORT_PAST_DAYS));
    params.set("forecast_days", "2");
  }
  return params.toString();
}

/** A point to four decimals, -0 folded to 0. */
function pointKey(lat: number, lon: number): string {
  return `${(lat === 0 ? 0 : lat).toFixed(4)}_${(lon === 0 ? 0 : lon).toFixed(4)}`;
}

/**
 * A point's marine cache file name. Other series put their prefix before it. The character filter also strips the
 * letters of ".json", so names end in "."; renaming would orphan every cached file.
 */
export function marineCacheName(lat: number, lon: number): string {
  return `${pointKey(lat, lon)}.json`.replace(/[^0-9.+_-]/g, "");
}

/** The pinned benchmark fixtures' name for a point: the same key, ending in ".json". */
export function marineFixtureName(lat: number, lon: number): string {
  return `${pointKey(lat, lon)}.json`;
}

/** A cache file's text read back: null without a numeric fetch time or without hours. */
function parsePointCache<T>(raw: string, readHours: PointSource<T>["readHours"]): CachedSeries<T> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as { fetchedAt?: unknown; hours?: unknown; body?: unknown; cell?: unknown; cellCheckedAt?: unknown };
  if (typeof record.fetchedAt !== "number") return null;
  const hours = readHours(record);
  if (!hours || hours.length === 0) return null;
  if (typeof record.cell !== "string") return { fetchedAt: record.fetchedAt, hours };
  // Files from before cellCheckedAt were all the point's own fetches.
  const cellCheckedAt = typeof record.cellCheckedAt === "number" ? record.cellCheckedAt : record.fetchedAt;
  return { fetchedAt: record.fetchedAt, hours, cell: record.cell, cellCheckedAt };
}

/**
 * The hours in a marine cache file. Stored hours are checked one by one (string time, finite-or-null numbers); older
 * files still store the Open-Meteo body, parsed once here.
 */
function marineCacheHours(parsed: { hours?: unknown; body?: unknown }): MarineHour[] | null {
  return storedMarineHours(parsed.hours) ?? ("body" in parsed ? marineHoursFromApi(parsed.body) : null);
}

function storedMarineHours(value: unknown): MarineHour[] | null {
  if (!Array.isArray(value)) return null;
  const hours: MarineHour[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const hour = item as Partial<MarineHour>;
    if (typeof hour.time !== "string") return null;
    hours.push({
      time: hour.time,
      seaLevelM: asNumber(hour.seaLevelM),
      currentVelocityMs: asNumber(hour.currentVelocityMs),
      currentDirectionDeg: asNumber(hour.currentDirectionDeg),
    });
  }
  return hours.length > 0 ? hours : null;
}

/** A marine cache file's text, read exactly as the app reads it. For scripts that read the cache directly. */
export function parseMarineCache(raw: string): { fetchedAt: number; hours: MarineHour[] } | null {
  return parsePointCache(raw, marineCacheHours);
}

export const marinePoints = pointFetcher<MarineHour>({
  prefix: "",
  request: requestMarine,
  readHours: marineCacheHours,
  skipFailedPoints: false,
  run: { model: "meteofrance_currents", staleAfterMs: SMOC_STALE_MS },
});

/**
 * The same points over the long past window, for reports filed after the week's series has moved past the dive. Open-
 * Meteo's past hours are the same values the week's series held for them (checked 23 Nov 2026: identical sea level
 * over the 48 shared hours), so a late report is saved with the tide it would have had if filed at once.
 */
const marinePastPoints = pointFetcher<MarineHour>({
  prefix: "past_",
  request: (lat, lon) => requestMarine(lat, lon, true),
  readHours: marineCacheHours,
  skipFailedPoints: false,
  run: { model: "meteofrance_currents", staleAfterMs: SMOC_STALE_MS },
});

/** A point's series from the app's marine cache, read as the app reads it; null when there is none. */
export async function readCachedHours(lat: number, lon: number): Promise<{ fetchedAt: number; hours: MarineHour[] } | null> {
  const cached = await marinePoints.readCached(lat, lon);
  return cached && { fetchedAt: cached.fetchedAt, hours: withHarmonicTide(lat, lon, cached.hours) };
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function velocityToMs(value: number | null, unit: string | undefined): number | null {
  if (value == null) return null;
  if (unit === "m/s") return value;
  if (unit === "kn" || unit === "knots") return value * 0.514444;
  if (unit === "mph") return value * 0.44704;
  // Open-Meteo sends km/h, including when the unit field is missing.
  return value / 3.6;
}

/** Naive times are Maldives wall time. Stale when the newest hour is more than 12 hours before now. */
export function marineSeriesStale(hours: readonly { time: string }[], now = Date.now()): boolean {
  let newest = Number.NEGATIVE_INFINITY;
  for (const hour of hours) {
    const ms = marineHourUtcMs(hour.time);
    if (!Number.isFinite(ms)) continue;
    if (ms > newest) newest = ms;
  }
  if (!Number.isFinite(newest)) return true;
  return now - newest > SERIES_STALE_MS;
}

function marineHourUtcMs(value: string): number {
  if (hasExplicitTimeZone(value)) return new Date(value).getTime();
  const wall = maldivesWallParts(value);
  if (!wall) return Number.NaN;
  const utcMs = Date.UTC(wall.year, wall.monthIndex, wall.day, wall.hour, wall.minute);
  return utcMs - MALDIVES_OFFSET_MS;
}

function hasExplicitTimeZone(value: string): boolean {
  return /[zZ]$|[+-]\d{2}:\d{2}$/.test(value);
}

function maldivesWallParts(
  value: string,
): { year: number; monthIndex: number; day: number; hour: number; minute: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(value);
  if (!match) return null;
  return {
    year: Number(match[1]),
    monthIndex: Number(match[2]) - 1,
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
  };
}

export function destinationKm(
  lat: number,
  lon: number,
  bearingDeg: number,
  distanceKm: number,
): { lat: number; lon: number } {
  const angular = distanceKm / EARTH_RADIUS_KM;
  const bearing = toRadians(bearingDeg);
  const lat1 = toRadians(lat);
  const lon1 = toRadians(lon);
  const sinLat = Math.sin(lat1);
  const cosLat = Math.cos(lat1);
  const sinAngular = Math.sin(angular);
  const cosAngular = Math.cos(angular);
  const lat2 = Math.asin(sinLat * cosAngular + cosLat * sinAngular * Math.cos(bearing));
  const lon2 = lon1 + Math.atan2(Math.sin(bearing) * sinAngular * cosLat, cosAngular - sinLat * Math.sin(lat2));
  return { lat: toDegrees(lat2), lon: wrapLongitude(toDegrees(lon2)) };
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function toDegrees(radians: number): number {
  return (radians * 180) / Math.PI;
}

/** Keeps a longitude inside -180 to 180, which is the range the marine request uses. */
export function wrapLongitude(degrees: number): number {
  return ((((degrees + 180) % 360) + 360) % 360) - 180;
}
