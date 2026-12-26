import { afterEach, describe, expect, it, vi } from "vitest";
import { limitOpenMeteoTime } from "./marine";
import { fetchWaves, waveHoursFromApi } from "./waves";

const BODY = {
  hourly: {
    time: ["2026-10-13T00:00", "2026-10-13T01:00"],
    swell_wave_height: [1.2, null],
    swell_wave_direction: [180, 185],
    swell_wave_period: [11, 11.5],
    secondary_swell_wave_height: [0.3, 0.3],
    secondary_swell_wave_direction: [90, 90],
    secondary_swell_wave_period: [null, 7],
    wind_wave_height: [0.4, 0.5],
    wind_wave_direction: [60, 65],
    wind_wave_period: [3.5, 3.6],
  },
};

describe("waveHoursFromApi", () => {
  it("reads each component, leaving out ones with no height", () => {
    const hours = waveHoursFromApi(BODY);
    expect(hours).toHaveLength(2);
    expect(hours?.[0].swell).toEqual({ heightM: 1.2, fromDeg: 180, periodS: 11 });
    expect(hours?.[0].secondarySwell).toEqual({ heightM: 0.3, fromDeg: 90, periodS: null });
    expect(hours?.[1].swell).toBeNull();
    expect(hours?.[1].windWave?.heightM).toBe(0.5);
  });

  it("leaves out an hour with no heights, or a height from nowhere, but keeps a flat sea", () => {
    const hours = waveHoursFromApi({
      hourly: {
        time: ["2026-10-13T00:00", "2026-10-13T01:00", "2026-10-13T02:00", "2026-10-13T03:00"],
        swell_wave_height: [0, null, 1, 2],
        swell_wave_direction: [null, null, 180, null],
        wind_wave_height: [0, null, null, 0],
      },
    });
    expect(hours?.map((hour) => hour.time)).toEqual(["2026-10-13T00:00", "2026-10-13T02:00"]);
  });

  it("rejects an error body", () => {
    expect(waveHoursFromApi({ error: true, reason: "nope" })).toBeNull();
    expect(waveHoursFromApi(null)).toBeNull();
  });
});

describe("fetchWaves", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("fetches once, then serves the cache", async () => {
    const stub = vi.fn(async () => new Response(JSON.stringify(BODY), { status: 200 }));
    globalThis.fetch = stub as unknown as typeof fetch;
    const first = await fetchWaves(4.25, 73.75);
    const second = await fetchWaves(4.25, 73.75);
    expect(first.ok && second.ok).toBe(true);
    // A page also reads MFWAM's metadata behind its response; one series request in all.
    const series = stub.mock.calls.map((call) => String((call as unknown[])[0])).filter((url) => !url.includes("/static/meta.json"));
    expect(series).toHaveLength(1);
    expect(series[0]).toContain("swell_wave_height");
  });

  it("takes an answer with times but no waves as a failed fetch", async () => {
    const empty = { hourly: { time: BODY.hourly.time, swell_wave_height: [null, null], swell_wave_direction: [null, null] } };
    globalThis.fetch = (async () => new Response(JSON.stringify(empty), { status: 200 })) as typeof fetch;
    expect((await fetchWaves(4.75, 73.25)).ok).toBe(false);
  });

  it("is pending, not failed, on a first fetch it does not wait for", async () => {
    let release: (response: Response) => void = () => {};
    globalThis.fetch = (() => new Promise<Response>((resolve) => (release = resolve))) as typeof fetch;
    const result = await fetchWaves(4.5, 73.5, { wait: false });
    expect(result).toEqual({ ok: false, unavailable: true, pending: true });
    // Let the background fetch finish, so it does not hold a request slot for the rest of the file.
    release(new Response("{}", { status: 500 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("does not wait again on a point whose last fetch failed", async () => {
    const stub = vi.fn(async () => new Response("{}", { status: 500 }));
    globalThis.fetch = stub as unknown as typeof fetch;
    expect(await fetchWaves(3.5, 73.0)).toEqual({ ok: false, unavailable: true });
    let release: (response: Response) => void = () => {};
    globalThis.fetch = (() => new Promise<Response>((resolve) => (release = resolve))) as typeof fetch;
    // Waiting here would hang the test: the failed point returns at once and retries in the background.
    expect(await fetchWaves(3.5, 73.0)).toEqual({ ok: false, unavailable: true });
    release(new Response("{}", { status: 500 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("asks for nothing past the time it was given, and asks again once that is lifted", async () => {
    const stub = vi.fn(async () => new Response(JSON.stringify(BODY), { status: 200 }));
    globalThis.fetch = stub as unknown as typeof fetch;
    limitOpenMeteoTime(0);
    try {
      expect((await fetchWaves(5.25, 73.25, { refreshOlderThanMs: 0 })).ok).toBe(false);
    } finally {
      limitOpenMeteoTime(null);
    }
    const series = () => stub.mock.calls.filter((call) => String((call as unknown[])[0]).includes("swell_wave_height")).length;
    expect(series()).toBe(0);
    await fetchWaves(5.75, 73.25);
    expect(series()).toBe(1);
  });
});
