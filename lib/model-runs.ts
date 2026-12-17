import { inFlightPerRequest, runInBackground } from "./cloudflare";
import { fetchOpenMeteoJson } from "./marine";

/**
 * Open-Meteo's marine models behind the per-point series: SMOC for sea level and current (lib/marine.ts), MFWAM for
 * waves (lib/waves.ts). Each publishes one run at a time (SMOC once a day, MFWAM twice), so a series fetched after
 * the newest run was ready holds exactly what a new fetch would return.
 */
export type MarineModel = "meteofrance_currents" | "meteofrance_wave";

/**
 * Open-Meteo's own advice: data is reliable 10 minutes after a run's availability time, once every server has it
 * (open-meteo.com/en/docs/model-updates).
 */
const READY_AFTER_AVAILABLE_MS = 10 * 60 * 1000;
/** How often an isolate asks again which run is newest. The metadata calls are free: they count toward no limit. */
const CHECK_EVERY_MS = 10 * 60 * 1000;

/** What this isolate last learnt per model: plain values, shared across requests (promises stay per request). */
const known = new Map<MarineModel, { checkedAt: number; readyAt: number | null }>();
/** Per request on a worker (perRequest): one metadata fetch in flight per model. */
const checksInFlight = inFlightPerRequest<number | null>();

/**
 * When the newest run of the model was ready to fetch (ms), as this isolate last learnt it; null when it has not
 * learnt it or the metadata could not be read. Never fetches.
 */
export function latestRunReadyAt(model: MarineModel): number | null {
  return known.get(model)?.readyAt ?? null;
}

/**
 * Asks Open-Meteo which run of the model is newest, at most once per CHECK_EVERY_MS per isolate (sooner answers come
 * from memory), and returns when it was ready, or null when the metadata could not be read: callers then fall back to
 * refreshing by age. A failed read is remembered too, so a metadata outage costs one call per ten minutes.
 */
export function checkModelRun(model: MarineModel, now = Date.now()): Promise<number | null> {
  const last = known.get(model);
  if (last && now - last.checkedAt < CHECK_EVERY_MS) return Promise.resolve(last.readyAt);
  const inFlight = checksInFlight();
  const running = inFlight.get(model);
  if (running) return running;
  const check = fetchOpenMeteoJson(modelMetaUrl(model), "Model metadata")
    .then((body) => {
      // A failed read keeps the last run learnt: a run once ready stays ready, so it is still a true lower bound. For the
      // same reason the known run never goes back: for about ten minutes after a run Open-Meteo's servers disagree, and
      // one that lags would otherwise make series fetched before the newer run look current again.
      const readyAt = latest(runReadyAt(body), latestRunReadyAt(model));
      known.set(model, { checkedAt: Date.now(), readyAt });
      return readyAt;
    })
    .finally(() => inFlight.delete(model));
  inFlight.set(model, check);
  return check;
}

/**
 * checkModelRun, waiting at most waitMs for it: a request that needs the run (a cold isolate's first page) must not sit
 * through a slow metadata host's whole timeout. Past waitMs it gets what was known before, null when nothing was (the
 * caller then refreshes by age, as before runs were known), and the check carries on behind the response.
 */
export function checkModelRunWithin(model: MarineModel, waitMs: number, now = Date.now()): Promise<number | null> {
  const last = known.get(model);
  if (last && now - last.checkedAt < CHECK_EVERY_MS) return Promise.resolve(last.readyAt);
  const check = checkModelRun(model, now);
  runInBackground(check);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<number | null>((resolve) => {
    timer = setTimeout(() => resolve(latestRunReadyAt(model)), waitMs);
  });
  return Promise.race([check, timeout]).finally(() => clearTimeout(timer));
}

/** The later of two run times, or whichever is known. */
function latest(a: number | null, b: number | null): number | null {
  return a == null ? b : b == null ? a : Math.max(a, b);
}

/** The model's metadata on the marine host (the same host the series come from). */
export function modelMetaUrl(model: MarineModel): string {
  return `https://marine-api.open-meteo.com/data/${model}/static/meta.json`;
}

/**
 * When a meta.json's newest run was ready, in ms: its last_run_availability_time (unix seconds) plus the 10 minutes
 * Open-Meteo asks for. Null for anything else, so a changed or broken file falls back to refreshing by age.
 */
export function runReadyAt(body: unknown): number | null {
  if (!body || typeof body !== "object") return null;
  const seconds = (body as { last_run_availability_time?: unknown }).last_run_availability_time;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return null;
  return seconds * 1000 + READY_AFTER_AVAILABLE_MS;
}

/** Forgets what was learnt. For tests. */
export function clearModelRuns(): void {
  known.clear();
}
