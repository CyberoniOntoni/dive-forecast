import { cacheGet, cachePut, dropOldHours } from "./cache-bucket";
import { runInBackground, workerEnv, type WorkerEnv } from "./cloudflare";
import { edgeRead, edgeWrite } from "./edge-cache";
import { FORECAST_MODEL_VERSION, parseWall } from "./forecast";
import { dataKey, learnNewestRun, seriesAsOf, seriesEpoch } from "./map-inputs";
import type { FetchOptions, SeriesReads } from "./marine";
import {
  nowcastHourWall,
  nowcastInputs,
  nowcastSites,
  nowcastsFor,
  type MadeNowcast,
  type NowcastInput,
  type SiteNowcast,
} from "./nowcast";
import type { WeekSite } from "./nowcast-week";
import { loadSeriesBundle } from "./series-bundle";
import { listMergedSites, readStore } from "./store";
import type { Atoll, Site, StoreData } from "./types";

/**
 * A site's saved nowcast with only a stale hour, a point it reads that gave no series, or a series older than the newest
 * run or day is made again after this, so what was missing joins once it is there. Also the timer for every site while
 * this isolate has not learnt the newest model run (seriesEpoch is null). A site with no hour that read every point it
 * reads (a pin with no atoll) is not: making it again from the same inputs gives the same nothing.
 */
const RETRY_MS = 5 * 60 * 1000;
const KEY_PREFIX = "nowcast/";
const WEEK_PREFIX = "nowcast-week/";
/** A data centre's copy of the week is not checked, only dropped, so a new report reaches it within this. */
const WEEK_EDGE_SECONDS = 10 * 60;
/** Maldives time is UTC+5 all year. */
const HOUR_MS = 60 * 60 * 1000;
const MALDIVES_OFFSET_MS = 5 * HOUR_MS;
/** How long a data centre keeps its copy of an hour's list: the hour, and a little over for clock skew. */
const EDGE_SECONDS = 65 * 60;
/** A list built this long before its hour is the warm-up's (at :50), made for it from series just refreshed. */
const WARM_AHEAD_MS = 10 * 60 * 1000;
/** A data centre's copy that is not current is checked against R2 at most this often per isolate. */
const CHECK_EVERY_MS = 60 * 1000;

/**
 * What a site's saved nowcast was made from: its inputs' stamp, the hour it shows (nowcastHourWall), when it was built,
 * when the oldest series it read was fetched (seriesAsOf), and whether a point it reads gave no series (still on its first fetch, or failed).
 */
type SavedEntry = { stamp: string; hour?: string; builtAt: number; seriesAsOf: number; incomplete?: boolean };

/**
 * An hour's list. `entries` runs beside `nowcasts`; a list saved before entries were kept has none, and is served
 * once more while every site is made again.
 */
type SavedNowcasts = { computedAt: number; dataKey?: string; entries?: SavedEntry[]; nowcasts: SiteNowcast[] };

/** Every site's week for the map's time picker, with the deploy that made it. */
type SavedWeek = { dataKey: string; sites: WeekSite[] };

type KeptNowcast = { nowcast: SiteNowcast; entry: SavedEntry };

/** A saved list held against the sites asked for. */
type Plan = {
  /** The saved nowcasts in the order asked for; null when a site has none (a pin just added). */
  served: SiteNowcast[] | null;
  /** The saved nowcasts that are still current, by site id: a rebuild keeps them and makes only the rest. */
  kept: Map<string, KeptNowcast>;
  /** True when every site is kept: there is nothing to make. */
  current: boolean;
};

/** When this isolate last checked each hour's list against R2: plain times, shared across requests, pruned to recent hours. */
const lastChecked = new Map<string, number>();

/**
 * The last list's inputs in this isolate, by the store snapshot they were read from (a worker keeps one snapshot while
 * the store is unchanged, lib/store.ts) and the site ids. The map's sites are the catalog's and that snapshot's pins
 * (listMergedSites), so the same pair has the same inputs, and a load stamps them only after a change. Plain data,
 * shared across requests.
 */
let lastInputs: { store: StoreData; ids: string; inputs: NowcastInput[] } | null = null;

function inputsFor(sites: readonly Site[]): NowcastInput[] {
  const store = readStore();
  const ids = sites.map((site) => site.id).join("\n");
  if (lastInputs?.store !== store || lastInputs.ids !== ids) lastInputs = { store, ids, inputs: nowcastInputs(sites) };
  return lastInputs.inputs;
}

/**
 * The map's nowcasts. On Node this is nowcastSites, as the long-running process keeps its memos warm. On a worker a
 * fresh isolate would first load the data files and hundreds of cached series, so the finished list is saved in R2
 * per Maldives hour, with a copy in the serving data centre (lib/edge-cache.ts), since R2 may be far away.
 *
 * A saved list is made again only where its inputs changed (lib/map-inputs.ts), not on a timer: each site's nowcast
 * is saved with a stamp of the site and the reports its forecast reads, so a new report makes again only the sites
 * that read it; a deploy makes them all again; a site that read a series fetched before the newest model run or
 * Maldives day (seriesEpoch) is made again, and so is one with a stale hour or a point that gave no series, every
 * RETRY_MS until it holds what is there. A list is saved under the hour it shows (nowcastHourWall), so past half past,
 * when the map shows the next hour, the last hour's list is never served as that hour's. A list that holds every site
 * asked for is served at once and brought up to date in the background; one that lacks a site is brought up to date
 * first. The scheduled warm-up (lib/warm.ts) saves the coming hour's list and the one after it, so the first map of an hour, or past half past, does not build it.
 */
export async function mapNowcasts(
  sites: readonly Site[],
  atolls: readonly Atoll[],
  maldivesWall: string,
): Promise<SiteNowcast[]> {
  const env = workerEnv();
  if (!env) return nowcastSites(sites, atolls, maldivesWall);
  const key = hourKey(nowcastHourWall(maldivesWall));
  const inputs = inputsFor(sites);
  const judge = planner(inputs, maldivesWall);
  // A check in the background first learns the newest run if this isolate does not know it, so a new isolate does not
  // make every site again only because it has not learnt the run yet (seriesEpoch is null until it has).
  const settled = async () => {
    await learnNewestRun();
    return planner(inputs, maldivesWall);
  };
  const rebuild = async (plan: Plan | null) =>
    (await saveNowcasts(env, key, inputs, atolls, maldivesWall, plan?.kept ?? new Map())).nowcasts;
  /** True once per CHECK_EVERY_MS per hour's list in this isolate: requests in between leave the check to it. */
  const claimCheck = () => {
    // A check "in the future" means the clock went back: it does not hold the next one up.
    const now = Date.now();
    const since = now - (lastChecked.get(key) ?? 0);
    if (since >= 0 && since < CHECK_EVERY_MS) return false;
    for (const [other, at] of lastChecked) if (now - at > HOUR_MS) lastChecked.delete(other);
    lastChecked.set(key, now);
    return true;
  };
  const edge = parseSaved(await edgeRead(key));
  const edgePlan = edge && judge(edge.saved);
  if (edge && edgePlan?.served) {
    if (!edgePlan.current && claimCheck()) {
      runInBackground(
        (async () => {
          const judgeNow = await settled();
          // Another data centre, an isolate or the warm-up may have saved a newer list already.
          const stored = await read(env, key);
          const storedPlan = stored && stored.saved.computedAt > edge.saved.computedAt ? judgeNow(stored.saved) : null;
          if (stored && storedPlan?.current) return edgeWrite(key, stored.text, EDGE_SECONDS);
          const plan = storedPlan ?? judgeNow(edge.saved);
          if (!plan.current) await rebuild(plan);
        })(),
      );
    }
    return edgePlan.served;
  }
  const stored = await read(env, key);
  const storedPlan = stored && judge(stored.saved);
  if (stored && storedPlan?.served) {
    // A current list goes to the edge, so the next request takes the path above. One that is not does not: it could
    // land on top of the newer copy a rebuild (this one or another request's) has just written there.
    if (storedPlan.current) edgeWrite(key, stored.text, EDGE_SECONDS);
    else if (claimCheck()) {
      runInBackground(
        (async () => {
          const plan = (await settled())(stored.saved);
          if (plan.current) edgeWrite(key, stored.text, EDGE_SECONDS);
          else await rebuild(plan);
        })(),
      );
    }
    return storedPlan.served;
  }
  // A site the list lacks is made before the map is served: the rest are kept as the settled check finds them in the
  // newer of the two copies.
  const lacking = stored && (!edge || stored.saved.computedAt >= edge.saved.computedAt) ? stored : edge;
  return rebuild(lacking ? (await settled())(lacking.saved) : null);
}

/**
 * The map's nowcasts of the sites this diver sees listed (listSites). Every site's are asked for, as the warm-up does, so
 * the saved list is one for all: made for one diver's sites alone it would drop another's own pins from it.
 */
export async function listedNowcasts(listed: readonly Site[], atolls: readonly Atoll[], maldivesWall: string): Promise<SiteNowcast[]> {
  const ids = new Set(listed.map((site) => site.id));
  return (await mapNowcasts(listMergedSites(), atolls, maldivesWall)).filter(({ siteId }) => ids.has(siteId));
}

/** The week of the sites this diver sees listed, as listedNowcasts. */
export async function listedWeek(listed: readonly Site[], atolls: readonly Atoll[], maldivesWall: string): Promise<WeekSite[]> {
  const ids = new Set(listed.map((site) => site.id));
  return (await mapWeek(listMergedSites(), atolls, maldivesWall)).filter(({ siteId }) => ids.has(siteId));
}

/**
 * Builds the map's nowcasts for the hour maldivesWall shows and, from the same loads, for the hour after it (the map
 * shows that one from half past), every site, and saves both lists in R2, the first also to this data centre's copy
 * (for the warm-up that is the cron's data centre, not the visitors'; they copy it from R2). The warm-up passes its
 * own options. `saved` is false only when R2 refused the list (on Node, which only computes, it is true).
 */
export async function buildMapNowcasts(
  sites: readonly Site[],
  atolls: readonly Atoll[],
  maldivesWall: string,
  options?: FetchOptions,
): Promise<{ nowcasts: SiteNowcast[]; saved: boolean }> {
  const env = workerEnv();
  if (!env) return { nowcasts: await nowcastSites(sites, atolls, maldivesWall, options), saved: true };
  return saveNowcasts(env, hourKey(nowcastHourWall(maldivesWall)), nowcastInputs(sites), atolls, maldivesWall, new Map(), options);
}

/**
 * Makes the nowcasts not kept, and saves the list. The map rebuilds with { wait: false }. The sites made are also saved
 * for the hour after it, from the same loads: a report or pin that changes this hour's list is in that one too when the
 * map turns to it, and any build of every site readies the next hour.
 */
async function saveNowcasts(
  env: WorkerEnv,
  key: string,
  inputs: readonly NowcastInput[],
  atolls: readonly Atoll[],
  maldivesWall: string,
  kept: ReadonlyMap<string, KeptNowcast>,
  options: FetchOptions = { wait: false },
): Promise<{ nowcasts: SiteNowcast[]; weeks: WeekSite[]; saved: boolean }> {
  const builtAt = Date.now();
  const hour = nowcastHourWall(maldivesWall);
  const nextHour = hourAfter(hour);
  // Every site's series in one read, unless this is the warm-up, which refreshes them (lib/series-bundle.ts).
  if (options.refreshOlderThanMs == null) await loadSeriesBundle();
  const keptNowcasts = new Map([...kept].map(([id, { nowcast }]) => [id, nowcast]));
  const made = await nowcastsFor(inputs, atolls, hour, options, keptNowcasts, nextHour);
  const nowcasts = made.map(({ nowcast }) => nowcast);
  const entries = inputs.map(
    ({ site, stamp }, at) => kept.get(site.id)?.entry ?? entryFor(stamp, hour, builtAt, made[at].reads),
  );
  const list: SavedNowcasts = { computedAt: Date.now(), dataKey: dataKey(), entries, nowcasts };
  const text = JSON.stringify(list);
  const weeks = made.flatMap(({ week }) => (week ? [week] : []));
  const [saved] = await Promise.all([save(env, key, text), saveNextHour(env, nextHour, inputs, list, made), saveWeeks(env, inputs, weeks)]);
  edgeWrite(key, text, EDGE_SECONDS);
  return { nowcasts, weeks, saved };
}

/**
 * Saves the sites just made for the hour after `list`'s, over that hour's saved list where some sites were kept: a kept
 * site has no load to take that hour from. With no such list from this deploy there is nothing to add them to, and the
 * hour's list is made when it is next asked for.
 */
async function saveNextHour(
  env: WorkerEnv,
  nextHour: string,
  inputs: readonly NowcastInput[],
  list: SavedNowcasts,
  made: readonly MadeNowcast[],
): Promise<void> {
  const key = hourKey(nextHour);
  const byId = new Map<string, { nowcast: SiteNowcast; entry: SavedEntry }>();
  made.forEach(({ next }, at) => {
    const entry = list.entries?.[at];
    if (next && entry) byId.set(next.siteId, { nowcast: next, entry: { ...entry, hour: nextHour } });
  });
  if (byId.size === 0) return;
  if (byId.size < inputs.length) {
    const stored = (await read(env, key))?.saved;
    if (stored?.dataKey !== list.dataKey || !stored?.entries) return;
    stored.nowcasts.forEach((nowcast, at) => {
      const entry = stored.entries![at];
      const mine = byId.get(nowcast.siteId);
      if (entry.hour === nextHour && (!mine || entry.builtAt > mine.entry.builtAt)) byId.set(nowcast.siteId, { nowcast, entry });
    });
  }
  const rows = inputs.flatMap(({ site }) => byId.get(site.id) ?? []);
  const text = JSON.stringify({ ...list, entries: rows.map(({ entry }) => entry), nowcasts: rows.map(({ nowcast }) => nowcast) } satisfies SavedNowcasts);
  // Only in R2: a data centre's copy made now could hide a newer list another one saves before the hour turns.
  await save(env, key, text);
}

/**
 * Every site's week, for the map's time picker (components/MapTimePicker.tsx). It is a by-product of the map's list:
 * a site's load makes all its hours, so each build saves the weeks of the sites it made and the rest stay. The hourly
 * warm-up makes every site, and so does the first map after a deploy. Here it is only read, and built when there is none.
 */
export async function mapWeek(sites: readonly Site[], atolls: readonly Atoll[], maldivesWall: string): Promise<WeekSite[]> {
  const env = workerEnv();
  if (!env) {
    const made = await nowcastsFor(nowcastInputs(sites, false), atolls, maldivesWall);
    return made.flatMap(({ week }) => (week ? [week] : []));
  }
  const near = parseWeek(await edgeRead(WEEK_KEY));
  const week = near ?? (await readWeek(env));
  if (!week) return (await saveNowcasts(env, hourKey(nowcastHourWall(maldivesWall)), inputsFor(sites), atolls, maldivesWall, new Map())).weeks;
  if (!near) edgeWrite(WEEK_KEY, JSON.stringify(week), WEEK_EDGE_SECONDS);
  // A pin taken down since the week was saved is not sent.
  const shown = new Set(sites.map((site) => site.id));
  return week.sites.filter(({ siteId }) => shown.has(siteId));
}

/** Saves the weeks just made, over the saved ones of the sites that were not. */
async function saveWeeks(env: WorkerEnv, inputs: readonly NowcastInput[], made: readonly WeekSite[]): Promise<void> {
  if (made.length === 0) return;
  const deploy = dataKey();
  const byId = new Map(made.map((week) => [week.siteId, week]));
  if (made.length < inputs.length) {
    const saved = await readWeek(env);
    // Nothing to add these to, or another deploy's: a build of every site writes the whole week.
    if (saved?.dataKey !== deploy) return;
    for (const week of saved.sites) if (!byId.has(week.siteId)) byId.set(week.siteId, week);
  }
  const sites = inputs.flatMap(({ site }) => byId.get(site.id) ?? []);
  const text = JSON.stringify({ dataKey: deploy, sites } satisfies SavedWeek);
  if (await save(env, WEEK_KEY, text)) edgeWrite(WEEK_KEY, text, WEEK_EDGE_SECONDS);
}

async function readWeek(env: WorkerEnv): Promise<SavedWeek | null> {
  return parseWeek(await cacheGet(env, WEEK_KEY).catch(() => null));
}

function parseWeek(text: string | null): SavedWeek | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as Partial<SavedWeek>;
    return typeof parsed.dataKey === "string" && Array.isArray(parsed.sites) ? (parsed as SavedWeek) : null;
  } catch {
    return null;
  }
}

/** A site's entry for a nowcast just made. With no reads (it was meant to be kept) it is tried again soon. */
function entryFor(stamp: string, hour: string, builtAt: number, reads: SeriesReads | null): SavedEntry {
  if (!reads) return { stamp, hour, builtAt, seriesAsOf: builtAt, incomplete: true };
  const asOf = seriesAsOf(reads, builtAt);
  return { stamp, hour, builtAt, seriesAsOf: asOf, ...(reads.incomplete ? { incomplete: true } : {}) };
}

/** Holds saved lists against the inputs asked for, as of now. */
function planner(inputs: readonly NowcastInput[], maldivesWall: string): (saved: SavedNowcasts) => Plan {
  const now = Date.now();
  const data = dataKey();
  const epoch = seriesEpoch(now);
  const hour = nowcastHourWall(maldivesWall);
  // The warm-up builds an hour's list at :50 of the hour before: its timer counts from the hour's start. A list built
  // earlier has a newer one in R2 since that warm-up, so its timer counts from when it was built.
  const start = hourStartMs(maldivesWall);
  const recent = ({ builtAt }: SavedEntry) => now - (builtAt < start && start - builtAt <= WARM_AHEAD_MS ? start : builtAt) <= RETRY_MS;
  // Current while its inputs and the hour it shows are the same: until the next run or day when it read every point and the newest series;
  // otherwise for RETRY_MS, so what was missing or old joins once it is there.
  const isCurrent = (nowcast: SiteNowcast, entry: SavedEntry, input: NowcastInput) => {
    if (entry.stamp !== input.stamp || entry.hour !== hour) return false;
    // A site with no hour is as whole as it gets when it read every point: only new inputs or series would change it.
    const whole = !nowcast.stale && !entry.incomplete;
    return (whole && epoch != null && entry.seriesAsOf >= epoch) || recent(entry);
  };
  return (saved) => {
    const index = new Map(saved.nowcasts.map((nowcast, at) => [nowcast.siteId, at]));
    const entries = saved.dataKey === data ? saved.entries : undefined;
    const kept = new Map<string, KeptNowcast>();
    const served: SiteNowcast[] = [];
    for (const input of inputs) {
      const at = index.get(input.site.id);
      if (at == null) continue;
      const nowcast = saved.nowcasts[at];
      const entry = entries?.[at];
      // A nowcast for another hour is never shown as this one's, whatever deploy saved it.
      const savedHour = saved.entries?.[at]?.hour;
      if (savedHour != null && savedHour !== hour) continue;
      served.push(nowcast);
      if (entry && isCurrent(nowcast, entry, input)) kept.set(input.site.id, { nowcast, entry });
    }
    const complete = served.length === inputs.length;
    return { served: complete ? served : null, kept, current: kept.size === inputs.length };
  };
}

/** The hour after an hour on the dot, both Maldives walls. */
function hourAfter(hourWall: string): string {
  return new Date(parseWall(hourWall) + HOUR_MS).toISOString().slice(0, 16);
}

/** The key of the list that shows an hour, with the model version that built it (as the flow field's, lib/flow-field-cache.ts). */
function hourKey(shownHour: string): string {
  return `${KEY_PREFIX}${shownHour.slice(0, 13)}-m${MODEL_TAG}.json`;
}

const MODEL_TAG = FORECAST_MODEL_VERSION.split("/").pop();
const WEEK_KEY = `${WEEK_PREFIX}m${MODEL_TAG}.json`;

/** Unix ms at the start of the Maldives hour of a wall time. parseWall reads the wall as if it were UTC; it is UTC+5. */
function hourStartMs(maldivesWall: string): number {
  return parseWall(`${maldivesWall.slice(0, 13)}:00`) - MALDIVES_OFFSET_MS;
}

async function read(env: WorkerEnv, key: string): Promise<{ saved: SavedNowcasts; text: string } | null> {
  try {
    return parseSaved(await cacheGet(env, key));
  } catch {
    return null;
  }
}

function parseSaved(text: string | null): { saved: SavedNowcasts; text: string } | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as Partial<SavedNowcasts>;
    if (typeof parsed.computedAt !== "number" || !Array.isArray(parsed.nowcasts)) return null;
    const { entries, nowcasts } = parsed;
    const kept = Array.isArray(entries) && entries.length === nowcasts.length ? entries : undefined;
    return { saved: { ...(parsed as SavedNowcasts), entries: kept }, text };
  } catch {
    return null;
  }
}

async function save(env: WorkerEnv, key: string, text: string): Promise<boolean> {
  try {
    await cachePut(env, key, text);
    return true;
  } catch (error) {
    console.warn("Failed to save map nowcasts", error);
    return false;
  }
}

/** Deletes the saved hours long past (the hourly warm-up). */
export const dropOldNowcasts = (now?: number): Promise<number> => dropOldHours(KEY_PREFIX, now);
