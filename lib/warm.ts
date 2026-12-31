import { clearRingMemo } from "./atoll-ring";
import { appSetting } from "./cloudflare";
import { toMaldivesWall } from "./forecast";
import { buildFlowField, dropOldFlowFields } from "./flow-field-cache";
import { buildMapNowcasts, dropOldNowcasts } from "./nowcast-cache";
import { clearLagoonMemo } from "./load-site";
import { limitOpenMeteoTime } from "./marine";
import { checkModelRun } from "./model-runs";
import { refreshOceanGrid } from "./ocean-grid";
import { ready } from "./ready";
import { saveSeriesBundle } from "./series-bundle";
import { rimForAtoll } from "./rim";
import { loadOffshore } from "./sea-state";
import { listMergedSites, readCatalog } from "./store";
import { sameText } from "./session-token";
import { WARM_HEADER } from "./warm-path";

/**
 * Series at least this old are refreshed by the warm-up when their model's newest run is not known (and wind, on no
 * fixed run, always). The cron runs hourly, so a series just under this at one run is at most 5.5 hours old at the
 * next: still inside the 6-hour TTL (lib/marine.ts). SMOC and MFWAM series are refreshed once per model run and per
 * Maldives day instead (pointFetcher's isDue), however old.
 */
export const WARM_REFRESH_MS = 4.5 * 60 * 60 * 1000;
/**
 * How long the map's loads, and then the offshore waves', may ask Open-Meteo: Cloudflare stops a run at 15 minutes, and
 * one stopped before the map is saved leaves nothing. Past it the map is made from the series saved already.
 */
export const MAP_ASK_MS = 5 * 60 * 1000;
export const OFFSHORE_ASK_MS = 3 * 60 * 1000;
/** A run from this minute of the hour builds the next hour's map (the cron runs at :50); earlier, this hour's. */
const NEXT_HOUR_FROM_MINUTE = 40;

export type WarmResult = {
  hour: string;
  /** False when R2 refused the map's list: scheduled() then fails the run, so Trigger events show it. */
  saved: boolean;
  sites: number;
  atolls: number;
  /** Atolls whose offshore waves or wind could not be loaded. */
  offshoreFailed: number;
  /** Hours' maps and flow fields long past that were deleted. */
  dropped: number;
  ms: number;
};

/**
 * Keeps the caches ahead of the visitors, once an hour. The map's nowcasts are built and saved for the coming hour
 * (this hour's when run before minute 40), and on the way every site's series (the site's own, the ring points and
 * lagoon openings its model reads) is refreshed when WARM_REFRESH_MS old, by the same loads the pages run. Then every
 * atoll's offshore waves and wind, after the map so a down wave host cannot hold the map up. The map's current-flow
 * field for that hour is built next to its nowcasts. The ring and lagoon
 * memos are cleared first, so each atoll's are built once in the run from the refreshed series. One map build per
 * run. Pages still refresh by themselves if a run is missed.
 */
export async function warmCaches(now = Date.now()): Promise<WarmResult> {
  try {
    return await warm(now);
  } finally {
    limitOpenMeteoTime(null);
  }
}

async function warm(now: number): Promise<WarmResult> {
  const started = Date.now();
  await ready();
  const sites = listMergedSites();
  const atolls = readCatalog().atolls;
  const options = { refreshOlderThanMs: WARM_REFRESH_MS };
  const wall = toMaldivesWall(new Date(now).toISOString());
  const target =
    Number(wall.slice(14, 16)) >= NEXT_HOUR_FROM_MINUTE
      ? toMaldivesWall(new Date(Math.floor(now / 3_600_000 + 1) * 3_600_000).toISOString())
      : wall;
  clearRingMemo();
  clearLagoonMemo();
  // Learn each marine model's newest run first, however slow its metadata is: a point load waits only briefly for it,
  // and past that refreshes by age, which here would fetch hundreds of series that hold the newest run already.
  await Promise.all([checkModelRun("meteofrance_currents"), checkModelRun("meteofrance_wave")]);
  limitOpenMeteoTime(MAP_ASK_MS);
  const { saved } = await buildMapNowcasts(sites, atolls, target, options);
  // The flow animation's field for the same hour, from the series and lagoon openings the map build just loaded. A
  // failure here does not fail the run: the map builds its own field on the first visit.
  await buildFlowField(`${target.slice(0, 13)}:00`, options).catch((error: unknown) => console.warn("Flow field warm-up failed", error));
  // Every series those two builds read, in one file, for the isolates that build another hour or open a site page.
  await saveSeriesBundle();
  const dropped = (await dropOldNowcasts(now)) + (await dropOldFlowFields(now));
  limitOpenMeteoTime(OFFSHORE_ASK_MS);
  // Waves only for atolls with a forecast: a flow-only outline (no sites) has no sea state to show.
  const waved = atolls.filter((atoll) => !atoll.flowOnly);
  const offshore = await Promise.all(waved.map((atoll) => loadOffshore(atoll, options).catch(() => null)));
  // Last, so its calls to Open-Meteo hold nothing else up: only the flow layer's open sea reads it.
  await refreshOceanGrid().catch((error: unknown) => console.warn("Ocean grid refresh failed", error));
  // An atoll with an outline that got no wave side or no wind (no outline means no offshore samples at all).
  const offshoreFailed = offshore.filter(
    (item, index) => rimForAtoll(waved[index]) != null && (item == null || item.sides.length === 0 || item.wind == null),
  ).length;
  return {
    hour: target.slice(0, 13),
    saved,
    sites: sites.length,
    atolls: waved.length,
    offshoreFailed,
    dropped,
    ms: Date.now() - started,
  };
}

/** Whether a request carries the warm-up's token. False when AUTH_SECRET is not set. */
export function isWarmRequest(request: Request): boolean {
  const secret = appSetting("AUTH_SECRET");
  const token = request.headers.get(WARM_HEADER);
  return secret != null && token != null && sameText(secret, token);
}
