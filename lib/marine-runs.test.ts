import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Refreshing the SMOC series once per model run and once per grid cell (pointFetcher in lib/marine.ts). Each test
// imports marine.ts afresh, so what an isolate learnt (model runs, cells) never leaks between tests.

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
/** 13:00 in the Maldives (UTC+5). */
const NOW = Date.UTC(2026, 11, 17, 8, 0, 0);
const WARM = { refreshOlderThanMs: 4.5 * HOUR };
const CELL = { latitude: 4.0417, longitude: 73.0417 };

type Answers = { runReadyAt?: number | null; cell?: typeof CELL };

/** A fetch that answers the SMOC metadata and marine requests, counting the series requests. */
function openMeteo(answers: Answers) {
  const seriesUrls: string[] = [];
  const fetchSpy = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes("/static/meta.json")) {
      if (answers.runReadyAt == null) return new Response("missing", { status: 404 });
      // runReadyAt adds the ten minutes Open-Meteo asks for to the availability time.
      return new Response(JSON.stringify({ last_run_availability_time: (answers.runReadyAt - 10 * MINUTE) / 1000 }));
    }
    seriesUrls.push(url);
    return new Response(
      JSON.stringify({
        ...(answers.cell ?? {}),
        hourly_units: { ocean_current_velocity: "m/s" },
        hourly: { time: ["2026-12-17T13:00"], sea_level_height_msl: [0.5], ocean_current_velocity: [0.3], ocean_current_direction: [80] },
      }),
    );
  });
  vi.stubGlobal("fetch", fetchSpy);
  return seriesUrls;
}

async function cachePoint(lat: number, lon: number, fetchedAt: number, cell?: string) {
  const { marineCacheDir, marineCacheName } = await import("./marine");
  fs.mkdirSync(marineCacheDir(), { recursive: true });
  const hours = [{ time: "2026-12-17T08:00", seaLevelM: 0.4, currentVelocityMs: 0.2, currentDirectionDeg: 90 }];
  fs.writeFileSync(path.join(marineCacheDir(), marineCacheName(lat, lon)), JSON.stringify({ fetchedAt, hours, ...(cell ? { cell } : {}) }));
}

async function cachedFile(lat: number, lon: number) {
  const { marineCacheDir, marineCacheName } = await import("./marine");
  return JSON.parse(fs.readFileSync(path.join(marineCacheDir(), marineCacheName(lat, lon)), "utf8"));
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("refresh per SMOC run", () => {
  it("leaves a series that holds the newest run alone, however old, until a newer run is ready", async () => {
    // Fetched at 07:30 Maldives time, after the run that was ready at 05:00.
    await cachePoint(4.1, 73.1, NOW - 5.5 * HOUR);
    const series = openMeteo({ runReadyAt: NOW - 8 * HOUR });
    const { fetchMarine } = await import("./marine");
    expect(await fetchMarine(4.1, 73.1, WARM)).toMatchObject({ ok: true, fetchedAt: NOW - 5.5 * HOUR, stale: false });
    expect(series).toHaveLength(0);

    // The next run is ready at 12:55; the warm-up learns it on its next check, ten minutes on.
    vi.setSystemTime(NOW + 11 * MINUTE);
    const next = openMeteo({ runReadyAt: NOW - 5 * MINUTE });
    await (await import("./model-runs")).checkModelRun("meteofrance_currents");
    expect(await fetchMarine(4.1, 73.1, WARM)).toMatchObject({ ok: true, fetchedAt: NOW + 11 * MINUTE });
    expect(next).toHaveLength(1);
  });

  it("does not fetch a run before its ready time", async () => {
    await cachePoint(4.2, 73.2, NOW - 5.5 * HOUR);
    const series = openMeteo({ runReadyAt: NOW + 5 * MINUTE });
    const { fetchMarine } = await import("./marine");
    await fetchMarine(4.2, 73.2, WARM);
    expect(series).toHaveLength(0);
  });

  it("refreshes a series once a new Maldives day has moved the requested window", async () => {
    // Fetched at 23:30 Maldives time; now 00:30, with no newer run.
    vi.setSystemTime(Date.UTC(2026, 11, 16, 19, 30));
    await cachePoint(4.3, 73.3, Date.UTC(2026, 11, 16, 18, 30));
    const series = openMeteo({ runReadyAt: Date.UTC(2026, 11, 16, 6, 0) });
    const { fetchMarine } = await import("./marine");
    await fetchMarine(4.3, 73.3, WARM);
    expect(series).toHaveLength(1);
  });

  it("refreshes behind a page once the Maldives day turns on Node, which has no warm-up to wait for", async () => {
    // 00:30 Maldives time; the series was fetched at 23:30, an hour ago, and holds the newest run.
    vi.setSystemTime(Date.UTC(2026, 11, 16, 19, 30));
    await cachePoint(4.35, 73.35, Date.UTC(2026, 11, 16, 18, 30));
    const series = openMeteo({ runReadyAt: Date.UTC(2026, 11, 16, 6, 0) });
    await (await import("./model-runs")).checkModelRun("meteofrance_currents");
    const { fetchMarine } = await import("./marine");
    expect(await fetchMarine(4.35, 73.35)).toMatchObject({ ok: true, fetchedAt: Date.UTC(2026, 11, 16, 18, 30) });
    await vi.waitFor(() => expect(series).toHaveLength(1));
  });

  it("refreshes by age, as before, while the model metadata cannot be read", async () => {
    await cachePoint(4.4, 73.4, NOW - 5.5 * HOUR);
    await cachePoint(4.5, 73.5, NOW - 3 * HOUR);
    const series = openMeteo({ runReadyAt: null });
    const { fetchMarine } = await import("./marine");
    await fetchMarine(4.4, 73.4, WARM);
    await fetchMarine(4.5, 73.5, WARM);
    expect(series).toHaveLength(1);
  });

  it("marks a series stale only once it is older than a missed run", async () => {
    await cachePoint(4.6, 73.6, NOW - 20 * HOUR);
    await cachePoint(4.7, 73.7, NOW - 31 * HOUR);
    openMeteo({ runReadyAt: NOW - 8 * HOUR });
    await (await import("./model-runs")).checkModelRun("meteofrance_currents");
    const { fetchMarine } = await import("./marine");
    expect(await fetchMarine(4.6, 73.6)).toMatchObject({ ok: true, stale: false });
    expect(await fetchMarine(4.7, 73.7)).toMatchObject({ ok: true, stale: true });
  });

  it("marks a series stale by a missed run while the run is unknown too, so every isolate marks it alike", async () => {
    await cachePoint(4.65, 73.65, NOW - 20 * HOUR);
    openMeteo({ runReadyAt: null });
    const { fetchMarine } = await import("./marine");
    expect(await fetchMarine(4.65, 73.65)).toMatchObject({ ok: true, stale: false });
  });

  it("learns the run before a page's refresh behind the response, so a series holding the newest run is not fetched", async () => {
    // 13:00 Maldives time; fetched at 06:00, after the run ready at 05:00: ten hours by age, current by its run.
    await cachePoint(4.66, 73.66, NOW - 7 * HOUR);
    const series = openMeteo({ runReadyAt: NOW - 8 * HOUR });
    const { fetchMarine } = await import("./marine");
    const { latestRunReadyAt } = await import("./model-runs");
    // This isolate does not know the run yet, so the page judges the copy by age and starts a refresh behind it.
    expect(await fetchMarine(4.66, 73.66)).toMatchObject({ ok: true, fetchedAt: NOW - 7 * HOUR });
    await vi.waitFor(() => expect(latestRunReadyAt("meteofrance_currents")).toBe(NOW - 8 * HOUR));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(series).toHaveLength(0);
  });

  it("has a page on Node read the run again behind its response, so a newer run is noticed", async () => {
    await cachePoint(4.68, 73.68, NOW - 5.5 * HOUR);
    openMeteo({ runReadyAt: NOW - 8 * HOUR });
    const { checkModelRun, latestRunReadyAt } = await import("./model-runs");
    await checkModelRun("meteofrance_currents");
    // The next run is ready ten minutes on; a page a minute later reads the metadata behind its response.
    vi.setSystemTime(NOW + 11 * MINUTE);
    openMeteo({ runReadyAt: NOW + 10 * MINUTE });
    const { fetchMarine } = await import("./marine");
    await fetchMarine(4.68, 73.68);
    await vi.waitFor(() => expect(latestRunReadyAt("meteofrance_currents")).toBe(NOW + 10 * MINUTE));
  });

  it("dates a series from when its request went out, so an answer that comes back after a run is not taken for it", async () => {
    const answer = openMeteo({});
    const slow = vi.mocked(fetch);
    const inner = slow.getMockImplementation()!;
    // The series answer comes back a minute after it was asked for.
    slow.mockImplementation(async (input) => {
      if (!String(input).includes("/static/meta.json")) vi.setSystemTime(NOW + MINUTE);
      return inner(input);
    });
    const { fetchMarine } = await import("./marine");
    expect(await fetchMarine(4.69, 73.69)).toMatchObject({ ok: true, fetchedAt: NOW });
    expect(answer).toHaveLength(1);
  });

  it("asks for SMOC by name", async () => {
    const series = openMeteo({});
    const { fetchMarine } = await import("./marine");
    await fetchMarine(4.67, 73.67);
    expect(new URL(series[0]).searchParams.get("models")).toBe("meteofrance_currents");
  });

  it("forgets a run not read for three hours, and goes back to refreshing by age", async () => {
    await cachePoint(4.75, 73.75, NOW - 5.5 * HOUR);
    openMeteo({ runReadyAt: NOW - 8 * HOUR });
    const { checkModelRun, latestRunReadyAt } = await import("./model-runs");
    await checkModelRun("meteofrance_currents");
    vi.setSystemTime(NOW + 179 * MINUTE);
    expect(latestRunReadyAt("meteofrance_currents")).toBe(NOW - 8 * HOUR);
    vi.setSystemTime(NOW + 181 * MINUTE);
    expect(latestRunReadyAt("meteofrance_currents")).toBeNull();
  });
});

describe("one request per grid cell", () => {
  it("keeps the cell a response came from with the point's series", async () => {
    openMeteo({ cell: CELL });
    const { fetchMarine } = await import("./marine");
    expect(await fetchMarine(4.04, 73.04)).toMatchObject({ ok: true, fetchedAt: NOW });
    expect((await cachedFile(4.04, 73.04)).cell).toBe("4.0417_73.0417");
  });

  it("asks Open-Meteo once for points of one cell refreshed together", async () => {
    await cachePoint(4.03, 73.03, NOW - 5.5 * HOUR, "4.0417_73.0417");
    await cachePoint(4.05, 73.05, NOW - 5.5 * HOUR, "4.0417_73.0417");
    const series = openMeteo({ runReadyAt: null, cell: CELL });
    const { fetchMarine } = await import("./marine");
    const [first, second] = await Promise.all([fetchMarine(4.03, 73.03, WARM), fetchMarine(4.05, 73.05, WARM)]);
    expect(series).toHaveLength(1);
    expect(first).toMatchObject({ ok: true, fetchedAt: NOW });
    expect(second).toMatchObject({ ok: true, fetchedAt: NOW });
    expect((await cachedFile(4.05, 73.05)).hours[0].time).toBe("2026-12-17T13:00");
  });

  it("gives a point its cell's series when the cell was fetched for another point, with that fetch's time", async () => {
    await cachePoint(4.02, 73.02, NOW - 5.5 * HOUR, "4.0417_73.0417");
    await cachePoint(4.06, 73.06, NOW - 5.5 * HOUR, "4.0417_73.0417");
    const series = openMeteo({ runReadyAt: null, cell: CELL });
    const { fetchMarine } = await import("./marine");
    await fetchMarine(4.02, 73.02, WARM);
    vi.setSystemTime(NOW + 2 * MINUTE);
    expect(await fetchMarine(4.06, 73.06, WARM)).toMatchObject({ ok: true, fetchedAt: NOW });
    expect(series).toHaveLength(1);
  });

  it("asks again for a point whose cell's series is itself due", async () => {
    await cachePoint(4.01, 73.01, NOW - 5.5 * HOUR, "4.0417_73.0417");
    await cachePoint(4.07, 73.07, NOW - 5.5 * HOUR, "4.0417_73.0417");
    const series = openMeteo({ runReadyAt: null, cell: CELL });
    const { fetchMarine } = await import("./marine");
    await fetchMarine(4.01, 73.01, WARM);
    // Five hours on, the cell's series from the first point is past the warm-up's limit too.
    vi.setSystemTime(NOW + 5 * HOUR);
    await fetchMarine(4.07, 73.07, WARM);
    expect(series).toHaveLength(2);
  });

  it("asks again for a point that shared a fetch whose answer came from another cell", async () => {
    await cachePoint(4.11, 73.11, NOW - 5.5 * HOUR, "4.0417_73.0417");
    await cachePoint(4.12, 73.12, NOW - 5.5 * HOUR, "4.0417_73.0417");
    // Open-Meteo now puts these points in the next cell along.
    const series = openMeteo({ runReadyAt: null, cell: { latitude: 4.125, longitude: 73.125 } });
    const { fetchMarine } = await import("./marine");
    await Promise.all([fetchMarine(4.11, 73.11, WARM), fetchMarine(4.12, 73.12, WARM)]);
    expect(series).toHaveLength(2);
    expect(series.map((url) => new URL(url).searchParams.get("latitude")).sort()).toEqual(["4.11", "4.12"]);
  });

  it("has a point that was given its cell's series ask for itself again after a week", async () => {
    await cachePoint(4.13, 73.13, NOW - 5.5 * HOUR, "4.0417_73.0417");
    await cachePoint(4.14, 73.14, NOW - 5.5 * HOUR, "4.0417_73.0417");
    const series = openMeteo({ runReadyAt: null, cell: CELL });
    const { fetchMarine } = await import("./marine");
    await fetchMarine(4.13, 73.13, WARM);
    await fetchMarine(4.14, 73.14, WARM);
    expect(series).toHaveLength(1);
    // The borrowed series keeps the time the point last asked for itself (here its cache file's own fetch).
    expect((await cachedFile(4.14, 73.14)).cellCheckedAt).toBe(NOW - 5.5 * HOUR);
    // A week on: the first point's own fetch is fresh enough to share, but the second asks for itself.
    vi.setSystemTime(NOW - 5.5 * HOUR + 7 * 24 * HOUR);
    await fetchMarine(4.13, 73.13, WARM);
    await fetchMarine(4.14, 73.14, WARM);
    expect(series.map((url) => new URL(url).searchParams.get("latitude"))).toEqual(["4.13", "4.13", "4.14"]);
    expect((await cachedFile(4.14, 73.14)).cellCheckedAt).toBe(NOW - 5.5 * HOUR + 7 * 24 * HOUR);
  });

  it("has a point that joined a failed shared request ask for itself", async () => {
    await cachePoint(4.15, 73.15, NOW - 5.5 * HOUR, "4.0417_73.0417");
    await cachePoint(4.16, 73.16, NOW - 5.5 * HOUR, "4.0417_73.0417");
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("meta.json")) return new Response("missing", { status: 404 });
        asked.push(url.searchParams.get("latitude")!);
        // The first point's request fails; the second point's own one works.
        if (url.searchParams.get("latitude") === "4.15") return new Response("busy", { status: 503 });
        return new Response(
          JSON.stringify({
            ...CELL,
            hourly_units: { ocean_current_velocity: "m/s" },
            hourly: { time: ["2026-12-17T13:00"], sea_level_height_msl: [0.5], ocean_current_velocity: [0.3], ocean_current_direction: [80] },
          }),
        );
      }),
    );
    const { fetchMarine } = await import("./marine");
    const [first, second] = await Promise.all([fetchMarine(4.15, 73.15, WARM), fetchMarine(4.16, 73.16, WARM)]);
    // (A failed request is tried again, so the first point may ask more than once.)
    expect(asked.filter((latitude) => latitude === "4.16")).toHaveLength(1);
    expect(first).toMatchObject({ ok: true, fetchedAt: NOW - 5.5 * HOUR });
    expect(second).toMatchObject({ ok: true, fetchedAt: NOW });
  });

  it("never shares across points when a response names no cell", async () => {
    await cachePoint(4.08, 73.08, NOW - 5.5 * HOUR);
    await cachePoint(4.09, 73.09, NOW - 5.5 * HOUR);
    const series = openMeteo({ runReadyAt: null });
    const { fetchMarine } = await import("./marine");
    await Promise.all([fetchMarine(4.08, 73.08, WARM), fetchMarine(4.09, 73.09, WARM)]);
    expect(series).toHaveLength(2);
  });
});
