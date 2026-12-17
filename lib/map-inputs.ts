import { runInBackground } from "./cloudflare";
import { CORE_DATA_FILES, readDataFileIfPresent, type DataFile } from "./data-files";
import { checkModelRun, latestRunReadyAt } from "./model-runs";

/**
 * What the map's saved builds (the nowcast list, lib/nowcast-cache.ts, and the flow field, lib/flow-field-cache.ts)
 * were made from, so a saved build is made again only once one of its inputs has changed, not on a timer:
 * - the deployed data files (dataKey), which only a deploy changes;
 * - the ocean model's series (seriesEpoch), which change once per SMOC run and once per Maldives day;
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
 * A stamp of the deployed data files every page reads (the catalog, outlines, openings and the rest): only a deploy
 * changes it. A deploy that changes the engine's code alone changes FORECAST_MODEL_VERSION, which is in each build's
 * key, whenever the same inputs would give other output.
 */
export function dataKey(): string {
  return stampOf(
    ...CORE_DATA_FILES.map((name) => {
      const text = readDataFileIfPresent(name) ?? "";
      let known = fileStamps.get(name);
      if (known?.text !== text) fileStamps.set(name, (known = { text, stamp: stampOf(text) }));
      return known.stamp;
    }),
  );
}

/**
 * When the series the map reads last changed, as far as a saved build needs to know: the start of the latest warm-up
 * that refreshed them after a new SMOC run was ready or a Maldives day began (its first run at :50 after either), once
 * WARM_SETTLE_MS has passed since that start. Until then the warm-up may still be fetching, so the epoch before stands.
 * A build holding the series as of this time or later (seriesAsOf, below) holds the newest there are. Null while this
 * isolate has not learnt the newest run: the caller then falls back to a timer, and the run is asked for behind the
 * response.
 */
export function seriesEpoch(now = Date.now()): number | null {
  const readyAt = latestRunReadyAt("meteofrance_currents");
  if (readyAt == null) {
    runInBackground(checkModelRun("meteofrance_currents"));
    return null;
  }
  const dayStart = Math.floor((now + MALDIVES_OFFSET_MS) / DAY_MS) * DAY_MS - MALDIVES_OFFSET_MS;
  let epoch = Number.NEGATIVE_INFINITY;
  for (const trigger of [readyAt, dayStart, dayStart - DAY_MS]) {
    const warm = warmAfter(trigger);
    if (warm + WARM_SETTLE_MS <= now && warm > epoch) epoch = warm;
  }
  return epoch;
}

/**
 * The time a build started at `builtAt` holds the series as of. The warm-up (`refreshed`: it waits for every due series
 * before building) holds them as of its start. A map request's build reads the series as they are cached, so it is
 * credited with a warm-up that started at least WARM_SETTLE_MS before it, and so has finished.
 */
export function seriesAsOf(builtAt: number, refreshed: boolean): number {
  return refreshed ? builtAt : builtAt - WARM_SETTLE_MS;
}

/** The start of the first warm-up at or after `time`: the next :50, or `time` itself if on it. */
function warmAfter(time: number): number {
  const last = Math.floor((time - WARM_MINUTE_MS) / HOUR_MS) * HOUR_MS + WARM_MINUTE_MS;
  return last < time ? last + HOUR_MS : last;
}
