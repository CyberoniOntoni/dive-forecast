import { resolveBearing } from "./bearing";
import { rimForAtoll, rimWayId, type RimRing } from "./rim";
import { inFlightPerRequest } from "./cloudflare";
import { atollRing, atollRingLevel } from "./atoll-ring";
import {
  alongReefHours,
  alongReportReading,
  axisReportsOnBearing,
  straitHours,
  forecastHours,
  feedCoversWindow,
  headWindowAt,
  tideLevels,
  residualRangeAt,
  residualSlopeWindow,
  sectionInput,
  throughflowAt,
} from "./forecast";
import { applyAxisReports } from "./axis-reports";
import {
  balancedSources,
  channelSource,
  channelWeights,
  gapSources,
  lagoonDepthFactor,
  lagoonHours,
  lagoonSink,
  rimLessGaps,
  openRimSources,
  rimSources,
  type LagoonSink,
  type LagoonSource,
} from "./lagoon-flow";
import { readIslands } from "./islands";
import { readOpenings, type ReefOpening } from "./openings";
import { GAP_SITE_KM } from "./ring-series";
import { crossesRim, followTarget, siteRoute } from "./site-type";
import { addSeriesReads, fetchMarine, inFlightKey, marineSeriesStale, newSeriesReads, seawardPoint, seriesWindowKey, siteMarineHours, type FetchOptions, type MarineFetch, type SeriesReads } from "./marine";
import { SEAWARD_STEPS_KM } from "./floor-sample";
import { DRIFT_SMOOTHING_MAX_KM, smoothedDriftHours, type DriftSample } from "./drift-smoothing";
import { distanceKm } from "./geometry";
import { seawardKmFor } from "./seaward-floor";
import type {
  Atoll,
  BearingSource,
  ForecastRoute,
  HourForecast,
  MarineHour,
  Report,
  RingLevel,
  Site,
  SiteType,
} from "./types";
import { readDataFile } from "./data-files";
import { withHarmonicTide } from "./harmonic-tide";
import { readCatalog } from "./store";


export type SiteLoad = {
  bearing: number | null;
  bearingSource: BearingSource | null;
  /** Where the site sits, when classified. A lagoon site never shows high confidence. */
  siteType: SiteType | null;
  /** Which model made the hours. A lagoon site whose atoll has no outline or ring falls back to "channel". */
  forecastRoute: ForecastRoute;
  /**
   * Set on every route but "channel": the reef heading at a wall, the strait axis, or the main axis of a lagoon
   * site's flow. The heading its "incoming" means. Null for a channel, where incoming follows the inward bearing.
   */
  alongHeadingDeg: number | null;
  /**
   * The curved outgoing heading of the channel whose forecast this is (Site.outgoingBearingDeg; the followed site's
   * for a pin with flowFromSiteId). Null or absent when outgoing is opposite incoming.
   */
  outgoingBearingDeg?: number | null;
  hours: HourForecast[];
  unavailable: boolean;
  stale: boolean;
  fetchedAt: number | null;
};

function unavailableLoad(
  bearing: number | null,
  bearingSource: BearingSource | null,
  siteType: SiteType | null,
  route: { route: ForecastRoute; axisDeg: number | null },
): SiteLoad {
  return {
    bearing,
    bearingSource,
    siteType,
    forecastRoute: route.route,
    alongHeadingDeg: route.axisDeg,
    hours: [],
    unavailable: true,
    stale: false,
    fetchedAt: null,
  };
}

const LAGOON_MEMO_MS = 10 * 60 * 1000;

/** Each atoll's rim openings' weights once islands close their stretches, by the openings' positions. Static data. */
const openRimMemo = new Map<string, number[]>();

/**
 * The porous rim with the stretches islands back taken out (openRimSources). The land shares depend only on the
 * outline, the islands and where the openings sit, so they are worked out once per set of positions; an atoll whose
 * ring is missing a sample has another set.
 */
function openRim(atollId: string, sources: LagoonSource[], rim: RimRing): LagoonSource[] {
  const key = `${atollId}|${sources.map((source) => `${source.lat},${source.lon}`).join(";")}`;
  let weights = openRimMemo.get(key);
  if (!weights) {
    weights = openRimSources(sources, rim, readIslands().map((island) => island.ring)).map((source) => source.weightKm);
    openRimMemo.set(key, weights);
  }
  const kept = weights;
  return sources.map((source, index) => ({ ...source, weightKm: kept[index] }));
}
/** An outline's openings, with what their fetches read (every caller adds it to its own options.reads). */
type LagoonOpenings = { sources: LagoonSource[]; reads: SeriesReads };
const lagoonMemo = new Map<string, { at: number } & LagoonOpenings>();
/** Per request on a worker (perRequest); the memo above holds plain data and is shared. */
const lagoonLoadsInFlight = inFlightPerRequest<LagoonOpenings>();
const sinkMemo = new Map<string, LagoonSink>();

/** Forgets every atoll's lagoon openings and every site's drift lenders, so the next load builds them again. The warm-up starts with it. */
export function clearLagoonMemo(): void {
  lagoonMemo.clear();
  lenderMemo.clear();
  partnerMemo.clear();
}

/**
 * The openings of an atoll's lagoon: its porous rim from the ring points, and each channel dive site (pass, channel
 * thila, corner) round its outline with its own net flow, those of an atoll sharing the outline included
 * (outlineAtolls), so North Ari's lagoon sites feel South Ari's channels as the map's flow layer does. Empty when the atoll has no ring level yet. Kept ten minutes per outline and
 * shared by every lagoon site asking at once, unless a ring point or channel was still waiting on its first fetch:
 * then the next load builds them again with whatever has arrived.
 */
export async function lagoonSources(atoll: Atoll, mates: readonly Site[], options: FetchOptions): Promise<LagoonSource[]> {
  const { sources, reads } = await lagoonOpenings(atoll, mates, options);
  addSeriesReads(options.reads, reads);
  return sources;
}

async function lagoonOpenings(atoll: Atoll, mates: readonly Site[], options: FetchOptions): Promise<LagoonOpenings> {
  // The long past window (options.past) has openings of its own.
  // One lagoon per outline: atolls that share one (outlineAtolls) share its openings, built once.
  // Keyed by the outline and the atolls whose channels open on it: the same for every catalog atoll on one outline.
  const lineUp = outlineAtolls(atoll).map((owner) => owner.id).sort().join(",");
  const memoKey = seriesWindowKey(options, `outline:${rimWayId(atoll) || atoll.id}:${lineUp}`);
  const kept = lagoonMemo.get(memoKey);
  if (kept && Date.now() - kept.at < LAGOON_MEMO_MS && kept.sources.length > 0) return kept;
  const lagoonLoading = lagoonLoadsInFlight();
  const flightKey = inFlightKey(options, memoKey);
  const running = lagoonLoading.get(flightKey);
  if (running) return running;
  // The ring and rim from the outline's first atoll by id, whichever atoll asks; the channels from the caller and its
  // partners, so an atoll outside the catalog keeps its own (and, by the key, its own memo).
  const [canonical] = [...outlineAtolls(atoll)].sort((a, b) => a.id.localeCompare(b.id));
  const reads = newSeriesReads();
  const own = { ...options, reads };
  const load = (async (): Promise<LagoonOpenings> => {
    const ring = await atollRing(canonical, own);
    if (ring.level.length === 0) return { sources: [], reads };
    let pending = (ring.pending ?? 0) > 0;
    const rim = rimForAtoll(canonical);
    // Atolls drawn on one outline share one lagoon: every channel round it is an opening, whichever atoll it is filed
    // under, each read as its own forecast reads it (its own atoll's ocean point and drift lenders).
    const owners = new Map(outlineAtolls(atoll).map((owner) => [owner.id, owner]));
    const channels = mates.filter((mate) => owners.has(mate.atollId) && crossesRim(mate, mates));
    const fetched = await Promise.all(
      channels.map(async (channel) => {
        const { owner, deg } = bearingOnOwnAtoll(channel, mates, owners, atoll);
        const outside = { lat: owner.oceanLat, lon: owner.oceanLon };
        // A channel whose last fetch failed is not waited on again (skipFailed), as with drift lenders: with every
        // channel round a shared outline (about 30 at Ari) a page in an outage would otherwise wait on each.
        const marine = await siteMarineHours(channel.lat, channel.lon, deg, outside.lat, outside.lon, {
          ...own,
          seawardKm: seawardKmFor(channel.id),
          skipFailed: true,
        });
        if (!marine.ok) {
          if (marine.pending) pending = true;
          return null;
        }
        // The same shared drift the channel's own forecast uses (checkedMarine).
        if (marine.fromFallback) {
          const hours = channelTide(channel, mates, owner, deg, marine.hours);
          return { channel, hours, deg, noHead: headElsewhere(marine) };
        }
        const shared = await sharedDriftHours(channel, mates, owner, deg, marine.hours, marine.fetchedAt, own);
        if (shared.pending) pending = true;
        return { channel, hours: shared.hours, deg, noHead: false };
      }),
    );
    const loadedChannels = fetched.filter((item) => item != null);
    // The rim leaks over reef flats and through gaps, not through islands (openRimSources).
    // A flow-only outline's ring spans several natural atolls: its mean is no lagoon level, so no head across it.
    const headTau = canonical.flowOnly ? Infinity : undefined;
    const porous = rimSources(ring, headTau);
    // Each pin's own net flow, as its channel forecast reads it.
    const pinned = loadedChannels.map((item) => ({
      source: channelSource(item.channel, item.hours, item.deg, item.noHead ? undefined : ring.level),
      widthM: item.channel.atlasWidthConfidence === "checked" ? item.channel.atlasWidthM : item.channel.gapWidthM,
    }));
    // The reef gaps are the channel openings, each once by its width; the pins only say what their gap does
    // (gapSources). With no outline, the pins stand for their channels, one shared weight per channel (channelWeights).
    const wayId = rimWayId(canonical);
    const weights = channelWeights(pinned.map((item) => item.source));
    const channelOpenings = rim
      ? gapSources(readOpenings().filter((opening) => opening.wayId === wayId), rim, ring, pinned, headTau)
      : pinned.map((item, index) => ({ ...item.source, weightKm: weights[index] }));
    // The water that comes in must go out over a tide or two: the lagoon sets up until it does (balancedSources).
    // Flow-only outlines too: whatever the outline holds, its area is fixed, so over a day what comes in goes out.
    // Each gap's width comes off the rim beside it, so a stretch counts once, as reef flat or as gap (rimLessGaps).
    const rimOpenings = rim ? rimLessGaps(openRim(canonical.id, porous, rim), channelOpenings) : porous;
    const sources = balancedSources([...rimOpenings, ...channelOpenings]);
    if (!pending) lagoonMemo.set(memoKey, { at: Date.now(), sources, reads });
    return { sources, reads };
  })().finally(() => lagoonLoading.delete(flightKey));
  lagoonLoading.set(flightKey, load);
  return load;
}

/**
 * A pin's inward bearing as its own forecast resolves it, on its own atoll's ocean point and outline, for a pin of
 * any atoll in `owners` (outlineAtolls); `fallback` when its atoll is not among them.
 */
export function bearingOnOwnAtoll(
  site: Site,
  mates: readonly Site[],
  owners: ReadonlyMap<string, Atoll>,
  fallback: Atoll,
): { owner: Atoll; deg: number } {
  const owner = owners.get(site.atollId) ?? fallback;
  const { deg } = resolveBearing(site, mates, { lat: owner.oceanLat, lon: owner.oceanLon }, rimForAtoll(owner));
  return { owner, deg };
}

/**
 * The atoll and the others drawn on the same outline (North and South Ari round Ari, Gaafu Alif and Gaafu Dhaalu round
 * Huvadhu), which share one lagoon and one ring. The atoll itself first; just it when it has no outline of its own.
 * Partners come from the catalog (sites.json), not from any atoll list a caller holds: a test atoll reusing a
 * catalog outline's way id gets the catalog's partners.
 */
export function outlineAtolls(atoll: Atoll): Atoll[] {
  const wayId = atoll.rimSourceUrl ? rimWayId(atoll) : "";
  if (!wayId) return [atoll];
  // By OSM way id, as rimForAtoll and the map's flow field group outlines, so two spellings of one URL still match.
  const key = `${atoll.id}|${wayId}`;
  const atolls = readCatalog().atolls;
  let partnerIds = partnerMemo.get(key);
  if (!partnerIds) {
    partnerIds = atolls.filter((other) => other.id !== atoll.id && other.rimSourceUrl && rimWayId(other) === wayId).map((other) => other.id);
    partnerMemo.set(key, partnerIds);
  }
  // Ids only are kept: each partner is the catalog's current atoll, so an edited ocean point is seen at once.
  const byId = new Map(atolls.map((other) => [other.id, other]));
  return [atoll, ...partnerIds.flatMap((id) => byId.get(id) ?? [])];
}

/** Each atoll's outline partners by id, looked up once (which atolls share a way id does not change at run time). */
const partnerMemo = new Map<string, string[]>();

/**
 * A lagoon site's hours from the flow between the rim's openings, or null when the atoll has no outline or ring
 * yet, so the site keeps the channel model until it has one.
 */
async function lagoonLoad(
  site: Site,
  mates: readonly Site[],
  atoll: Atoll,
  marineHours: readonly MarineHour[],
  options: FetchOptions,
): Promise<{ hours: HourForecast[]; axisDeg: number } | null> {
  const rim = rimForAtoll(atoll);
  if (!rim) return null;
  const sources = await lagoonSources(atoll, mates, options);
  if (sources.length === 0) return null;
  const sinkKey = `${atoll.rimSourceUrl}|${site.id}|${site.lat}|${site.lon}`;
  let sink = sinkMemo.get(sinkKey);
  if (!sink) {
    sink = lagoonSink(site, rim);
    sinkMemo.set(sinkKey, sink);
  }
  const residual = tideLevels(marineHours);
  const levels = marineHours.flatMap((hour, index) => {
    const level = residual[index];
    return level == null ? [] : [{ time: hour.time, levelM: level }];
  });
  const forecast = lagoonHours(site, sources, levels, sink, site.flowAxisDeg, lagoonDepthFactor(site.gridFloorDepthM));
  return forecast.axisDeg == null || forecast.hours.length === 0 ? null : { hours: forecast.hours, axisDeg: forecast.axisDeg };
}

/**
 * The atoll's ring level on the channel route, so the head across the atoll drives it. None on any other route (a
 * wall, a strait, or a lagoon site even when it falls back to channel hours): no channel joins ocean and lagoon there.
 */
async function ringLevelFor(
  route: ForecastRoute,
  atoll: Atoll | undefined,
  options: FetchOptions = {},
): Promise<RingLevel[] | undefined> {
  if (!atoll || route !== "channel") return undefined;
  const level = await atollRingLevel(atoll, options);
  return level.length > 0 ? level : undefined;
}

/** Missing, unreadable, or unparseable replay.json or ok true keeps the forecast default. ok false blocks high. */
function replayAllowsHigh(): boolean {
  try {
    const parsed: unknown = JSON.parse(readDataFile("replay.json"));
    if (!parsed || typeof parsed !== "object") return true;
    return (parsed as { ok?: unknown }).ok !== false;
  } catch {
    return true;
  }
}

/**
 * Whether a fallback series' head would be another place's: siteMarineHours puts the harmonic tide at the site's own
 * seaward point on the atoll's ocean-point series, but the head reads that series' feed level, which can be across the
 * atoll, up to an hour apart in tide. Such a site runs on the tide and push alone, with no head (as with no ring level).
 * Without a harmonic tide both are the ocean point's and still agree.
 */
function headElsewhere(marine: Extract<MarineFetch, { ok: true }>): boolean {
  return marine.fromFallback === true && marine.hours.length > 0 && marine.hours.every((hour) => hour.tideM != null);
}

type CheckedMarine =
  | {
      ok: true;
      bearing: number;
      bearingSource: BearingSource;
      hours: MarineHour[];
      fetchedAt: number;
      stale: boolean;
      /** The head would be another place's (headElsewhere): no ring level for it. */
      noHead: boolean;
    }
  | { ok: false; bearing: number | null; bearingSource: BearingSource | null };

/** Inward bearing and marine fetch. No cache is not ok. A stale series still has hours. A missing atoll has no bearing. */
async function checkedMarine(
  site: Site,
  mates: readonly Site[],
  atoll: Atoll | undefined,
  options: FetchOptions = {},
): Promise<CheckedMarine> {
  if (!atoll) return { ok: false, bearing: null, bearingSource: null };

  const outside = { lat: atoll.oceanLat, lon: atoll.oceanLon };
  const { deg: bearing, source: bearingSource } = resolveBearing(site, mates, outside, rimForAtoll(atoll));
  const marine = await siteMarineHours(site.lat, site.lon, bearing, outside.lat, outside.lon, {
    ...options,
    seawardKm: seawardKmFor(site.id),
  });
  if (!marine.ok) return { ok: false, bearing, bearingSource };
  // Shared only when the hours are from the site's own seaward point: the lenders are weighed by distance from it.
  const hours = !crossesRim(site, mates)
    ? marine.hours
    : marine.fromFallback
      ? channelTide(site, mates, atoll, bearing, marine.hours)
      : (await sharedDriftHours(site, mates, atoll, bearing, marine.hours, marine.fetchedAt, options)).hours;

  return {
    ok: true,
    bearing,
    bearingSource,
    hours,
    fetchedAt: marine.fetchedAt,
    stale: marine.stale || marineSeriesStale(marine.hours),
    noHead: headElsewhere(marine),
  };
}

/**
 * The route a site's forecast takes and its axis, from its bearing, without fetching anything: the same siteRoute
 * loadSite picks (a lagoon site whose atoll has no ring still says "lagoon" here). Null with no atoll.
 */
export function routeFor(
  site: Site,
  mates: readonly Site[],
  atoll: Atoll | undefined,
): { route: ForecastRoute; axisDeg: number | null } | null {
  if (!atoll) return null;
  const flow = flowSite(site, mates);
  const outside = { lat: atoll.oceanLat, lon: atoll.oceanLon };
  const deg = resolveBearing(flow, mates, outside, rimForAtoll(atoll)).deg;
  return siteRoute(flow, mates, deg);
}

/**
 * The site whose forecast a site shows: the catalog site it names in flowFromSiteId, when that one is in the same atoll
 * and shows its own; otherwise the site itself.
 */
export function flowSite(site: Site, mates: readonly Site[]): Site {
  return followTarget(site, mates) ?? site;
}

/** The axis "incoming" means at a strait wall or a wall whose current runs along the reef; null elsewhere or with no atoll. */
export function alongHeadingFor(site: Site, mates: readonly Site[], atoll: Atoll | undefined): number | null {
  return routeFor(site, mates, atoll)?.axisDeg ?? null;
}

/** Inward bearing, marine fetch, and forecast hours, by the site's route. A missing atoll or cache is unavailable. */
export async function loadSite(
  site: Site,
  mates: readonly Site[],
  atoll: Atoll | undefined,
  reports: readonly Report[],
  options: FetchOptions = {},
): Promise<SiteLoad> {
  // A pin inside another site's channel runs on that site's place, bearing and section; it keeps its own type and reports.
  const flow = flowSite(site, mates);
  const marine = await checkedMarine(flow, mates, atoll, options);
  const route = siteRoute(flow, mates, marine.bearing);
  const siteType = site.siteType ?? null;
  const outgoingBearingDeg = flow.outgoingBearingDeg ?? null;
  if (!marine.ok) return { ...unavailableLoad(marine.bearing, marine.bearingSource, siteType, route), outgoingBearingDeg };
  const loaded = (forecastRoute: ForecastRoute, alongHeadingDeg: number | null, hours: HourForecast[]): SiteLoad => ({
    bearing: marine.bearing,
    bearingSource: marine.bearingSource,
    siteType,
    forecastRoute,
    alongHeadingDeg,
    outgoingBearingDeg,
    hours,
    unavailable: false,
    stale: marine.stale,
    fetchedAt: marine.fetchedAt,
  });
  const axis = route.axisDeg;
  // Reports pull the stream at walls, the strait and lagoon sites too (lib/axis-reports.ts), read along today's axis.
  // A strait or lagoon report is read only by the heading saved with it; a wall's can also fall back on its bearing.
  const onAxis = (hours: HourForecast[], axisDeg: number, kind: "wall" | "strait" | "lagoon") =>
    applyAxisReports(hours, reports, (report) => alongReportReading(report, axisDeg, kind));
  if (route.route === "strait" && axis != null) {
    return loaded("strait", axis, onAxis(straitHours({ hours: marine.hours, axisDeg: axis }), axis, "strait"));
  }
  // Along the reef the stream comes from the ocean model alone: no channel section.
  if (route.route === "along-reef" && axis != null) {
    return loaded("along-reef", axis, onAxis(alongReefHours({ hours: marine.hours, alongHeadingDeg: axis }), axis, "wall"));
  }
  if (route.route === "lagoon" && atoll) {
    const lagoon = await lagoonLoad(flow, mates, atoll, marine.hours, options);
    if (lagoon) return loaded("lagoon", lagoon.axisDeg, onAxis(lagoon.hours, lagoon.axisDeg, "lagoon"));
  }
  // A channel, or a lagoon site whose atoll has no outline or ring yet. Inside the lagoon it is never that sure.
  const allowHigh = replayAllowsHigh() && route.route !== "lagoon";
  const hours = forecastHours({
    hours: marine.hours,
    inwardBearingDeg: marine.bearing,
    reports: axisReportsOnBearing(reports, marine.bearing),
    ringLevel: marine.noHead ? undefined : await ringLevelFor(route.route, atoll, options),
    ...sectionInput(flow),
    ...(allowHigh ? {} : { allowHighConfidence: false }),
  });
  return loaded("channel", null, hours);
}


export type ReportTide = {
  slopeWindowM: (number | null)[];
  /** Residual range over the 25 hours around the report hour. Null when that hour has no full window. */
  rangeM: number | null;
  /** Through-flow at the report hour, residual metres per hour. Null when that hour is missing. */
  throughflowM: number | null;
  /** Head drive round the report hour, aligned with slopeWindowM. Null where the site has no ring level. */
  headWindowM: number[] | null;
  /**
   * Whether all of this is known from the window's start: the feed's own tide there and the ring's level from at most
   * RING_START_GAP_HOURS later (feedCoversWindow), which the head reads, where the site has a ring level; else the first
   * slope. Not saved.
   */
  windowKnown: boolean;
};

/** Hours of a report's saved tide that are known: its slope window's, plus one for the day's range. */
function tideHoursKnown(tide: ReportTide | null): number {
  if (!tide) return 0;
  return tide.slopeWindowM.filter((slope) => slope != null).length + (tide.rangeM != null ? 1 : 0);
}

/**
 * Whether the long past window's tide is the one to save with a report: it knows more hours, or as many and its feed
 * reaches the window's start. One whose ring level failed to load has no head: it is taken over a week's series that
 * has one only when it knows more of the tide (a dive from before the week's series, whose head is only zeros).
 */
export function pastWindowBetter(week: ReportTide, older: ReportTide): boolean {
  const known = tideHoursKnown(week);
  if (older.headWindowM == null && week.headWindowM != null && known >= tideHoursKnown(older)) return false;
  return tideHoursKnown(older) > known || (older.windowKnown && tideHoursKnown(older) === known);
}

/** Same fetch as loadSite. The tide saved with a report, or null when there is no series. */
export async function reportTideForSite(
  site: Site,
  mates: readonly Site[],
  atoll: Atoll | undefined,
  time: string,
  options: FetchOptions = {},
): Promise<ReportTide | null> {
  const flow = flowSite(site, mates);
  const marine = await checkedMarine(flow, mates, atoll, options);
  if (!marine.ok) return null;
  const slopeWindowM = residualSlopeWindow(marine.hours, time);
  if (!slopeWindowM) return null;
  const ring = marine.noHead ? undefined : await ringLevelFor(siteRoute(flow, mates, marine.bearing).route, atoll, options);
  return {
    headWindowM: headWindowAt(marine.hours, time, ring),
    slopeWindowM,
    rangeM: residualRangeAt(marine.hours, time),
    throughflowM: throughflowAt(marine.hours, time, marine.bearing),
    windowKnown: ring && ring.length > 0 ? feedCoversWindow(marine.hours, time, ring) : slopeWindowM[0] != null,
  };
}

/** Where a site's marine series is fetched: its seaward point at its own step-out. */
function samplePoint(site: Pick<Site, "id" | "lat" | "lon">, bearing: number): { lat: number; lon: number } {
  return seawardPoint(site.lat, site.lon, bearing, seawardKmFor(site.id));
}

/**
 * Two pins further apart than this cannot have sample points within DRIFT_SMOOTHING_MAX_KM: each sample point is at
 * most the largest GEBCO step-out from its pin.
 */
const LENDER_PIN_REACH_KM = DRIFT_SMOOTHING_MAX_KM + 2 * Math.max(...SEAWARD_STEPS_KM);

/** Lender points by site and atoll line-up. Cleared with the lagoon memo, and whenever it grows past this. */
const LENDER_MEMO_MAX = 2000;
const lenderMemo = new Map<string, DriftLender[]>();

/** Line-up hashes by mates list and atoll: a map build asks for every site of an atoll with the same list. */
const lineUpKeys = new WeakMap<readonly Site[], Map<string, string>>();

/**
 * What decides a site's lenders: the place and kind of every pin of the atolls in `owners` (the atoll and those
 * sharing its outline), hashed. Whether a mate crosses the
 * rim depends on the passes near it and on its alongReef and flowFromSiteId, and a fallback bearing on the seeded
 * mates, so any change among them must miss the memo.
 */
function atollMatesKey(atoll: Atoll, mates: readonly Site[], owners: ReadonlySet<string> = new Set([atoll.id])): string {
  let byAtoll = lineUpKeys.get(mates);
  if (!byAtoll) lineUpKeys.set(mates, (byAtoll = new Map()));
  const lineUp = `${atoll.id}|${[...owners].sort().join(",")}`;
  const kept = byAtoll.get(lineUp);
  if (kept) return kept;
  // FNV-1a and a second, differently seeded and shifted FNV-style mix: 64 bits together, plus the count, so two
  // line-ups sharing a key is out of reach.
  let first = 0x811c9dc5;
  let second = 0x01000193;
  let count = 0;
  for (const mate of mates) {
    if (!owners.has(mate.atollId)) continue;
    count += 1;
    const text = `${mate.id}:${mate.lat}:${mate.lon}:${mate.siteType ?? ""}:${mate.siteTypeSource ?? ""}:${mate.sourceUrl}:${mate.inwardBearingDeg ?? ""}:${mate.alongReef ?? ""}:${mate.flowFromSiteId ?? ""}|`;
    for (let at = 0; at < text.length; at += 1) {
      const code = text.charCodeAt(at);
      first = Math.imul(first ^ code, 0x01000193);
      second = Math.imul(second ^ code, 0x01000193) ^ (second >>> 15);
    }
  }
  const key = `${count}:${(first >>> 0).toString(16)}:${(second >>> 0).toString(16)}`;
  byAtoll.set(lineUp, key);
  return key;
}

/** A catalog pin that lends a site its drift, and where its series is fetched. */
export type DriftLender = { pin: Site; point: { lat: number; lon: number }; deg: number };

/**
 * The sample points that lend a site their drift (lib/drift-smoothing.ts): those of the other catalog channel sites
 * round its outline, an atoll sharing it included (outlineAtolls; crossing the rim, so passes, channel thilas, corners
 * and funnel walls) within DRIFT_SMOOTHING_MAX_KM of its own sample point. Pins added in the app never lend, so a new pin never shifts the catalog's forecasts; they
 * still borrow. How much each lends is decided once their series are in (driftShares). Kept per site and atoll
 * line-up: resolving a bearing walks the outline.
 */
export function driftLenders(
  site: Site,
  mates: readonly Site[],
  atoll: Atoll,
  own: { lat: number; lon: number },
): DriftLender[] {
  return rimNeighbours(site, mates, atoll).filter((item) => distanceKm(item.point, own) <= DRIFT_SMOOTHING_MAX_KM);
}

/**
 * The other catalog channel sites round the site's outline whose pins are within LENDER_PIN_REACH_KM, each with its
 * sample point, before the drift's limit on how far apart the sample points may be: the drift lenders are these
 * within DRIFT_SMOOTHING_MAX_KM of the site's sample point, and a channel's pins (channelGroup) are found among all
 * of them, so two pins in one channel stepped out to very different distances still read one tide.
 */
function rimNeighbours(site: Site, mates: readonly Site[], atoll: Atoll): DriftLender[] {
  // An atoll sharing the outline (North and South Ari) is the same sea: its channels lend across the line between them.
  const owners = new Map(outlineAtolls(atoll).map((owner) => [owner.id, owner]));
  const key = `${atoll.id}|${atoll.rimSourceUrl}|${site.id}|${site.lat}|${site.lon}|${atollMatesKey(atoll, mates, new Set(owners.keys()))}`;
  const kept = lenderMemo.get(key);
  if (kept) return kept;
  const found = mates
    .filter(
      (mate) =>
        mate.id !== site.id &&
        owners.has(mate.atollId) &&
        mate.sourceUrl !== "user" &&
        distanceKm(mate, site) <= LENDER_PIN_REACH_KM &&
        crossesRim(mate, mates),
    )
    .map((mate) => {
      // Each lender's sample point as its own forecast places it: its own atoll's ocean point and outline.
      const { deg } = bearingOnOwnAtoll(mate, mates, owners, atoll);
      return { pin: mate, point: samplePoint(mate, deg), deg };
    });
  if (lenderMemo.size >= LENDER_MEMO_MAX) lenderMemo.clear();
  lenderMemo.set(key, found);
  return found;
}

/**
 * Channel shares among the site and the lenders whose series loaded: pins within SAME_CHANNEL_KM of each other are
 * one channel and split one weight (channelWeights, as the lagoon's openings do), the site's own pin included. A
 * channel lends once however many dive sites it has, and a pin that could not lend leaves its share to the others.
 */
export function driftShares(site: Site, loaded: readonly Site[]): { own: number; lenders: number[] } {
  const shares = channelWeights([site, ...loaded], 1);
  return { own: shares[0], lenders: shares.slice(1) };
}

/** A series fit to lend its drift: fetched at the lender's own sample point, fresh by age and by its newest hour. */
export function lendsDrift(marine: MarineFetch): marine is Extract<MarineFetch, { ok: true }> {
  return marine.ok && !marine.stale && !marineSeriesStale(marine.hours);
}

/**
 * A channel site's hours with the drift it shares with its lenders. Each lender is fetched at its own sample point;
 * one failed or stale lends nothing, and so does one still on its first fetch when the caller does not wait
 * (wait: false); `pending` says one was.
 * The one path for a channel's own forecast and for its opening in the lagoon flow.
 */
async function sharedDriftHours(
  site: Site,
  mates: readonly Site[],
  atoll: Atoll,
  bearing: number,
  hours: MarineHour[],
  fetchedAt: number,
  options: FetchOptions,
): Promise<{ hours: MarineHour[]; pending: boolean }> {
  const own = samplePoint(site, bearing);
  const lenders = driftLenders(site, mates, atoll, own);
  let pending = false;
  const fetched = await Promise.all(
    lenders.map(async ({ pin, point }) => {
      // Waits as the caller does. The map (wait: false) never waits: a lender with no cache yet is queued and lends
      // nothing this time, until the warm-up or the next request fills it in. A site page, a report's saved prediction
      // and the warm-up wait for it, so what is saved with a report is the forecast the same hour shows a moment later.
      // A lender whose last fetch failed is not waited on again (skipFailed): during an Open-Meteo outage a page would
      // otherwise sit through one timeout per uncached lender. No tide: a lender lends its current, and its sea level
      // to its channel, whose tide sameChannelLevels works out at the channel's own point.
      const marine = await fetchMarine(point.lat, point.lon, { ...options, skipFailed: true, tide: false });
      if (lendsDrift(marine)) return { pin, point, hours: marine.hours, fetchedAt: marine.fetchedAt };
      if (!marine.ok && marine.pending) pending = true;
      return null;
    }),
  );
  const loaded = fetched.filter((item) => item != null);
  const shares = driftShares(site, loaded.map((item) => item.pin));
  const samples: DriftSample[] = loaded.map((item, index) => ({ point: item.point, hours: item.hours, share: shares.lenders[index] }));
  const smoothed = smoothedDriftHours({ point: own, hours, share: shares.own }, samples);
  const neighbours = rimNeighbours(site, mates, atoll);
  const channel = channelGroup(site, bearing, neighbours);
  const levelled = sameChannelLevels(
    { pin: site, hours: smoothed, fetchedAt, point: own },
    loaded.filter((item) => channel.has(item.pin)),
    neighbours.filter((item) => channel.has(item.pin)),
    site.sourceUrl !== "user",
  );
  // The bearing reads every catalog channel round the rim (rimNeighbours), not only those whose sample point is near
  // enough to lend drift, so pins of one channel stepped out to different distances still see one set.
  return { hours: pushedOnSharedBearing(levelled, bearing, sharedPushBearing(site, bearing, neighbours)), pending };
}

/**
 * A channel site's hours from its atoll's ocean point (its own seaward fetch failed) with its channel's harmonic tide:
 * the drift is not shared (the lenders are weighed by distance from the site's own sample point), but the tide needs
 * no feed, so the pin still turns with its channel mates (sameChannelLevels), not a few minutes apart. The replay puts
 * its fixtures' tide on the same way. A site that does not cross the rim keeps its hours.
 */
export function channelTide(site: Site, mates: readonly Site[], atoll: Atoll, bearing: number, hours: MarineHour[]): MarineHour[] {
  if (!crossesRim(site, mates)) return hours;
  const neighbours = rimNeighbours(site, mates, atoll);
  const channel = channelGroup(site, bearing, neighbours);
  return sameChannelLevels(
    { pin: site, hours, fetchedAt: 0, point: samplePoint(site, bearing) },
    [],
    neighbours.filter((item) => channel.has(item.pin)),
    site.sourceUrl !== "user",
  );
}

type ChannelPin = Pick<Site, "lat" | "lon"> & Partial<Pick<Site, "atollId" | "sourceUrl">>;
type ChannelMember = { pin: ChannelPin; deg: number };

/**
 * The lenders in the site's own channel (channelPartition): every pin of one channel gets the very same set whichever
 * of them asks and in whatever order the lenders come, so they read one tide and one push bearing. A pin added in the
 * app is never a catalog pin's lender, so it never joins or splits catalog channels: it takes the channel of the
 * catalog pin it would join (sameChannel), the nearest, or none.
 */
export function channelGroup(site: ChannelPin, bearing: number, lenders: readonly ChannelMember[]): Set<ChannelPin> {
  if (site.sourceUrl === "user") {
    const label = channelPartition(lenders);
    // In a reef gap, its own gap's catalog pins come first: a loose pin nearer by can be another gap's channel, and
    // a loose pin whose channel holds another gap's pins is never the app pin's.
    const gap = pinOpening(site);
    const inGap = gap != null && lenders.some((lender) => pinOpening(lender.pin) === gap && sameChannel(site, bearing, lender.pin, lender.deg));
    const otherGap = new Set<number>();
    if (gap != null) {
      lenders.forEach((lender, index) => {
        const its = pinOpening(lender.pin);
        if (its != null && its !== gap) otherGap.add(label[index]);
      });
    }
    let nearest = -1;
    lenders.forEach((lender, index) => {
      if (!sameChannel(site, bearing, lender.pin, lender.deg)) return;
      if (inGap && pinOpening(lender.pin) !== gap) return;
      if (otherGap.has(label[index])) return;
      if (nearest < 0 || closer(site, lender.pin, lenders[nearest].pin)) nearest = index;
    });
    return new Set(nearest < 0 ? [] : lenders.filter((_, index) => label[index] === label[nearest]).map((lender) => lender.pin));
  }
  const members = [{ pin: site, deg: bearing }, ...lenders];
  const label = channelPartition(members);
  return new Set(lenders.filter((_, index) => label[index + 1] === label[0]).map((lender) => lender.pin));
}

/** Whether `a` is nearer the site than `b`, ties broken by position so the answer never hangs on order. */
function closer(site: ChannelPin, a: ChannelPin, b: ChannelPin): boolean {
  const da = distanceKm(a, site);
  const db = distanceKm(b, site);
  if (da !== db) return da < db;
  return a.lat !== b.lat ? a.lat < b.lat : a.lon < b.lon;
}

/**
 * The pins split into channels, as one label per pin. Pins the map puts in one reef gap (pinOpening, facing within
 * SAME_CHANNEL_MAX_TURN_DEG) are one channel however far apart, and pins in two gaps two however close. Pins in no gap
 * join each other within SAME_CHANNEL_PIN_KM (sameChannel, through each other too, so pins strung along one channel
 * read one tide); a string of them that reaches gap pins joins the gap of the nearest one, so it never joins two gaps.
 * The split hangs only on the set of pins, never on their order.
 */
function channelPartition(pins: readonly ChannelMember[]): number[] {
  const parent = pins.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) index = parent[index] = parent[parent[index]];
    return index;
  };
  const join = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  const gaps = pins.map(({ pin }) => pinOpening(pin));
  for (let a = 0; a < pins.length; a += 1) {
    for (let b = a + 1; b < pins.length; b += 1) {
      // Gap pins with gap pins and loose pins with loose pins; a loose pin joins a gap below.
      if ((gaps[a] == null) !== (gaps[b] == null)) continue;
      if (sameChannel(pins[a].pin, pins[a].deg, pins[b].pin, pins[b].deg)) join(a, b);
    }
  }
  // Each string of loose pins takes the gap of the gap pin nearest any of them that it would join.
  const best = new Map<number, { gapPin: number; km: number }>();
  for (let a = 0; a < pins.length; a += 1) {
    if (gaps[a] != null) continue;
    for (let b = 0; b < pins.length; b += 1) {
      if (gaps[b] == null || !sameChannel(pins[a].pin, pins[a].deg, pins[b].pin, pins[b].deg)) continue;
      const km = distanceKm(pins[a].pin, pins[b].pin);
      const root = find(a);
      const kept = best.get(root);
      const before = kept && (kept.km < km || (kept.km === km && !closer(pins[a].pin, pins[b].pin, pins[kept.gapPin].pin)));
      if (!before) best.set(root, { gapPin: b, km });
    }
  }
  for (const [root, { gapPin }] of best) join(root, gapPin);
  return pins.map((_, index) => find(index));
}

/** Catalog channel pins this close, facing within SAME_CHANNEL_MAX_TURN_DEG of each other, are one channel and read one tide. */
export const SAME_CHANNEL_PIN_KM = 1.5;
export const SAME_CHANNEL_MAX_TURN_DEG = 30;

/**
 * Whether two pins can be one channel: facing within SAME_CHANNEL_MAX_TURN_DEG, and within SAME_CHANNEL_PIN_KM of
 * each other, or, where the map puts both in a reef gap (pinOpening), in the same gap however far apart and never in
 * two. A wide opening is one channel end to end (Lankan Caves and the Furana pins, 2.5 km apart in North Malé's 3.3 km
 * gap, ran opposite ways when read as two), and two openings are two channels however close (Furana South and Club Med
 * Corner, between Furanafushi and Hulhumalé, 0.8 km from Furana North: the owner's call, Dec 2026).
 */
function sameChannel(site: ChannelPin, bearing: number, pin: ChannelPin, deg: number): boolean {
  if (Math.abs(((deg - bearing + 540) % 360) - 180) > SAME_CHANNEL_MAX_TURN_DEG) return false;
  const gap = pinOpening(site);
  const other = pinOpening(pin);
  if (gap != null && other != null) return gap === other;
  return distanceKm(pin, site) <= SAME_CHANNEL_PIN_KM;
}

const pinOpeningMemo = new Map<string, string | null>();

/**
 * The reef gap of data/openings.json a pin is in, as the map gives a gap its sites (gapFlows in lib/flow-gaps.ts):
 * among its own outline's gaps (those listing its atoll; all of them for a pin whose atoll has none), its nearest open
 * gap (not a reef-flat sill), when the pin lies within GAP_SITE_KM of that gap's edge. A pin inside a sill and outside
 * that gap is the sill's own channel, as the map gives it its own gate. Null for none. Static data, kept per position.
 */
function pinOpening(pin: ChannelPin): string | null {
  const key = `${pin.atollId ?? ""}|${pin.lat},${pin.lon}`;
  const kept = pinOpeningMemo.get(key);
  if (kept !== undefined) return kept;
  const all = readOpenings();
  const outline = all.filter((opening) => pin.atollId != null && opening.atollIds.includes(pin.atollId));
  const openings = outline.length > 0 ? outline : all;
  const edgeKm = (opening: ReefOpening) => distanceKm(pin, opening) - opening.widthM / 2000;
  let best: ReefOpening | null = null;
  for (const opening of openings) {
    if (opening.reefFlatBridges) continue;
    if (best == null || edgeKm(opening) < edgeKm(best)) best = opening;
  }
  const name = (opening: ReefOpening) => `${opening.wayId}@${opening.lat},${opening.lon}`;
  const sill = openings.find((opening) => opening.reefFlatBridges && edgeKm(opening) <= 0);
  let found: string | null = null;
  if (best != null && edgeKm(best) <= 0) found = name(best);
  else if (sill) found = `sill:${name(sill)}`;
  else if (best != null && edgeKm(best) <= GAP_SITE_KM) found = name(best);
  if (pinOpeningMemo.size >= 5000) pinOpeningMemo.clear();
  pinOpeningMemo.set(key, found);
  return found;
}

/**
 * The site's hours with the sea level of its channel: of its own series and those of the catalog channels in the same
 * channel (sameChannel) that loaded, the one fetched last (the newest Open-Meteo run; the pin id breaks a tie), so
 * every pin of one channel reads one tide. Each pin's series is refreshed on its own clock, and two runs of the ocean
 * model a few hours apart move the turn of the tide by up to an hour: three pins in one channel then turned an hour
 * apart, one outgoing while the others were incoming (Himandhoo, North Ari, Dec 2026). An hour the chosen series lacks
 * keeps the site's own level; the current is untouched.
 *
 * The harmonic tide too (MarineHour.tideM, which the forecast's tide reads): each pin's is worked out at its own
 * seaward point, a few minutes apart where one is stepped out further. It does not change with the model run, so it is
 * not taken from the series fetched last: given the points, every pin works its tide out at the point of the pin with
 * the lowest id in the channel (`channel`, every pin in it whether or not its series loaded, since the tide needs only
 * the point; the mates that loaded when it is not given), for every one of its own hours, so the pins agree from
 * refresh to refresh and where their series start a day apart. Without points, the chosen series' tide is taken only
 * where it has one at every one of this site's hours, so the site's tide is all one series or all its own.
 */
export function sameChannelLevels(
  own: ChannelSeries & { hours: MarineHour[] },
  mates: readonly ChannelSeries[],
  channel: readonly { pin: Pick<Site, "id">; point: { lat: number; lon: number } }[] = mates.flatMap((mate) =>
    mate.point ? [{ pin: mate.pin, point: mate.point }] : [],
  ),
  ownSetsTide = true,
): MarineHour[] {
  let chosen: ChannelSeries = own;
  for (const mate of mates) {
    if (mate.fetchedAt > chosen.fetchedAt || (mate.fetchedAt === chosen.fetchedAt && mate.pin.id < chosen.pin.id)) chosen = mate;
  }
  // A pin added in the app never sets its catalog channel's tide (as it never lends drift): it reads theirs.
  let tideFrom: { pin: Pick<Site, "id">; point?: { lat: number; lon: number } } = ownSetsTide || channel.length === 0 ? own : channel[0];
  for (const member of channel) if (member.pin.id < tideFrom.pin.id) tideFrom = member;
  const level = new Map(chosen.hours.map((hour) => [hour.time, hour.seaLevelM]));
  const levelled =
    chosen === own
      ? own.hours
      : own.hours.map((hour) => {
          const shared = level.get(hour.time);
          // A masked or missing hour (null) in the chosen series lacks a level too: the site keeps its own.
          return shared == null ? hour : { ...hour, seaLevelM: shared };
        });
  if (own.point && tideFrom.point) {
    return tideFrom === own ? levelled : withHarmonicTide(tideFrom.point.lat, tideFrom.point.lon, levelled);
  }
  if (chosen === own) return own.hours;
  const tide = new Map(chosen.hours.map((hour) => [hour.time, hour.tideM]));
  const shareTide = own.hours.every((hour) => {
    const shared = tide.get(hour.time);
    return typeof shared === "number" && Number.isFinite(shared);
  });
  return shareTide ? levelled.map((hour) => ({ ...hour, tideM: tide.get(hour.time) })) : levelled;
}

/** A pin's series for sameChannelLevels: `point` is where it was fetched, where its harmonic tide was worked out. */
type ChannelSeries = {
  pin: Pick<Site, "id">;
  hours: readonly MarineHour[];
  fetchedAt: number;
  point?: { lat: number; lon: number };
};

/**
 * Catalog channel pins within PUSH_SHARE_KM, facing within PUSH_SHARE_MAX_TURN_DEG of each other, share the push
 * bearing, weighted by a Gaussian of distance (sigma PUSH_SHARE_SIGMA_KM): the same weights as the map's gaps
 * (gapPushBearing in lib/flow-gaps.ts).
 */
export const PUSH_SHARE_SIGMA_KM = 2;
export const PUSH_SHARE_KM = 5;
export const PUSH_SHARE_MAX_TURN_DEG = 30;

/**
 * The bearing the ocean current is projected on for a channel's through-flow push: the weighted mean of the bearings
 * of the site's own channel (its pins chained within SAME_CHANNEL_PIN_KM and SAME_CHANNEL_MAX_TURN_DEG, channelGroup)
 * and of the catalog channels within PUSH_SHARE_KM of that channel's centre facing within PUSH_SHARE_MAX_TURN_DEG of
 * its mean bearing, each weighted by a Gaussian of its distance from the centre (PUSH_SHARE_SIGMA_KM) and by its share
 * of its own channel. Openings a few kilometres apart on one side of an atoll read the same ocean cell, tide and
 * lagoon; when the current runs nearly along the rim, a few degrees between their bearings alone used to turn one in
 * and the other out (HP Reef and Middle Point, North Malé, Dec 2026, 0.9 km apart; then Lankan Caves against the
 * Furana channels 2.5 km south, whose 11 degrees held them in on a falling tide while Lankan turned out). The weights
 * let the shared bearing turn smoothly along the rim. Every pin of one channel gets the same bearing; a pin added in
 * the app, which no catalog pin sees, takes its catalog channel's. Arrows, sample points and the rest of the model
 * keep each pin's own bearing.
 */
export function sharedPushBearing(
  site: Pick<Site, "lat" | "lon"> & Partial<Pick<Site, "sourceUrl">>,
  bearing: number,
  lenders: readonly DriftLender[],
): number {
  // Pins in one channel (channelGroup) take one bearing: the mean is taken about the channel's centre and facing, not
  // each pin's own, so two of its pins never get bearings a fraction of a degree apart. A pin added in the app is
  // never a catalog pin's lender, so where its channel has catalog pins it takes theirs and leaves its own out.
  const group = channelGroup(site, bearing, lenders);
  const own = site.sourceUrl === "user" && group.size > 0 ? [] : [{ pin: site, deg: bearing }];
  const mates = lenders.filter((lender) => group.has(lender.pin));
  const members = [...own, ...mates];
  const centre = {
    lat: members.reduce((sum, member) => sum + member.pin.lat, 0) / members.length,
    lon: members.reduce((sum, member) => sum + member.pin.lon, 0) / members.length,
  };
  const facing = meanBearing(members.map((member) => ({ deg: member.deg, weight: 1 })));
  // A channel counts once however many dive sites it has: the pins of each channel (the site's own and every other,
  // grouped the same way, channelGroup) split one weight, so a cluster of pins does not outweigh a channel with one.
  // Shares are worked out before the reach and turn cut, so a channel half inside it does not jump in weight.
  const rest = lenders.filter((lender) => !group.has(lender.pin));
  const restShares = channelShares(rest);
  const kept = rest
    .map((lender, index) => ({ lender, share: restShares[index] }))
    .filter(
      ({ lender }) =>
        distanceKm(lender.pin, centre) <= PUSH_SHARE_KM &&
        Math.abs(((lender.deg - facing + 540) % 360) - 180) <= PUSH_SHARE_MAX_TURN_DEG,
    );
  const all = [...members, ...kept.map(({ lender }) => lender)];
  const shares = [...members.map(() => 1 / members.length), ...kept.map(({ share }) => share)];
  return meanBearing(
    all.map((item, index) => {
      const km = distanceKm(item.pin, centre);
      return { deg: item.deg, weight: shares[index] * Math.exp(-(km * km) / (2 * PUSH_SHARE_SIGMA_KM * PUSH_SHARE_SIGMA_KM)) };
    }),
  );
}

/** Each pin's share of its channel's one weight, the pins split into channels as channelPartition splits them. */
function channelShares(pins: readonly ChannelMember[]): number[] {
  const label = channelPartition(pins);
  const count = new Map<number, number>();
  for (const item of label) count.set(item, (count.get(item) ?? 0) + 1);
  return label.map((item) => 1 / (count.get(item) ?? 1));
}

/** The weighted vector mean of compass bearings, degrees in [0, 360). */
function meanBearing(items: readonly { deg: number; weight: number }[]): number {
  let east = 0;
  let north = 0;
  for (const { deg, weight } of items) {
    east += weight * Math.sin((deg * Math.PI) / 180);
    north += weight * Math.cos((deg * Math.PI) / 180);
  }
  return ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
}

/**
 * The hours with each current turned so that its component along `bearing` is the one along `pushBearing`: the
 * through-flow (projected on the site's own bearing) then pushes as on the shared one. The component across the
 * bearing is kept. Unchanged when the two bearings are the same.
 */
export function pushedOnSharedBearing(hours: MarineHour[], bearing: number, pushBearing: number): MarineHour[] {
  if (Math.abs(((pushBearing - bearing + 540) % 360) - 180) < 1e-9) return hours;
  const ne = Math.sin((bearing * Math.PI) / 180);
  const nn = Math.cos((bearing * Math.PI) / 180);
  const se = Math.sin((pushBearing * Math.PI) / 180);
  const sn = Math.cos((pushBearing * Math.PI) / 180);
  return hours.map((hour) => {
    const speed = hour.currentVelocityMs;
    const direction = hour.currentDirectionDeg;
    if (speed == null || direction == null || !Number.isFinite(speed) || !Number.isFinite(direction)) return hour;
    const east = speed * Math.sin((direction * Math.PI) / 180);
    const north = speed * Math.cos((direction * Math.PI) / 180);
    const change = east * se + north * sn - (east * ne + north * nn);
    const e = east + change * ne;
    const n = north + change * nn;
    const turned = Math.hypot(e, n);
    return { ...hour, currentVelocityMs: turned, currentDirectionDeg: turned > 0 ? ((Math.atan2(e, n) * 180) / Math.PI + 360) % 360 : 0 };
  });
}
