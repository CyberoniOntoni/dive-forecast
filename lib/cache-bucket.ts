import type { WorkerEnv } from "./cloudflare";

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
