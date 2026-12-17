import { runInBackground } from "./cloudflare";
import { CORE_DATA_FILES, readDataFileIfPresent, type DataFile } from "./data-files";
import type { SeriesReads } from "./marine";
import { checkModelRun, checkModelRunWithin, latestRunReadyAt } from "./model-runs";

/**
 * What the map's saved builds (the nowcast list, lib/nowcast-cache.ts, and the flow field, lib/flow-field-cache.ts)
 * were made from, so a saved build is made again only once one of its inputs has changed, not on a timer:
 * - the deploy (dataKey): its data files, and the build itself, so new code shows too;
 * - the ocean model's series (seriesEpoch): a build holds the newest once every series it read was fetched after the
 *   newest SMOC run was ready and the Maldives day began (seriesAsOf);
 * - per site, the site and the reports its forecast reads (stampOf, in lib/nowcast.ts).
 * The model version is already in each build's key.
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Maldives time is UTC+5 all year. */
const MALDIVES_OFFSET_MS = 5 * HOUR_MS;
/** The scheduled warm-up runs at :50 (wrangler.jsonc, lib/warm.ts). */
const WARM_MINUTE_MS = 50 * MINUTE_MS;
/** How long after its start the warm-up is taken to have refreshed every series that was due. */
export const WARM_SETTLE_MS = 10 * MINUTE_MS;

/**
 * A short hash of the parts (two 32-bit FNV-1a passes with different seeds, so 64 bits): equal parts, equal stamp.
 * For telling inputs apart, not for security.
 */
export function stampOf(...parts: readonly string[]): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (const part of parts) {
    for (let at = 0; at < part.length; at += 1) {
      const code = part.charCodeAt(at);
      a = Math.imul(a ^ code, 0x01000193);
      b = Math.imul(b ^ code, 0x5bd1e995);
    }
    // A separator, so ("ab", "c") and ("a", "bc") differ.
    a = Math.imul(a ^ 0x1f, 0x01000193);
    b = Math.imul(b ^ 0x1f, 0x5bd1e995);
  }
  return `${(a >>> 0).toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}`;
}

/** Each data file's stamp, by its text: the same text (a worker loads each file once per isolate) is hashed once. */
const fileStamps = new Map<DataFile, { text: string; stamp: string }>();

/**
 * Set at build time (next.config.ts): a new one each build or dev server start, unless the environment sets one. Empty
 * where nothing set it (tests).
 */
const DEPLOY_STAMP = process.env.DEPLOY_STAMP ?? "";

/**
 * A stamp of this deploy: the build, and the data files every page reads (the catalog, outlines, openings and the
 * rest). A deploy makes every saved build again, so changed code and data both show at once.
 */
export function dataKey(): string {
  return stampOf(
    DEPLOY_STAMP,
    ...CORE_DATA_FILES.map((name) => {
      const text = readDataFileIfPresent(name) ?? "";
      let known = fileStamps.get(name);
      if (known?.text !== text) fileStamps.set(name, (known = { text, stamp: stampOf(text) }));
      return known.stamp;
    }),
  );
}

/**
 * The time after which every series a current build read must have been fetched: the newest SMOC run's ready time or
 * the start of the Maldives day, whichever is later, once the warm-up that follows it (its first run at :50) has had
 * WARM_SETTLE_MS to fetch them. Until then the time before stands, so builds are not made again from series that are
 * still being fetched. Null while this isolate has not learnt the newest run: the caller then falls back to a timer.
 * The run is asked for behind every call (at most once per ten minutes, lib/model-runs.ts), so a quiet isolate learns
 * a new one as a busy one does.
 */
export function seriesEpoch(now = Date.now()): number | null {
  runInBackground(checkModelRun("meteofrance_currents"));
  const readyAt = latestRunReadyAt("meteofrance_currents", now);
  if (readyAt == null) return null;
  const dayStart = Math.floor((now + MALDIVES_OFFSET_MS) / DAY_MS) * DAY_MS - MALDIVES_OFFSET_MS;
  let epoch = Number.NEGATIVE_INFINITY;
  for (const trigger of [readyAt, dayStart, dayStart - DAY_MS]) {
    if (warmAfter(trigger) + WARM_SETTLE_MS <= now && trigger > epoch) epoch = trigger;
  }
  return epoch;
}

/** How long a check of a saved build waits to learn the newest run, when its isolate does not know it. */
const RUN_WAIT_MS = 2000;

/**
 * Learns the newest run if this isolate does not know it, waiting at most RUN_WAIT_MS. A check of a saved build calls
 * it before judging the build again, so a new isolate does not make current builds again only because it has not
 * learnt the run yet.
 */
export async function learnNewestRun(): Promise<void> {
  if (latestRunReadyAt("meteofrance_currents") == null) await checkModelRunWithin("meteofrance_currents", RUN_WAIT_MS);
}

/**
 * When a build's series were fetched, as its saved entry keeps it: the oldest it read, or its build time if it read
 * none. A build holds the newest series when this is at or after seriesEpoch.
 */
export function seriesAsOf(reads: SeriesReads, builtAt: number): number {
  return Number.isFinite(reads.oldest) ? reads.oldest : builtAt;
}

/** The start of the first warm-up at or after `time`: the next :50, or `time` itself if on it. */
function warmAfter(time: number): number {
  const last = Math.floor((time - WARM_MINUTE_MS) / HOUR_MS) * HOUR_MS + WARM_MINUTE_MS;
  return last < time ? last + HOUR_MS : last;
}
