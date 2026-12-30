import { cacheGet, cachePut, dropOldHours } from "./cache-bucket";
import { inFlightPerRequest, runInBackground, workerEnv, type WorkerEnv } from "./cloudflare";
import { edgeRead, edgeWrite } from "./edge-cache";
import { flowField } from "./flow-field";
import { FlowLimited, type FlowFieldView } from "./flow-wire";
import { underLimit } from "./visitor-limit";
import { FORECAST_MODEL_VERSION, parseWall } from "./forecast";
import { dataKey, learnNewestRun, seriesAsOf, seriesEpoch } from "./map-inputs";
import { newSeriesReads, type FetchOptions } from "./marine";
import { loadSeriesBundle } from "./series-bundle";

/**
 * On Node a field is kept in memory this long. On a worker, the timer for a saved field that read a series older than
 * the newest run or day, or a point that gave no series, and while this isolate has not learnt the newest model run
 * (seriesEpoch is null).
 */
const FRESH_MS = 5 * 60 * 1000;
const KEY_PREFIX = "flowfield/";
/** A field with outlines left out is served as it is only this long. */
const PARTIAL_MS = 15 * 1000;
const EDGE_SECONDS = 65 * 60;
const HOUR_MS = 60 * 60 * 1000;
const MALDIVES_OFFSET_MS = 5 * HOUR_MS;

/**
 * An hour's field, with the deploy it was made by, when the oldest series it read was fetched, and whether a point it
 * reads gave no series (lib/map-inputs.ts). A field saved before these were kept has none, and is made again once.
 */
type SavedField = { computedAt: number; dataKey?: string; seriesAsOf?: number; incomplete?: boolean; field: FlowFieldView };

/** A data centre's copy that is not current is checked against R2, or rebuilt, at most this often per isolate. */
const CHECK_EVERY_MS = 60 * 1000;
/** When this isolate last checked each hour's field: plain times, shared across requests, pruned to recent hours. */
const lastChecked = new Map<string, number>();
/** Builds in flight in this request, by hour (per request on a worker: lib/cloudflare.ts perRequest). */
const building = inFlightPerRequest<FlowFieldView>();
/** On Node, each hour's field for FRESH_MS: the process is long lived, so a few recent hours are kept in memory. */
const nodeFields = new Map<string, { at: number; field: FlowFieldView }>();
const NODE_HOURS_KEPT = 4;

/** Whether a wall hour is one the map can show: from a day before now to the end of the forecast week. */
export function flowHourInWindow(hour: string, nowMs: number = Date.now()): boolean {
  const start = parseWall(`${hour.slice(0, 13)}:00`) - MALDIVES_OFFSET_MS;
  return Number.isFinite(start) && start >= nowMs - 26 * HOUR_MS && start <= nowMs + 8 * 24 * HOUR_MS;
}

/**
 * The map's flow field for a wall hour. On Node it is built and kept in memory for FRESH_MS. On a worker a fresh
 * isolate would first read every ring point's and channel's series, so the finished field is kept in R2 per hour,
 * with a copy in the serving data centre, as the map's nowcasts are (lib/nowcast-cache.ts): a saved field is served
 * at once. It reads no reports, only the data files and the ocean model's series, so it is current until a deploy,
 * or until a new model run or Maldives day once it was made from the newest series (lib/map-inputs.ts); a field made
 * from older series, or with a point that gave no series, for FRESH_MS, and one with outlines left out only for
 * PARTIAL_MS, so they join soon. A data centre's copy that is not current is checked against R2 in the background,
 * once this isolate has learnt the newest run, and rebuilt only when it is still not current and R2 has nothing newer
 * and current. A current field read from R2 is copied to the data centre. The warm-up builds the coming hour's.
 */
export async function mapFlowField(hour: string, visitor?: () => Promise<string | null>): Promise<FlowFieldView> {
  const env = workerEnv();
  if (!env) {
    const kept = nodeFields.get(hour);
    if (kept && Date.now() - kept.at <= keepFor(kept.field)) return kept.field;
    // One build per hour at a time: on Node the in-flight map is the process's.
    return rebuild(hour).then((field) => {
      nodeFields.delete(hour);
      nodeFields.set(hour, { at: Date.now(), field });
      while (nodeFields.size > NODE_HOURS_KEPT) nodeFields.delete(nodeFields.keys().next().value as string);
      return field;
    });
  }
  const key = hourKey(hour);
  const claimCheck = () => {
    const now = Date.now();
    // A check "in the future" means the clock went back: it does not hold the next one up.
    const since = now - (lastChecked.get(hour) ?? 0);
    if (since >= 0 && since < CHECK_EVERY_MS) return false;
    for (const [other, at] of lastChecked) if (now - at > HOUR_MS) lastChecked.delete(other);
    lastChecked.set(hour, now);
    return true;
  };
  const edgeText = await edgeRead(key);
  const edge = parseSaved(edgeText);
  if (edge) {
    if (!isFresh(edge, hour) && claimCheck()) {
      // Read before the answer goes out: the request's headers may be gone by the time the background asks.
      const from = visitor?.().catch(() => null);
      runInBackground(
        (async () => {
          // A new isolate first learns the newest run: the copy may be current after all.
          await learnNewestRun();
          if (isFresh(edge, hour)) return;
          // Another data centre, an isolate or the warm-up may have saved a newer field already.
          const text = await cacheGet(env, key).catch(() => null);
          const stored = parseSaved(text);
          if (text && stored && stored.computedAt > edge.computedAt && isFresh(stored, hour)) {
            return edgeWrite(key, text, EDGE_SECONDS);
          }
          if (await mayBuild(env, from, "remake")) await rebuild(hour);
        })(),
      );
    }
    return edge.field;
  }
  const text = await cacheGet(env, key).catch(() => null);
  const stored = parseSaved(text);
  if (text && stored) {
    // A current field goes to the edge, so the next request here takes the path above. An old one does not: it could
    // land on top of the newer copy a rebuild has just written there.
    if (isFresh(stored, hour)) edgeWrite(key, text, EDGE_SECONDS);
    else if (claimCheck()) {
      const from = visitor?.().catch(() => null);
      runInBackground(
        (async () => {
          await learnNewestRun();
          if (isFresh(stored, hour)) return edgeWrite(key, text, EDGE_SECONDS);
          if (await mayBuild(env, from, "remake")) await rebuild(hour);
        })(),
      );
    }
    return stored.field;
  }
  if (!(await mayBuild(env, visitor?.(), "new"))) throw new FlowLimited(`Too many new flow hours, ${hour} among them`);
  return rebuild(hour);
}

/**
 * Whether this visitor may have one more hour made (wrangler.jsonc FLOW_BUILDS): one saved nowhere yet, or, on a count of
 * its own, an old saved one made again behind the answer. A saved hour that is current never gets here, nor does the
 * warm-up. A limiter that is missing or fails lets the build through.
 */
async function mayBuild(env: WorkerEnv, visitor: Promise<string | null> | undefined, kind: "new" | "remake"): Promise<boolean> {
  return underLimit(env.FLOW_BUILDS, await visitor, kind);
}

function rebuild(hour: string, options?: FetchOptions): Promise<FlowFieldView> {
  const inFlight = building();
  const running = inFlight.get(hour);
  if (running) return running;
  const build = buildFlowField(hour, options)
    .then(({ field }) => field)
    .finally(() => inFlight.delete(hour));
  inFlight.set(hour, build);
  return build;
}

/** Builds an hour's field and saves it in R2 and this data centre's copy. `saved` is false only when R2 refused it. */
export async function buildFlowField(hour: string, options?: FetchOptions): Promise<{ field: FlowFieldView; saved: boolean }> {
  const builtAt = Date.now();
  const reads = newSeriesReads();
  // A fresh isolate would otherwise read some 900 series one by one. The warm-up refreshes them itself, and saves the file.
  if (options?.refreshOlderThanMs == null) await loadSeriesBundle();
  // The map never waits (flowField's default); the warm-up passes its own options.
  const field = await flowField(hour, options ? { ...options, reads } : { wait: false, reads });
  const env = workerEnv();
  if (!env) return { field, saved: true };
  const key = hourKey(hour);
  const text = JSON.stringify({
    computedAt: Date.now(),
    dataKey: dataKey(),
    seriesAsOf: seriesAsOf(reads, builtAt),
    ...(reads.incomplete ? { incomplete: true } : {}),
    field,
  } satisfies SavedField);
  let saved = true;
  try {
    await cachePut(env, key, text);
  } catch (error) {
    console.warn("Failed to save the flow field", error);
    saved = false;
  }
  edgeWrite(key, text, EDGE_SECONDS);
  return { field, saved };
}

/**
 * An hour's key, with the model version that built it, so a deploy that changes the model never serves the old
 * model's field for the rest of the hour.
 */
function hourKey(hour: string): string {
  return `${KEY_PREFIX}${hour.slice(0, 13)}-m${MODEL_TAG}.json`;
}

const MODEL_TAG = FORECAST_MODEL_VERSION.split("/").pop();

/** On Node, how long a field is kept: FRESH_MS, or PARTIAL_MS when outlines were left out, so they join soon. */
const keepFor = (field: FlowFieldView) => ((field.missing ?? 0) > 0 ? PARTIAL_MS : FRESH_MS);

/**
 * A field made by another deploy is not current. One with outlines left out is current only for PARTIAL_MS from when it
 * was made, even for a coming hour. One that read every point until the next run or day when every series it read was
 * fetched after the newest (seriesEpoch); otherwise (a point that gave no series, an older series, or this isolate has
 * not learnt the newest model run) for FRESH_MS from when it was made, or from its hour's start when it read every point
 * and was made in the hour before (the warm-up builds the coming hour's before it starts). A point with no series makes the whole field again, so it waits
 * FRESH_MS, not PARTIAL_MS.
 */
function isFresh(saved: SavedField, hour: string): boolean {
  const now = Date.now();
  if (saved.dataKey !== dataKey()) return false;
  if ((saved.field.missing ?? 0) > 0) return now - saved.computedAt <= PARTIAL_MS;
  const epoch = seriesEpoch(now);
  if (!saved.incomplete && epoch != null && saved.seriesAsOf != null && saved.seriesAsOf >= epoch) return true;
  // Only a field for the coming hour that read every point, built within the hour before it as the warm-up's is,
  // counts from the hour's start. One built further ahead (a diver looking at tomorrow) counts from when it was made,
  // so a new run reaches it too, and so does one with a point still to join.
  const hourStart = parseWall(`${hour.slice(0, 13)}:00`) - MALDIVES_OFFSET_MS;
  const ahead = !saved.incomplete && hourStart - saved.computedAt <= HOUR_MS;
  const from = ahead ? Math.max(saved.computedAt, hourStart) : saved.computedAt;
  return now - from <= FRESH_MS;
}

function parseSaved(text: string | null): SavedField | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as Partial<SavedField>;
    if (typeof parsed.computedAt !== "number" || !parsed.field || !Array.isArray(parsed.field.atolls)) return null;
    return parsed as SavedField;
  } catch {
    return null;
  }
}

/** Deletes the saved hours long past (the hourly warm-up). */
export const dropOldFlowFields = (now?: number): Promise<number> => dropOldHours(KEY_PREFIX, now);
