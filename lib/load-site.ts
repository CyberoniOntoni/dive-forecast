import { resolveBearing } from "./bearing";
import { rimAreaKm2, rimForAtoll, rimWayId, type RimRing } from "./rim";
import { inFlightPerRequest } from "./cloudflare";
import { mostlyStale, approachPoints, atollRing, atollRingLevel, type RingSample } from "./atoll-ring";
import {
  alongReefHours,
  alongReportReading,
  axisReportsOnBearing,
  straitHours,
  forecastHours,
  feedCoversWindow,
  headStartsBy,
  headWindowAt,
  speedsCoverReport,
  tideLevels,
  residualRangeAt,
  residualSlopeWindow,
  sectionInput,
  throughflowAt,
} from "./forecast";
import { applyAxisReports } from "./axis-reports";
import { fetchWind } from "./wind";
import { ringCentre, snapToWaveGrid } from "./wave-exposure";
import { LAGOON_REF_DEPTH_M, lagoonDepthFactor, lagoonHours, lagoonSink, type LagoonSink, type LagoonSource } from "./lagoon-flow";
import { lagoonPulls } from "./lagoon-paths";
import { lagoonParts } from "./lagoon-parts";
import { solveBasin, type Basin, type BasinOpening, type HeadPlace, type LagoonWind } from "./basin";
import { readOpenRim, type OpenStretch } from "./open-rim";
import { stampOf } from "./map-inputs";
import { channelPushBearing, channelForPin, channelOf, channelSite, readChannels, type Channel } from "./channels";
import { loadSeriesBundle } from "./series-bundle";
import { crossesRim, followTarget, siteRoute } from "./site-type";
import { addSeriesReads, fetchMarine, inFlightKey, marineSeriesStale, newSeriesReads, seawardPoint, seriesWindowKey, siteMarineHours, type FetchOptions, type MarineFetch, type SeriesReads } from "./marine";
import { driftWeight, PUSH_SHARE_MAX_KM, pushedOnBearing, smoothedDriftHours, type DriftSample } from "./drift-smoothing";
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
  /** A lagoon site no solved path reaches (a pin added in the app, or moved): its bands are PLAIN_LAGOON_BANDS. */
  plainLagoon?: boolean;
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

/**
 * An outline's lagoon solved as one body of water, and its openings with their flows for the lagoon model. `basin` is
 * null and `sources` empty while its ring has no level yet. `reads` is what the fetches read (every caller adds it to
 * its own options.reads), and `stale` says that its ring, its channels or the sea 15 km off are mostly old series.
 */
export type Lagoon = { basin: Basin | null; sources: LagoonSource[]; rim: OpenRimFlow[]; reads: SeriesReads; stale: boolean };
/** A stretch of open rim with the depth its size was taken at and its speed by hour, m/s, positive in. */
export type OpenRimFlow = OpenStretch & { depthM: number; speeds: ReadonlyMap<string, number> };
const lagoonMemo = new Map<string, { at: number } & Lagoon>();
/** Per request on a worker (perRequest); the memo above holds plain data and is shared. */
const lagoonLoadsInFlight = inFlightPerRequest<Lagoon>();
const sinkMemo = new Map<string, LagoonSink>();

/** Forgets every atoll's lagoon openings and the channels round it, so the next load builds them again. The warm-up starts with it. */
export function clearLagoonMemo(): void {
  lagoonMemo.clear();
  channelsMemo.clear();
  partnerMemo.clear();
}

/**
 * The atoll's lagoon this week (lib/basin.ts): every channel round its outline (outlineChannels) and every stretch of
 * open rim (lib/open-rim.ts) at once, so what comes in through some leaves through the others or lifts the lagoon.
 * Atolls sharing an outline share it. Kept ten minutes per outline and shared by every site asking at once, unless a
 * ring point or channel was still waiting on its first fetch: then the next load solves it again with what has arrived.
 */
export async function lagoonOf(atoll: Atoll, mates: readonly Site[], options: FetchOptions): Promise<Lagoon> {
  const lagoon = await sharedLagoon(atoll, mates, options);
  addSeriesReads(options.reads, lagoon.reads);
  return lagoon;
}

async function sharedLagoon(atoll: Atoll, mates: readonly Site[], options: FetchOptions): Promise<Lagoon> {
  // The long past window (options.past) has a lagoon of its own.
  const memoKey = seriesWindowKey(options, `outline:${rimWayId(atoll) || atoll.id}`);
  const kept = lagoonMemo.get(memoKey);
  if (kept && Date.now() - kept.at < LAGOON_MEMO_MS && kept.basin) return kept;
  const lagoonLoading = lagoonLoadsInFlight();
  const flightKey = inFlightKey(options, memoKey);
  const running = lagoonLoading.get(flightKey);
  if (running) return running;
  // The ring from the outline's first atoll by id, whichever atoll asks.
  const [canonical] = [...outlineAtolls(atoll)].sort((a, b) => a.id.localeCompare(b.id));
  const reads = newSeriesReads();
  const own = { ...options, reads };
  const load = (async (): Promise<Lagoon> => {
    const none: Lagoon = { basin: null, sources: [], rim: [], reads, stale: false };
    const outline = rimForAtoll(canonical);
    // Up to a hundred series below: read in one go where the warm-up left them so (its week only, lib/series-bundle.ts).
    if (!options.past && options.refreshOlderThanMs == null) await loadSeriesBundle();
    const ring = await atollRing(canonical, own);
    if (!outline || ring.level.length === 0) return none;
    let pending = (ring.pending ?? 0) > 0;
    const channels = outlineChannels(atoll, mates).filter((item) => item.channel != null);
    // One whose last fetch failed is not waited on again (skipFailed): with every channel round a shared outline
    // (about 80 at Ari) a page in an outage would otherwise wait on each. Its neighbours' heads stand in.
    const seriesAt = (point: { lat: number; lon: number }) => fetchMarine(point.lat, point.lon, { ...own, skipFailed: true });
    const usable = (marine: MarineFetch) => (marine.ok && !marineSeriesStale(marine.hours) ? marine.hours : null);
    // The same point, and so the same cached series, as the sea state's local chop. The past window has no wind.
    const centre = ringCentre(outline);
    const windPoint = snapToWaveGrid(centre);
    const [series, approach, wind] = await Promise.all([
      Promise.all(channels.map(({ point }) => seriesAt(point))),
      Promise.all(approachPoints(outline).map(seriesAt)),
      options.past ? null : fetchWind(windPoint.lat, windPoint.lon, { ...options, reads: undefined }),
    ]);
    // On its first fetch: what is saved without it is made again soon. Its age says nothing of the ocean model's run.
    if ([...series, ...approach].some((marine) => !marine.ok && marine.pending)) pending = true;
    if (wind && !wind.ok && wind.pending) {
      pending = true;
      reads.incomplete = true;
    }
    const solved = solvedLagoon(
      { rim: outline, wayId: rimWayId(canonical), depthM: canonical.lagoonMeanDepthM },
      { samples: ring.samples, series: ring.series.map((hours) => (hours && !marineSeriesStale(hours) ? hours : null)) },
      channels.map((channel, index) => ({ ...channel, hours: usable(series[index]) })),
      approach.map(usable),
      wind?.ok && !wind.stale ? { hours: wind.hours, centre } : undefined,
    );
    if (!solved) return none;
    const lagoon: Lagoon = { ...solved, reads, stale: ring.stale === true || mostlyStale(series) || mostlyStale(approach) };
    if (!pending) lagoonMemo.set(memoKey, { at: Date.now(), ...lagoon });
    return lagoon;
  })().finally(() => lagoonLoading.delete(flightKey));
  lagoonLoading.set(flightKey, load);
  return load;
}

/**
 * An outline's lagoon from the series round it: `ring` its ring points', `channels` its channels' and `approach` its
 * approachPoints', null where there is none (fewer than MIN_APPROACH_POINTS and the ring's current stands in). Null when it has no way in, or no opening has a head.
 */
export function solvedLagoon(
  outline: { rim: RimRing; wayId: string; depthM?: number },
  ring: { samples: readonly RingSample[]; series: readonly (readonly MarineHour[] | null)[] },
  channels: readonly (Pick<OutlineChannel, "site" | "pushDeg" | "channel"> & { hours: readonly MarineHour[] | null })[],
  approach: readonly (readonly MarineHour[] | null)[],
  wind?: LagoonWind,
): Omit<Lagoon, "reads" | "stale"> | null {
  const seaRound = ring.samples.flatMap((sample, index): HeadPlace[] => {
    const hours = ring.series[index];
    return hours ? [{ ...sample.on, pushDeg: sample.pushDeg, hours }] : [];
  });
  const openings = channels.flatMap(({ site, pushDeg, channel }) =>
    channel ? [{ id: site.id, lat: site.lat, lon: site.lon, pushDeg, widthM: channel.widthM, depthM: channelDepthM(channel), areaM2: openingAreaM2(channel) }] : [],
  );
  const stretches = readOpenRim(outline.wayId).map((stretch) => ({ ...stretch, pushDeg: channelPushBearing(stretch, outline.rim) ?? 0, widthM: stretch.lengthM, depthM: OPEN_RIM_DEPTH_M, areaM2: stretch.lengthM * OPEN_RIM_DEPTH_M }));
  const around = approach.filter((hours): hours is readonly MarineHour[] => hours != null);
  const basin = solveBasin({
    areaM2: rimAreaKm2(outline.rim) * 1e6,
    parts: lagoonParts(outline.rim),
    rim: outline.rim,
    depthM: outline.depthM,
    ring: seaRound,
    approach: around.length >= MIN_APPROACH_POINTS ? around : [],
    places: [...channels.flatMap(({ site, pushDeg, hours }) => (hours ? [{ lat: site.lat, lon: site.lon, pushDeg, hours }] : [])), ...seaRound],
    openings: [...openings, ...stretches],
    wind,
  });
  if (!basin) return null;
  const source = (opening: BasinOpening): LagoonSource => ({ lat: opening.lat, lon: opening.lon, weightKm: opening.areaM2 / LAGOON_REF_DEPTH_M / 1000, flow: basin.speedsAt(opening) });
  const rim = stretches.map(source);
  return {
    basin,
    sources: [...rim, ...openings.map((opening) => ({ ...source(opening), siteId: opening.id }))],
    rim: stretches.map(({ lat, lon, lengthM }, index) => ({ lat, lon, lengthM, depthM: OPEN_RIM_DEPTH_M, speeds: rim[index].flow })),
  };
}

/**
 * How deep a stretch of open rim is taken to be, metres. Nothing measured it: the Atlas maps no reef there, so it is
 * deeper than the few metres of a reef flat, and it is no pass.
 */
const OPEN_RIM_DEPTH_M = 15;
/** With fewer of the approachPoints than this, their mean is one side's current. */
const MIN_APPROACH_POINTS = 3;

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
): Promise<{ hours: HourForecast[]; axisDeg: number; staleSince: number | null; plain: boolean } | null> {
  const rim = rimForAtoll(atoll);
  if (!rim) return null;
  const { sources, stale, reads } = await lagoonOf(atoll, mates, options);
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
  const pulls = lagoonPulls(site, rimWayId(atoll), sources);
  const forecast = lagoonHours(site, sources, levels, sink, site.flowAxisDeg, lagoonDepthFactor(site.gridFloorDepthM), pulls);
  return forecast.axisDeg == null || forecast.hours.length === 0 ? null : { hours: forecast.hours, axisDeg: forecast.axisDeg, staleSince: stale ? reads.oldest : null, plain: pulls == null };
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
      /** The series is the atoll's ocean point's: another place's current, shared with no neighbour. */
      fromFallback: boolean;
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

  return {
    ok: true,
    bearing,
    bearingSource,
    hours: marine.hours,
    fetchedAt: marine.fetchedAt,
    stale: marine.stale || marineSeriesStale(marine.hours),
    noHead: headElsewhere(marine),
    fromFallback: marine.fromFallback === true,
  };
}

/**
 * What drives a channel: its speed in the solved lagoon, or, where there is none (an atoll with no outline, or whose
 * ring has too few points yet), its own tide and push, shared with its neighbours, against the ring level.
 */
async function channelDrive(
  site: Site,
  mates: readonly Site[],
  atoll: Atoll | undefined,
  marine: Extract<CheckedMarine, { ok: true }>,
  route: ForecastRoute,
  options: FetchOptions,
  solved = true,
): Promise<{ hours: MarineHour[]; speedsMs?: ReadonlyMap<string, number>; ringLevel?: RingLevel[]; staleSince?: number | null }> {
  if (solved && atoll && route === "channel" && rimForAtoll(atoll)) {
    const { basin, stale, reads } = await lagoonOf(atoll, mates, options);
    const speedsMs = basin?.speedsAt({ lat: site.lat, lon: site.lon, pushDeg: ownPushDeg(site, mates, atoll, marine.bearing), widthM: site.channelWidthM ?? site.gapWidthM });
    if (speedsMs && speedsMs.size > 0) return { hours: marine.hours, speedsMs, staleSince: stale ? reads.oldest : null };
  }
  const hours = atoll && crossesRim(site, mates) && !marine.fromFallback ? await sharedDriftHours(site, mates, atoll, marine.bearing, marine.hours, options) : marine.hours;
  return { hours, ringLevel: marine.noHead ? undefined : await ringLevelFor(route, atoll, options) };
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
  const loaded = (forecastRoute: ForecastRoute, alongHeadingDeg: number | null, hours: HourForecast[], staleSince: number | null = null): SiteLoad => ({
    bearing: marine.bearing,
    bearingSource: marine.bearingSource,
    siteType,
    forecastRoute,
    alongHeadingDeg,
    outgoingBearingDeg,
    hours,
    unavailable: false,
    // Old series the lagoon was solved from count as the site's own does, with their own age.
    stale: marine.stale || staleSince != null,
    fetchedAt: Math.min(marine.fetchedAt, staleSince ?? Number.POSITIVE_INFINITY),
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
    if (lagoon) return { ...loaded("lagoon", lagoon.axisDeg, onAxis(lagoon.hours, lagoon.axisDeg, "lagoon"), lagoon.staleSince), ...(lagoon.plain ? { plainLagoon: true } : {}) };
  }
  // A channel, or a lagoon site whose atoll has no outline or ring yet. Inside the lagoon it is never that sure.
  const allowHigh = replayAllowsHigh() && route.route !== "lagoon";
  const drive = await channelDrive(flow, mates, atoll, marine, route.route, options);
  const run = (by: typeof drive) =>
    forecastHours({
      ...by,
      inwardBearingDeg: marine.bearing,
      reports: axisReportsOnBearing(reports, marine.bearing),
      headMissing: by.ringLevel == null && hasHead(route.route, atoll) && rimForAtoll(atoll) != null,
      ...sectionInput(flow),
      ...(allowHigh ? {} : { allowHighConfidence: false }),
    });
  const hours = run(drive);
  const { speedsMs } = drive;
  if (!speedsMs || marine.hours.every(({ time }) => speedsMs.has(time) || time === marine.hours[0].time)) return loaded("channel", null, hours, drive.staleSince);
  // Hours the lagoon is not solved for (this series reaches a day the ring's does not yet) run the channel by itself.
  const known = new Set(hours.map((hour) => hour.time));
  const alone = run(await channelDrive(flow, mates, atoll, marine, route.route, options, false))
    .filter(({ time }) => !known.has(time))
    .map((hour): HourForecast => ({ ...hour, confidence: "low" }));
  return loaded("channel", null, [...hours, ...alone].sort((a, b) => a.time.localeCompare(b.time)), drive.staleSince);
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
  /** Whether headWindowM makes the tide slopes up to a solved channel's speed (Report.solvedFlow). */
  solvedFlow?: boolean;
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
  const { route } = siteRoute(flow, mates, marine.bearing);
  const solved = await channelDrive(flow, mates, atoll, marine, route, options);
  // An hour the lagoon is not solved for is saved as loadSite forecasts it: the channel by itself.
  const drive = solved.speedsMs && !speedsCoverReport(time, slopeWindowM, solved.speedsMs) ? await channelDrive(flow, mates, atoll, marine, route, options, false) : solved;
  const { hours, speedsMs, ringLevel: ring } = drive;
  return {
    headWindowM: headWindowAt(hours, time, ring, speedsMs),
    slopeWindowM,
    rangeM: residualRangeAt(marine.hours, time),
    ...(speedsMs ? { solvedFlow: true } : {}),
    throughflowM: speedsMs ? 0 : throughflowAt(hours, time, marine.bearing),
    // A solved channel's flow rests on the harmonic tide and is known wherever it has a speed.
    // Where its speeds start too late the past window may hold them, whatever is saved from this one.
    windowKnown: solved.speedsMs
      ? slopeWindowM[0] != null && headStartsBy(time, solved.speedsMs)
      : ring && ring.length > 0
        ? feedCoversWindow(marine.hours, time, ring)
        : slopeWindowM[0] != null,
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

/** A series fit to lend its drift: fetched at the lender's own sample point, fresh by age and by its newest hour. */
export function lendsDrift(marine: MarineFetch): marine is Extract<MarineFetch, { ok: true }> {
  return marine.ok && !marine.stale && !marineSeriesStale(marine.hours);
}

/**
 * A channel's hours with the push it shares with its neighbours, where its lagoon is not solved (channelDrive). Each
 * lender is fetched at its own sample point; one failed or stale lends nothing, and so does one still on its first
 * fetch when the caller does not wait (wait: false).
 */
async function sharedDriftHours(site: Site, mates: readonly Site[], atoll: Atoll, bearing: number, hours: MarineHour[], options: FetchOptions): Promise<MarineHour[]> {
  const ownPush = ownPushDeg(site, mates, atoll, bearing);
  const lent = await Promise.all(
    driftLenders(site, mates, atoll).map(async (channel): Promise<DriftSample | null> => {
      // A lender whose last fetch failed is not waited on again (skipFailed): during an Open-Meteo outage a page would
      // otherwise sit through one timeout per uncached lender. No tide: a lender lends its current only.
      const theirs = await fetchMarine(channel.point.lat, channel.point.lon, { ...options, skipFailed: true, tide: false });
      if (!lendsDrift(theirs)) return null;
      return { weight: driftWeight(distanceKm(channel.site, site), channel.pushDeg - ownPush), hours: pushedOnBearing(theirs.hours, bearing, channel.pushDeg) };
    }),
  );
  return smoothedDriftHours(pushedOnBearing(hours, bearing, ownPush), lent.filter((item) => item != null));
}

/**
 * A channel's mean depth over its floor's: the banks take the rest. The median of the 96 channels the bathymetry grid
 * gives both for (half of them 0.59 to 0.73).
 */
const MEAN_OF_FLOOR = 0.65;
/**
 * The floor of a channel nothing reads deep enough: what divers find in the channels where the grid's satellite depths
 * stop short (30 m at the median of 50, whatever the grid read there), and the owner's "about 30 m or less".
 */
const TYPICAL_FLOOR_M = 30;
/** Floor over width of the steepest channel divers have been to the bottom of: 30 m in one 110 m wide, in Meemu. */
const STEEPEST_CUT = 0.3;

/** The size of a channel's opening: its measured width by its mean depth. */
export function openingAreaM2(channel: Channel): number {
  return channel.widthM * channelDepthM(channel);
}

/**
 * Its section's mean depth, metres: as published or read across it on the grid, else its floor's share. A dive only
 * shows the floor is at least that deep, as a satellite reading does, so one short of the typical floor says nothing.
 * A cut under 100 m wide cannot be that deep: its floor is taken at STEEPEST_CUT of its width, or as read if deeper.
 */
export function channelDepthM({ widthM, depthM, depthFrom, floorM, floorFrom }: Channel): number {
  if (depthM != null && depthFrom !== "dive") return depthM;
  if (floorM != null && (floorFrom === "owner" || floorFrom === "grid")) return MEAN_OF_FLOOR * floorM;
  return MEAN_OF_FLOOR * Math.max(floorM ?? 0, Math.min(TYPICAL_FLOOR_M, STEEPEST_CUT * widthM));
}
