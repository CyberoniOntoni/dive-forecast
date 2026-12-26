import { getCloudflareContext } from "@opennextjs/cloudflare";

/**
 * The bindings in wrangler.jsonc. ASSETS serves the built static files, which include the read-only data files
 * (scripts/cf-assets.ts copies them to /_data/). DATA is the R2 bucket holding site photos (and the old store.json,
 * copied into D1 once); CACHE, when bound, holds the Open-Meteo cache and map nowcasts (lib/cache-bucket.ts), and
 * without it they are in DATA too. DB is the D1 database holding reports, ratings, added pins and accounts. EMAIL is
 * Cloudflare Email Sending, for the sign-in email (lib/email.ts).
 */
export type WorkerEnv = {
  ASSETS: { fetch: (input: string) => Promise<Response> };
  DATA: R2Bucket;
  /** The Asia-Pacific bucket for the Open-Meteo series and map nowcasts (lib/cache-bucket.ts). Absent: they live in DATA. */
  CACHE?: R2Bucket;
  DB: D1Database;
  EMAIL?: SendEmail;
  /** How many flow hours a visitor may have made from scratch in a minute (lib/flow-field-cache.ts). Absent: no limit. */
  FLOW_BUILDS?: RateLimiter;
  /** How many boat routes a visitor may ask for in a minute (lib/visitor-limit.ts). Absent: no limit. */
  BOAT_ROUTES?: RateLimiter;
  /** How many views and taps of the sheltered-water layer a visitor may ask for in a minute, each. Absent: no limit. */
  SHELTER_VIEWS?: RateLimiter;
};

/** The subset of Cloudflare's rate limiting binding this app uses: counts one for the key, unless it is at the limit. */
export type RateLimiter = { limit: (options: { key: string }) => Promise<{ success: boolean }> };

/** The subset of Cloudflare's send_email binding this app uses. It throws (an Error with a code) when it refuses. */
export type SendEmail = {
  send: (message: {
    from: { email: string; name: string };
    to: string;
    subject: string;
    text: string;
    html?: string;
  }) => Promise<{ messageId: string }>;
};

/** The subset of Cloudflare's D1 binding this app uses. A batch runs as one transaction. */
export type D1Database = {
  prepare: (sql: string) => D1PreparedStatement;
  batch: (statements: D1PreparedStatement[]) => Promise<unknown[]>;
};

export type D1PreparedStatement = {
  bind: (...values: unknown[]) => D1PreparedStatement;
  first: <T = Record<string, unknown>>() => Promise<T | null>;
};

/** The subset of Cloudflare's R2 binding this app uses: text objects (caches) and binary ones (site photos). */
export type R2Bucket = {
  get: (key: string) => Promise<R2ObjectBody | null>;
  put: (
    key: string,
    value: string | Uint8Array,
    options?: { httpMetadata?: { contentType?: string } },
  ) => Promise<unknown>;
  delete: (keys: string | string[]) => Promise<unknown>;
  /** Up to 1,000 keys, in order. */
  list: (options: { prefix: string }) => Promise<{ objects: { key: string }[] }>;
};

export type R2ObjectBody = { text: () => Promise<string>; arrayBuffer: () => Promise<ArrayBuffer> };

type Context = { env: WorkerEnv; ctx: { waitUntil: (promise: Promise<unknown>) => void } };

/**
 * The Cloudflare request context, or null when the app runs on Node (next dev, next start in Docker, tests, scripts).
 * OpenNext's worker sets the context before any page or action runs; anywhere else getCloudflareContext throws.
 */
function context(): Context | null {
  try {
    return getCloudflareContext() as unknown as Context;
  } catch {
    return null;
  }
}

/** The worker's bindings, or null on Node. */
export function workerEnv(): WorkerEnv | null {
  return context()?.env ?? null;
}

/**
 * A setting or secret by name: the worker's binding (wrangler vars and secrets) when there is one, else the process
 * environment (Docker, next dev). Empty means unset.
 */
export function appSetting(name: string): string | null {
  const bound = (workerEnv() as Record<string, unknown> | null)?.[name];
  const value = typeof bound === "string" ? bound : process.env[name];
  return value ? value : null;
}

/**
 * Lets work run on after the response is sent. A worker drops unfinished promises when the response is done, so a
 * background cache refresh needs waitUntil there; on Node the promise just runs.
 */
export function runInBackground(promise: Promise<unknown>): void {
  const settled = promise.catch(() => null);
  context()?.ctx.waitUntil(settled);
}

/**
 * State that holds promises, such as a map of fetches in flight. On a worker a request must not wait on a promise that
 * another request's I/O settles: the runtime cancels it as hung. So there the value is one per request; on Node it is
 * one per process, so concurrent page loads still share their fetches.
 */
export function perRequest<T>(make: () => T): () => T {
  let shared: { value: T } | null = null;
  const byRequest = new WeakMap<Context, T>();
  return () => {
    const current = context();
    if (!current) return (shared ??= { value: make() }).value;
    if (!byRequest.has(current)) byRequest.set(current, make());
    return byRequest.get(current) as T;
  };
}

/** A map of promises in flight by key, per request on a worker (perRequest). Callers asking for the same key share one. */
export function inFlightPerRequest<V>(): () => Map<string, Promise<V>> {
  return perRequest(() => new Map<string, Promise<V>>());
}
