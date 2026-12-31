import { beforeEach, describe, expect, it, vi } from "vitest";

// The series file the warm-up saves and a fresh isolate reads. Each "isolate" is a fresh import of the modules; R2 and
// the edge cache are faked in memory and outlive it.
const objects = new Map<string, string>();
const reads: string[] = [];
const background: Promise<unknown>[] = [];
let failRead = false;
/** When the newest ocean model run was ready. */
let runReadyAt = 0;
let context: object | null = null;
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => {
    if (!context) throw new Error("no Cloudflare context");
    return context;
  },
}));

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
/** 12:52 UTC: the warm-up has just refreshed the series. */
const WARMED = Date.UTC(2026, 11, 30, 12, 52);
const KEY = "series-bundle/v1.json";
const POINTS: [number, number][] = [[4.1, 73.1], [4.11, 73.11], [5.2, 73.2]];
const edge = new Map<string, string>();

function newRequest() {
  context = {
    env: {
      APP_URL: "https://example.test",
      // With it a warm-up runs, and pages leave due series to it.
      AUTH_SECRET: "s",
      DATA: {
        get: async (key: string) => {
          reads.push(key);
          if (failRead && key === KEY) throw new Error("R2 down");
          const text = objects.get(key);
          return text === undefined ? null : { text: async () => text };
        },
        put: async (key: string, value: string) => void objects.set(key, value),
      },
    },
    ctx: { waitUntil: (promise: Promise<unknown>) => background.push(promise) },
  };
}

async function newIsolate() {
  vi.resetModules();
  newRequest();
  reads.length = 0;
  const [marine, bundle] = [await import("./marine"), await import("./series-bundle")];
  return { ...marine, ...bundle };
}

/** A point's own object; the first two points share a grid cell and its hours. */
function store(lat: number, lon: number, name: string, fetchedAt = WARMED - MINUTE, level = lat < 5 ? 0.4 : 0.7) {
  const hours = [0, 1].map((h) => ({
    time: `2026-12-30T0${h}:00`,
    seaLevelM: level + h / 10,
    currentVelocityMs: h ? null : 0.7777777777777777,
    currentDirectionDeg: 90,
  }));
  objects.set(`marine-cache/${name}`, JSON.stringify({ fetchedAt, hours, cell: lat < 5 ? "a" : "b", cellCheckedAt: fetchedAt - HOUR }));
}

/** Runs what the warm-up does for the points: reads each, then saves the file. */
async function warmUp() {
  const isolate = await newIsolate();
  const answers = [];
  for (const [lat, lon] of POINTS) answers.push(await isolate.fetchMarine(lat, lon, { wait: false }));
  await isolate.saveSeriesBundle();
  edge.clear();
  return answers;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: WARMED });
  objects.clear();
  edge.clear();
  failRead = false;
  // Before the series were fetched.
  runReadyAt = WARMED - 8 * HOUR;
  vi.stubGlobal("fetch", async (url: unknown) =>
    String(url).includes("meta.json")
      ? new Response(JSON.stringify({ last_run_availability_time: (runReadyAt - 10 * MINUTE) / 1000 }))
      : new Response("down", { status: 500 }),
  );
  vi.stubGlobal("caches", {
    default: {
      match: async (key: string) => (edge.has(key) ? new Response(edge.get(key)) : undefined),
      put: async (key: string, response: Response) => void edge.set(key, await response.text()),
    },
  });
  const { marineCacheName } = await import("./marine");
  for (const [lat, lon] of POINTS) store(lat, lon, marineCacheName(lat, lon));
});

describe("the series file", () => {
  it("gives a fresh isolate every point, exactly as its own object would, in one read", async () => {
    const own = await warmUp();
    vi.setSystemTime(WARMED + 20 * MINUTE);
    const isolate = await newIsolate();
    await isolate.loadSeriesBundle();
    const got = [];
    for (const [lat, lon] of POINTS) got.push(await isolate.fetchMarine(lat, lon, { wait: false }));
    expect(own.every((answer) => answer.ok)).toBe(true);
    expect(got).toEqual(own);
    expect(reads).toEqual([KEY]);
    // Two points of one cell keep their hours once.
    expect(JSON.parse(objects.get(KEY)!).hours).toHaveLength(2);
  });

  it("is read once per warm-up, and from the data centre's copy only while that is the last run's", async () => {
    await warmUp();
    vi.setSystemTime(WARMED + 20 * MINUTE);
    const first = await newIsolate();
    await first.loadSeriesBundle();
    newRequest();
    await first.loadSeriesBundle();
    expect(reads).toEqual([KEY]);
    await Promise.all(background);
    // Another isolate in the same data centre and hour.
    await (await newIsolate()).loadSeriesBundle();
    expect(reads).toEqual([]);
    // Three minutes after the next run started, its copy is the run before's.
    vi.setSystemTime(WARMED + 61 * MINUTE);
    await (await newIsolate()).loadSeriesBundle();
    expect(reads).toEqual([KEY]);
  });

  it("does not put an older series over a newer one, and reads a point it lacks on its own", async () => {
    await warmUp();
    const [lat, lon] = POINTS[2];
    const isolate = await newIsolate();
    store(lat, lon, isolate.marineCacheName(lat, lon), WARMED, 0.9);
    store(6.1, 73.3, isolate.marineCacheName(6.1, 73.3));
    await isolate.fetchMarine(lat, lon, { wait: false });
    await isolate.loadSeriesBundle();
    expect(await isolate.fetchMarine(lat, lon, { wait: false })).toMatchObject({ fetchedAt: WARMED });
    expect(await isolate.fetchMarine(6.1, 73.3, { wait: false })).toMatchObject({ ok: true });
  });

  it("checks no point of the file again until the next warm-up, though a newer run has made them due", async () => {
    await warmUp();
    vi.setSystemTime(WARMED + 40 * MINUTE);
    runReadyAt = WARMED + 10 * MINUTE;
    const isolate = await newIsolate();
    await isolate.loadSeriesBundle();
    const [lat, lon] = POINTS[0];
    expect(await isolate.fetchMarine(lat, lon, { wait: false })).toMatchObject({ ok: true });
    expect(reads).toEqual([KEY]);
    // Past the next run's start the point's own object may be newer.
    vi.setSystemTime(WARMED + 60 * MINUTE);
    newRequest();
    store(lat, lon, isolate.marineCacheName(lat, lon), WARMED + 59 * MINUTE);
    await isolate.loadSeriesBundle();
    expect(await isolate.fetchMarine(lat, lon, { wait: false })).toMatchObject({ fetchedAt: WARMED + 59 * MINUTE });
  });

  it("checks a point the warm-up failed to refresh, which a page may have fetched since", async () => {
    // The newest run was ready before the warm-up, but this point is still on the run before.
    runReadyAt = WARMED - 30 * MINUTE;
    const [lat, lon] = POINTS[0];
    store(lat, lon, (await import("./marine")).marineCacheName(lat, lon), WARMED - 2 * HOUR);
    await warmUp();
    vi.setSystemTime(WARMED + 20 * MINUTE);
    const isolate = await newIsolate();
    store(lat, lon, isolate.marineCacheName(lat, lon), WARMED + 15 * MINUTE);
    await isolate.loadSeriesBundle();
    expect(await isolate.fetchMarine(lat, lon, { wait: false })).toMatchObject({ fetchedAt: WARMED + 15 * MINUTE });
  });

  it("checks wind that has passed its age limit since, which pages refresh at once", async () => {
    const { marineCacheName } = await import("./marine");
    const key = `marine-cache/wind_${marineCacheName(4.1, 73.1)}`;
    const wind = (fetchedAt: number) =>
      objects.set(key, JSON.stringify({ fetchedAt, hours: [{ time: "2026-12-31T00:00", speedMs: 5, fromDeg: 45 }] }));
    // The warm-up could not refresh it: 5.5 hours old when the file is saved.
    wind(WARMED - 5.5 * HOUR);
    const warm = await newIsolate();
    await (await import("./wind")).fetchWind(4.1, 73.1, { wait: false });
    await warm.saveSeriesBundle();
    edge.clear();
    vi.setSystemTime(WARMED + 40 * MINUTE);
    wind(WARMED + 35 * MINUTE);
    const isolate = await newIsolate();
    await isolate.loadSeriesBundle();
    expect(await (await import("./wind")).fetchWind(4.1, 73.1, { wait: false })).toMatchObject({ fetchedAt: WARMED + 35 * MINUTE });
  });

  it("is not undone by an older data centre copy whose read was already under way", async () => {
    await warmUp();
    vi.setSystemTime(WARMED + 20 * MINUTE);
    const isolate = await newIsolate();
    const [lat, lon] = POINTS[0];
    const name = isolate.marineCacheName(lat, lon);
    const current = objects.get(`marine-cache/${name}`)!;
    store(lat, lon, name, WARMED - 24 * HOUR);
    let arrive = () => {};
    let begun = () => {};
    const reading = new Promise<void>((resolve) => (begun = resolve));
    const slow = new Promise<void>((resolve) => (arrive = resolve));
    const old = objects.get(`marine-cache/${name}`)!;
    objects.set(`marine-cache/${name}`, current);
    vi.stubGlobal("caches", {
      default: { match: async (key: string) => (key.includes("marine-cache") ? (begun(), await slow, new Response(old)) : undefined), put: async () => {} },
    });
    const early = isolate.fetchMarine(lat, lon, { wait: false });
    await reading;
    await isolate.loadSeriesBundle();
    arrive();
    expect(await early).toMatchObject({ fetchedAt: WARMED - MINUTE });
    expect(await isolate.fetchMarine(lat, lon, { wait: false })).toMatchObject({ fetchedAt: WARMED - MINUTE });
  });

  it("checks due points one by one when the last warm-up was missed", async () => {
    await warmUp();
    // A day on, no newer file: another isolate has refreshed one point since.
    const later = WARMED + 24 * HOUR;
    vi.setSystemTime(later);
    const isolate = await newIsolate();
    const [lat, lon] = POINTS[0];
    store(lat, lon, isolate.marineCacheName(lat, lon), later - MINUTE, 0.5);
    await isolate.loadSeriesBundle();
    expect(await isolate.fetchMarine(lat, lon, { wait: false })).toMatchObject({ fetchedAt: later - MINUTE });
  });

  it("changes nothing when it is missing, broken or cannot be read", async () => {
    await warmUp();
    const [lat, lon] = POINTS[0];
    for (const spoil of [() => (failRead = true), () => ((failRead = false), objects.set(KEY, "{\"savedAt\":")), () => objects.delete(KEY)]) {
      spoil();
      edge.clear();
      const isolate = await newIsolate();
      await isolate.loadSeriesBundle();
      expect(await isolate.fetchMarine(lat, lon, { wait: false })).toMatchObject({ ok: true });
      expect(reads.filter((key) => key !== KEY)).toHaveLength(1);
    }
  });
});
