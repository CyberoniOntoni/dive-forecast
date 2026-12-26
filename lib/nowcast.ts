import { parseWall } from "./forecast";
import { loadSite } from "./load-site";
import { stampOf } from "./map-inputs";
import { encodeWeek, type WeekSite } from "./nowcast-week";
import { newSeriesReads, type FetchOptions, type SeriesReads } from "./marine";
import { forecastReportsForFlows, readCatalog } from "./store";
import type { Atoll, BearingSource, ForecastRoute, HourForecast, Report, Site } from "./types";

export type SiteNowcast = {
  siteId: string;
  atollId: string;
  /** Null when the site has no atoll, so there is no arrow to point. */
  inwardBearingDeg: number | null;
  /** The outgoing arrow's heading at a curved channel (Site.outgoingBearingDeg); null when outgoing is opposite incoming. */
  outgoingBearingDeg: number | null;
  /** Where the bearing came from. Absent or null draws no estimate note. */
  bearingSource?: BearingSource | null;
  /** Which model made the hours, and so how their direction reads. */
  forecastRoute: ForecastRoute;
  /** Set on every route but "channel": the heading its "incoming" means. */
  alongHeadingDeg?: number | null;
  hour: HourForecast | null;
  unavailable: boolean;
  /** True when this hour is the last cached series. */
  stale?: boolean;
  /** Unix ms when the marine series was fetched. Null when there is no hour. */
  fetchedAt?: number | null;
};

const MAX_NOWCAST_DELTA_MS = 90 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * The hour on the dot a nowcast for this wall shows, as a wall: the nearest, the earlier at half past, as
 * nearestForecastHour picks from hourly series. The wall as given when it does not parse.
 */
export function nowcastHourWall(maldivesWall: string): string {
  const ms = parseWall(maldivesWall);
  if (Number.isNaN(ms)) return maldivesWall;
  const hour = Math.floor(ms / HOUR_MS) * HOUR_MS;
  return new Date(ms - hour > HOUR_MS / 2 ? hour + HOUR_MS : hour).toISOString().slice(0, 16);
}

/** Closest hour to a Maldives wall clock. Equal distance keeps the earlier hour. Farther than 90 minutes is none. */
export function nearestForecastHour(
  hours: readonly HourForecast[],
  maldivesWall: string,
): HourForecast | null {
  if (hours.length === 0) return null;
  const target = parseWall(maldivesWall);
  if (Number.isNaN(target)) return null;

  let closest: HourForecast | null = null;
  let closestDistance = Number.POSITIVE_INFINITY;
  for (const hour of hours) {
    const hourMs = parseWall(hour.time);
    if (Number.isNaN(hourMs)) continue;
    const distance = Math.abs(hourMs - target);
    if (distance < closestDistance) {
      closest = hour;
      closestDistance = distance;
    }
  }
  if (closestDistance > MAX_NOWCAST_DELTA_MS) return null;
  return closest;
}

/**
 * A site with the reports its forecast reads, and a stamp of both. The published catalog (its neighbours, lenders and
 * channels) and the series are the rest of what its nowcast is made from: for one hour, catalog and series, equal
 * stamps make equal nowcasts. Only a report at the site or in its channel's group (forecastReportsForFlow) moves it;
 * the lagoon model and drift sharing read the model before reports.
 */
export type NowcastInput = { site: Site; reports: Report[]; stamp: string };

export function nowcastInputs(sites: readonly Site[], stamped = true): NowcastInput[] {
  // The map list can include a pin the diver just added. Its neighbours come from the published catalog.
  const mates = readCatalog().sites;
  const reports = forecastReportsForFlows(sites, mates);
  return sites.map((site, at) => ({
    site,
    reports: reports[at],
    stamp: stamped ? stampOf(JSON.stringify(site, forecastFields), JSON.stringify(reports[at])) : "",
  }));
}

/**
 * Site fields the forecast never reads: what the site page shows about it (texts, photos, the top of the dive, sources)
 * and who added it. The dive's deepest point is not one: it sizes a channel measured on the Atlas (sectionInput).
 * Left out of the stamp, so an approved edit of the site's text does not make its nowcast again.
 * sourceUrl stays: "user" marks a diver's pin, which the bearing and drift lenders read. A field missing here only
 * costs a rebuild; one the forecast reads must never be added.
 */
const DISPLAY_ONLY = new Set<string>([
  "name",
  "addedBy",
  "addedAt",
  "diveTopM",
  "depthSourceUrl",
  "channelSourceUrl",
  "channelLeads",
  "pinPlacement",
  "pinNote",
  "description",
  "howToDive",
  "photos",
  "gridSeabedDepthM",
] satisfies (keyof Site)[]);

/** JSON.stringify's replacer for a site's stamp: its own display-only fields left out. */
function forecastFields(this: unknown, key: string, value: unknown): unknown {
  return DISPLAY_ONLY.has(key) && this != null && typeof this === "object" && "atollId" in this ? undefined : value;
}

export function nowcastSites(
  sites: readonly Site[],
  atolls: readonly Atoll[],
  maldivesWall: string,
  options: FetchOptions = { wait: false },
): Promise<SiteNowcast[]> {
  // Nothing here keeps a list, so its inputs are not stamped.
  return nowcastsFor(nowcastInputs(sites, false), atolls, maldivesWall, options).then((made) => made.map(({ nowcast }) => nowcast));
}

/**
 * A nowcast, with the same load's whole week for the map's time picker and what it read; both null for one kept as it was.
 * `next`: the same site's nowcast for nowcastsFor's nextHour, when one was asked for and the site was loaded.
 */
export type MadeNowcast = { nowcast: SiteNowcast; next?: SiteNowcast; week: WeekSite | null; reads: SeriesReads | null };

/**
 * The nowcasts for the inputs, in their order, each with what its load read (lib/map-inputs.ts). `kept` holds nowcasts
 * that are still current, by site id: those sites are not loaded again.
 */
export function nowcastsFor(
  inputs: readonly NowcastInput[],
  atolls: readonly Atoll[],
  maldivesWall: string,
  options: FetchOptions = { wait: false },
  kept: ReadonlyMap<string, SiteNowcast> = new Map(),
  nextHour?: string,
): Promise<MadeNowcast[]> {
  const atollById = new Map(atolls.map((atoll) => [atoll.id, atoll]));
  const mates = readCatalog().sites;
  return Promise.all(
    inputs.map(async (input) => {
      const same = kept.get(input.site.id);
      if (same) return { nowcast: same, week: null, reads: null };
      const reads = newSeriesReads();
      const atoll = atollById.get(input.site.atollId);
      return { ...(await nowcastOne(input, mates, atoll, maldivesWall, { ...options, reads }, nextHour)), reads };
    }),
  );
}

async function nowcastOne(
  { site, reports }: NowcastInput,
  mates: readonly Site[],
  atoll: Atoll | undefined,
  maldivesWall: string,
  options: FetchOptions,
  nextHour?: string,
): Promise<{ nowcast: SiteNowcast; next?: SiteNowcast; week: WeekSite }> {
  // The map never waits for a first fetch (options.wait false): a site with no cache yet shows no forecast until its
  // fetch lands. The scheduled warm-up waits, and refreshes series that are nearly due.
  const loaded = await loadSite(site, mates, atoll, reports, options);
  const hasHours = loaded.hours.length > 0;
  const shared = {
    siteId: site.id,
    inwardBearingDeg: loaded.bearing,
    outgoingBearingDeg: loaded.outgoingBearingDeg ?? null,
    bearingSource: loaded.bearingSource,
    forecastRoute: loaded.forecastRoute,
    alongHeadingDeg: loaded.alongHeadingDeg,
    stale: hasHours && loaded.stale,
    fetchedAt: hasHours ? loaded.fetchedAt : null,
  };
  // The hour on the dot, as a saved list keeps it (nowcastHourWall), so Node and a worker pick the same one.
  const nowcastAt = (wall: string): SiteNowcast => ({
    ...shared,
    atollId: site.atollId,
    hour: hasHours ? nearestForecastHour(loaded.hours, nowcastHourWall(wall)) : null,
    unavailable: !hasHours,
  });
  return {
    nowcast: nowcastAt(maldivesWall),
    ...(nextHour ? { next: nowcastAt(nextHour) } : {}),
    week: { ...shared, ...encodeWeek(loaded.hours) },
  };
}