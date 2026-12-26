import { workerEnv, type WorkerEnv } from "./cloudflare";
import { toMaldivesWall } from "./forecast";

/**
 * The R2 bucket for regenerable caches (Open-Meteo series under marine-cache/, the map's nowcast/ lists). CACHE was
 * created with the Asia-Pacific location hint, close to the Maldives; DATA keeps site photos and the old store.json
 * backup. A worker without a CACHE binding (previews) keeps its caches in DATA.
 */
function cacheBucket(env: WorkerEnv) {
  return env.CACHE ?? env.DATA;
}

/** A cache object's text, or null when there is none. */
export async function cacheGet(env: WorkerEnv, key: string): Promise<string | null> {
  const object = await cacheBucket(env).get(key);
  return object ? object.text() : null;
}

export async function cachePut(env: WorkerEnv, key: string, text: string): Promise<void> {
  await cacheBucket(env).put(key, text);
}

/** The map reaches back a day at most (flowHourInWindow); an hour's saved list past this is never read again. */
const HOURS_KEPT_MS = 48 * 60 * 60 * 1000;

/**
 * Deletes the oldest saved hours under `prefix` ("<prefix>YYYY-MM-DDTHH…json", in time order) once they are long past.
 * Up to 1,000 a call, so what gathered before this ran goes over the next runs. Returns how many went; a failure
 * only leaves them for the next run.
 */
export async function dropOldHours(prefix: string, now = Date.now()): Promise<number> {
  const env = workerEnv();
  if (!env) return 0;
  const oldest = toMaldivesWall(new Date(now - HOURS_KEPT_MS).toISOString()).slice(0, 13);
  try {
    const { objects } = await cacheBucket(env).list({ prefix });
    const old = objects.map(({ key }) => key).filter((key) => {
      const hour = /^(\d{4}-\d{2}-\d{2}T\d{2})(?:-m[\w.-]+)?\.json$/.exec(key.slice(prefix.length))?.[1];
      return hour != null && hour < oldest;
    });
    if (old.length > 0) await cacheBucket(env).delete(old);
    return old.length;
  } catch (error) {
    console.warn("Failed to delete old hours", prefix, error);
    return 0;
  }
}
