import { resolveBearing } from "./bearing";
import { rimAreaKm2, rimForAtoll, rimWayId, type RimRing } from "./rim";
import { inFlightPerRequest } from "./cloudflare";
import { atollRing, atollRingLevel, type AtollRing } from "./atoll-ring";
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
  parseWall,
  sectionInput,
  throughflowAt,
} from "./forecast";
import { applyAxisReports } from "./axis-reports";
import {
  balancedSources,
  channelSource,
  CHANNEL_WEIGHT_KM,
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
import { stampOf } from "./map-inputs";
import { channelPushBearing, channelForPin, channelOf, channelSite, readChannels, type Channel } from "./channels";
import { crossesRim, followTarget, siteRoute } from "./site-type";
import { addSeriesReads, fetchMarine, inFlightKey, marineSeriesStale, newSeriesReads, seawardPoint, seriesWindowKey, siteMarineHours, type FetchOptions, type MarineFetch, type SeriesReads } from "./marine";
import { DRIFT_EDGE_HOLD_HOURS, driftWeight, lessMeanPush, PUSH_SHARE_MAX_KM, pushedOnBearing, smoothedDriftHours, type LagoonChannel } from "./drift-smoothing";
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

/** Forgets every atoll's lagoon openings and the channels round it, so the next load builds them again. The warm-up starts with it. */
export function clearLagoonMemo(): void {
  lagoonMemo.clear();
  channelsMemo.clear();
  partnerMemo.clear();
}

/**
 * The openings of an atoll's lagoon: its porous rim from the ring points, and each channel round its outline
 * (outlineChannels) with its own net flow, those of an atoll sharing the outline included, so North Ari's lagoon sites feel South Ari's channels as the map's flow layer does. Empty when the atoll has no ring level yet. Kept ten minutes per outline and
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
    // Every channel round the outline, each as its own forecast reads it: its own series, shared drift and push.
    const headTau = canonical.flowOnly ? Infinity : undefined;
    const channelOpenings = (
      await Promise.all(
        outlineChannels(atoll, mates).map(async ({ site, deg, channel }) => {
          const outside = fallbackPoint(site, atoll);
          // A channel whose last fetch failed is not waited on again (skipFailed), as with drift lenders: with every
          // channel round a shared outline (about 80 at Ari) a page in an outage would otherwise wait on each.
          const marine = await siteMarineHours(site.lat, site.lon, deg, outside.lat, outside.lon, {
            ...own,
            seawardKm: seawardKmFor(site.id),
            skipFailed: true,
          });
          if (!marine.ok) {
            if (marine.pending) pending = true;
            return null;
          }
          const shared = await sharedDriftHours(site, mates, atoll, deg, marine, own);
          if (shared.pending) pending = true;
          // A pin in no gap stands for its channel, as wide as measured there.
          const widthM = channel?.gapWidthM ?? (site.atlasWidthConfidence === "checked" ? site.atlasWidthM : undefined);
          const weightKm = widthM != null ? widthM / 1000 : CHANNEL_WEIGHT_KM;
          return channelSource(site, shared.hours, deg, headElsewhere(marine) ? undefined : ring.level, weightKm, headTau);
        }),
      )
    ).filter((item) => item != null);
    // The rim leaks over reef flats and through gaps, not through islands (openRimSources).
    // A flow-only outline's ring spans several natural atolls: its mean is no lagoon level, so no head across it.
    const porous = rimSources(ring, headTau);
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

/** Whether a head across the atoll drives the site at all: a channel in an atoll of its own. */
function hasHead(route: ForecastRoute, atoll: Atoll | undefined): atoll is Atoll {
  // A flow-only outline's ring spans several natural atolls: its mean is no lagoon level.
  return atoll != null && !atoll.flowOnly && route === "channel";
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
  if (!hasHead(route, atoll)) return undefined;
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

/**
 * The ocean point a channel falls back on when its own series cannot be fetched: of the atolls drawn on its outline,
 * the nearest one's, so a channel reads the same series whichever of them asks (its dive sites, the lagoon, the map).
 */
function fallbackPoint(site: Pick<Site, "lat" | "lon">, atoll: Atoll): { lat: number; lon: number } {
  const points = outlineAtolls(atoll).map((owner) => ({ lat: owner.oceanLat, lon: owner.oceanLon }));
  return points.reduce((best, point) => (distanceKm(point, site) < distanceKm(best, site) ? point : best));
}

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
  const fallback = crossesRim(site, mates) ? fallbackPoint(site, atoll) : outside;
  const marine = await siteMarineHours(site.lat, site.lon, bearing, fallback.lat, fallback.lon, {
    ...options,
    seawardKm: seawardKmFor(site.id),
  });
  if (!marine.ok) return { ok: false, bearing, bearingSource };
  const shared = crossesRim(site, mates) ? await sharedDriftHours(site, mates, atoll, bearing, marine, options) : null;
  const hours = shared?.hours ?? marine.hours;

  return {
    ok: true,
    bearing,
    bearingSource,
    hours,
    fetchedAt: Math.min(marine.fetchedAt, shared?.staleSince ?? Number.POSITIVE_INFINITY),
    stale: marine.stale || marineSeriesStale(marine.hours) || shared?.staleSince != null,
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
 * The place whose forecast a site shows. A dive site in a reef opening shows that opening's (channelOf): the channel's
 * place, bearing, section and series, never its own. A site that names another in flowFromSiteId shows what that one
 * shows. Any other shows its own: walls, strait and lagoon sites, and a channel pin in no mapped opening.
 */
export function flowSite(site: Site, mates: readonly Site[]): Site {
  const channel = channelOf(site, mates);
  return channel ? channelSite(channel, site.atollId) : (followTarget(site, mates) ?? site);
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
  // A pin in a channel runs on the channel's place, bearing and section; it keeps its own type.
  const flow = flowSite(site, mates);
  const marine = await checkedMarine(flow, mates, atoll, options);
  const route = siteRoute(flow, mates, marine.bearing);
  const siteType = site.siteType ?? null;
  // A curved channel's outgoing heading is told at the pin (HP Reef), so it comes from the pin, not its opening.
  const outgoingBearingDeg = (followTarget(site, mates) ?? site).outgoingBearingDeg ?? null;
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
  const ringLevel = marine.noHead ? undefined : await ringLevelFor(route.route, atoll, options);
  const hours = forecastHours({
    hours: marine.hours,
    inwardBearingDeg: marine.bearing,
    reports: axisReportsOnBearing(reports, marine.bearing),
    ringLevel,
    headMissing: ringLevel == null && hasHead(route.route, atoll) && rimForAtoll(atoll) != null,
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

/** Where a place's marine series is fetched: its seaward point at its own step-out. */
function samplePoint(site: Pick<Site, "id" | "lat" | "lon">, bearing: number): { lat: number; lon: number } {
  return seawardPoint(site.lat, site.lon, bearing, seawardKmFor(site.id));
}

/** Every channel round each outline, by the line-up of catalog pins. Cleared with the lagoon memo, and past this many. */
const CHANNELS_MEMO_MAX = 200;
const channelsMemo = new Map<string, OutlineChannel[]>();

/** Line-up hashes by mates list and atolls: a map build asks for every site of an atoll with the same list. */
const lineUpKeys = new WeakMap<readonly Site[], Map<string, string>>();

/**
 * What decides which catalog pins are channels of their own: the place and kind of every pin of the atolls in `owners`
 * (those sharing an outline), hashed. Whether a pin crosses the rim depends on the passes near it and on its alongReef
 * and flowFromSiteId, and a fallback bearing on the seeded mates, so any change among them must miss the memo.
 */
function lineUpKey(mates: readonly Site[], owners: ReadonlySet<string>): string {
  let byAtolls = lineUpKeys.get(mates);
  if (!byAtolls) lineUpKeys.set(mates, (byAtolls = new Map()));
  const lineUp = [...owners].sort().join(",");
  const kept = byAtolls.get(lineUp);
  if (kept) return kept;
  const key = stampOf(
    ...mates
      .filter((mate) => owners.has(mate.atollId))
      .map(
        (mate) =>
          `${mate.id}:${mate.lat}:${mate.lon}:${mate.siteType ?? ""}:${mate.siteTypeSource ?? ""}:${mate.sourceUrl}:${mate.inwardBearingDeg ?? ""}:${mate.alongReef ?? ""}:${mate.flowFromSiteId ?? ""}`,
      ),
  );
  byAtolls.set(lineUp, key);
  return key;
}

/**
 * A channel round an outline: its place as the forecast reads it, its inward bearing and where its series is fetched.
 * `pushDeg` is the bearing the ocean current pushes on: the way its side of the atoll faces (channelPushBearing), not its
 * own axis.
 */
export type OutlineChannel = { site: Site; deg: number; pushDeg: number; point: { lat: number; lon: number }; channel: Channel | null };

/**
 * Every channel round the atoll's outline: each open reef gap (lib/channels.ts), and each catalog channel pin that is
 * in none (Beyru Thila, off an open coast), which stands for a channel of its own. An atoll sharing the outline is the
 * same sea and lagoon (outlineAtolls), so its pins count too. Dive sites in a gap add nothing, and nor do pins added in
 * the app, in a gap or not.
 */
export function outlineChannels(atoll: Atoll, mates: readonly Site[]): OutlineChannel[] {
  const owners = new Map(outlineAtolls(atoll).map((owner) => [owner.id, owner]));
  const wayId = atoll.rimSourceUrl ? rimWayId(atoll) : "";
  const key = `${atoll.id}|${atoll.rimSourceUrl}|${lineUpKey(mates, new Set(owners.keys()))}`;
  const kept = channelsMemo.get(key);
  if (kept) return kept;
  const place = (site: Site, channel: Channel | null): OutlineChannel => {
    const { deg } = bearingOnOwnAtoll(site, mates, owners, atoll);
    const pushDeg = channelPushBearing(site, rimForAtoll(atoll)) ?? deg;
    return { site, deg, pushDeg, point: samplePoint(site, deg), channel };
  };
  const gaps = readChannels()
    .filter((channel) => wayId !== "" && channel.wayId === wayId)
    .map((channel) => place(channelSite(channel, atoll.id), channel));
  const loose = mates
    .filter((mate) => owners.has(mate.atollId) && mate.sourceUrl !== "user" && crossesRim(mate, mates) && !channelForPin(mate))
    .map((mate) => place(mate, null));
  const found = [...gaps, ...loose];
  if (channelsMemo.size >= CHANNELS_MEMO_MAX) channelsMemo.clear();
  channelsMemo.set(key, found);
  return found;
}

/** The bearing the ocean current pushes a channel on before any sharing (OutlineChannel.pushDeg), worked out the same where it is not listed: a pin added in the app, in no gap. */
function ownPushDeg(site: Site, mates: readonly Site[], atoll: Atoll, bearing: number): number {
  const listed = outlineChannels(atoll, mates).find((item) => item.site.id === site.id);
  return listed?.pushDeg ?? channelPushBearing(site, rimForAtoll(atoll)) ?? bearing;
}

/**
 * The channels that share a channel's push (lib/drift-smoothing.ts): the others round its outline within
 * PUSH_SHARE_MAX_KM. Each lends once, however many dive sites it has.
 */
export function driftLenders(site: Site, mates: readonly Site[], atoll: Atoll): OutlineChannel[] {
  return outlineChannels(atoll, mates).filter((item) => item.site.id !== site.id && distanceKm(item.site, site) <= PUSH_SHARE_MAX_KM);
}

/**
 * A lagoon smaller than this has no net push through its channels (lessMeanPush), km² inside the outline. Rasdhoo,
 * Gaafaru, Goidhoo and Addu are 60 to 150 km² behind nearly unbroken reef. The next is over 500, and those leak over tens
 * of kilometres of open rim, through which the lagoon model gives the water back (balancedSources).
 */
export const SMALL_LAGOON_KM2 = 300;

/** Whether what the current drives in through some of an atoll's channels has only the others to leave by. */
export function drainsThroughChannels(atoll: Atoll): boolean {
  const rim = atoll.flowOnly ? null : rimForAtoll(atoll);
  return rim != null && rimAreaKm2(rim) < SMALL_LAGOON_KM2;
}

/** A series fit to lend its drift: fetched at the lender's own sample point, fresh by age and by its newest hour. */
export function lendsDrift(marine: MarineFetch): marine is Extract<MarineFetch, { ok: true }> {
  return marine.ok && !marine.stale && !marineSeriesStale(marine.hours);
}

/**
 * A channel's hours with the push it shares with its neighbours, and at a small lagoon less the channels' mean push
 * (drainsThroughChannels). Each lender is fetched at its own sample point; one failed or stale lends nothing, and so
 * does one still on its first fetch when the caller does not wait (wait: false); `pending` says one was, and `staleSince`, when
 * a small lagoon's push rests on old series of other channels, when the oldest was fetched. A channel on
 * the atoll's ocean point (fromFallback) shares nothing, as that is another place's current.
 *
 * A small lagoon's pushes must add up to nothing, so each channel there reads the same series at the same weights as
 * the mean does (lagoonSeries): stale ones lend too, as when a model run is missed they are all as old as the channel's
 * own, but not one too old to last the week. A channel whose own is left out, or that is on the ocean point, takes its
 * neighbours' current; the series it came with stands in only while too few channels have one for a mean. The one path for a channel's own forecast and for its opening in the lagoon flow.
 */
async function sharedDriftHours(
  site: Site,
  mates: readonly Site[],
  atoll: Atoll,
  bearing: number,
  marine: Extract<MarineFetch, { ok: true }>,
  options: FetchOptions,
): Promise<{ hours: MarineHour[]; pending: boolean; staleSince: number | null }> {
  const ownPush = ownPushDeg(site, mates, atoll, bearing);
  const own = pushedOnBearing(marine.hours, bearing, ownPush);
  const small = drainsThroughChannels(atoll);
  if (marine.fromFallback && !small) return { hours: own, pending: false, staleSince: null };
  let pending = false;
  // Every other channel of a small lagoon, whose mean push reads them all; else those near enough to share.
  const others = small ? outlineChannels(atoll, mates).filter((item) => item.site.id !== site.id) : driftLenders(site, mates, atoll);
  const lent = await Promise.all(
    others.map(async (channel) => {
      // Waits as the caller does. The map (wait: false) never waits: a lender with no cache yet is queued and lends
      // nothing this time, until the warm-up or the next request fills it in. A site page, a report's saved prediction
      // and the warm-up wait for it, so what is saved with a report is the forecast the same hour shows a moment later.
      // A lender whose last fetch failed is not waited on again (skipFailed): during an Open-Meteo outage a page would
      // otherwise sit through one timeout per uncached lender. No tide: a lender lends its current only.
      const theirs = await fetchMarine(channel.point.lat, channel.point.lon, { ...options, skipFailed: true, tide: false });
      if (!theirs.ok && theirs.pending) pending = true;
      return { channel, hours: theirs.ok ? theirs.hours : [], fresh: lendsDrift(theirs), staleSince: theirs.ok && theirs.stale ? theirs.fetchedAt : null };
    }),
  );
  const lend = (hours: readonly MarineHour[], channel: OutlineChannel) => ({
    weight: driftWeight(distanceKm(channel.site, site), channel.pushDeg - ownPush),
    hours: pushedOnBearing(hours, bearing, channel.pushDeg),
  });
  if (!small) return { hours: smoothedDriftHours(own, lent.filter((item) => item.fresh).map(({ channel, hours }) => lend(hours, channel))), pending, staleSince: null };
  // The channel itself counts when it is one of the outline's own; a pin added in the app, in no gap, only reads the mean.
  const listed = outlineChannels(atoll, mates).find((item) => item.site.id === site.id);
  const [ownSeries, ...series] = lagoonSeries(
    [marine.fromFallback ? [] : marine.hours, ...lent.map((item) => item.hours)],
    [listed ? openingAreaM2(listed) : 0, ...lent.map(({ channel }) => openingAreaM2(channel))],
  );
  const shared = smoothedDriftHours(
    ownSeries.length > 0 ? own : withoutCurrent(own),
    lent.map(({ channel }, index) => lend(series[index], channel)),
  );
  const channels = [...(listed ? [lagoonChannel(listed, ownSeries)] : []), ...lent.map(({ channel }, index) => lagoonChannel(channel, series[index]))];
  const balanced = lessMeanPush(shared, bearing, channels);
  if (!balanced.some((hour) => hour.currentVelocityMs != null)) return { hours: own, pending, staleSince: null };
  const old = lent.flatMap((item, index) => (item.staleSince != null && series[index].length > 0 ? [item.staleSince] : []));
  return { hours: balanced, pending, staleSince: old.length > 0 ? Math.min(...old) : null };
}

/**
 * The series a small lagoon's channels may read, in the order given: one that has run out, or ends more than
 * DRIFT_EDGE_HOLD_HOURS before the longest, is left empty, as past its end it lends for that long only and the push
 * would jump where it stops. "Longest" is as far as half of the openings (`areasM2`) reach: while the feed comes back
 * from an outage one new series must not empty all the old ones, which leaves no balance (lessMeanPush). The same ones
 * for every channel, which keeps their pushes in balance.
 */
function lagoonSeries(all: readonly (readonly MarineHour[])[], areasM2: readonly number[]): (readonly MarineHour[])[] {
  const ends = all.map((hours) => (hours.length > 0 && !marineSeriesStale(hours) ? parseWall(hours[hours.length - 1].time) : Number.NEGATIVE_INFINITY));
  const half = areasM2.reduce((sum, area) => sum + area, 0) / 2;
  const reaching = (end: number) => ends.reduce((sum, other, index) => sum + (other >= end ? areasM2[index] : 0), 0);
  const last = Math.max(...ends.filter((end) => reaching(end) >= half));
  return all.map((hours, index) => (ends[index] >= last - DRIFT_EDGE_HOLD_HOURS * 60 * 60 * 1000 && Number.isFinite(ends[index]) ? hours : []));
}

const withoutCurrent = (hours: readonly MarineHour[]): MarineHour[] =>
  hours.map((hour) => ({ ...hour, currentVelocityMs: null, currentDirectionDeg: null }));

const lagoonChannel = (channel: OutlineChannel, hours: readonly MarineHour[]): LagoonChannel => ({
  lat: channel.site.lat,
  lon: channel.site.lon,
  hours,
  pushDeg: channel.pushDeg,
  areaM2: openingAreaM2(channel),
});

/**
 * The hours a ring point's open rim is crossed by (reefFlows), on its push bearing: at a small lagoon less the mean
 * push of its channels, as theirs are, so the rim beside a channel runs its way. Unchanged at any other atoll.
 */
export async function rimCrossingHours(ring: AtollRing, atoll: Atoll, mates: readonly Site[], options: FetchOptions): Promise<AtollRing["series"]> {
  if (!drainsThroughChannels(atoll)) return ring.series;
  const listed = outlineChannels(atoll, mates);
  const fetched = await Promise.all(
    listed.map(async ({ point }) => {
      const theirs = await fetchMarine(point.lat, point.lon, { ...options, skipFailed: true, tide: false });
      return theirs.ok ? theirs.hours : [];
    }),
  );
  const channels = lagoonSeries(fetched, listed.map(openingAreaM2)).map((hours, index) => lagoonChannel(listed[index], hours));
  return ring.series.map((hours, index) => hours && lessMeanPush(hours, ring.samples[index].pushDeg, channels));
}

/**
 * A channel's depth when nothing measured it, for the size of its opening: the median of those measured
 * (data/channels.json). UNKNOWN_CHANNEL_DEPTH_M is a pass at its deepest, chosen to add no boost, and would count an
 * unmeasured opening nearly twice.
 */
const TYPICAL_CHANNEL_DEPTH_M = 26;

/** The size of a channel's opening: its measured width by its depth, or a typical depth; a channel pin in no gap by its own section. */
export function openingAreaM2({ site, channel }: OutlineChannel): number {
  if (channel) return channel.widthM * (channel.depthM ?? TYPICAL_CHANNEL_DEPTH_M);
  const { channelWidthM, channelDepthM } = sectionInput(site);
  return (channelWidthM ?? CHANNEL_WEIGHT_KM * 1000) * (channelDepthM ?? TYPICAL_CHANNEL_DEPTH_M);
}
