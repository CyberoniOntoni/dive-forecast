import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeVectors } from "./flow-wire";
import { marineCacheDir, withRequestSlot } from "./marine";
import { clearModelRuns } from "./model-runs";
import { clearOceanGrid, oceanGridAt, refreshOceanGrid, refreshOceanGridBehind } from "./ocean-grid";

const NOW = Date.parse("2026-12-31T01:00:00Z");
const TIMES = ["2026-12-31T06:00", "2026-12-31T07:00", "2026-12-31T08:00"];
const file = () => path.join(marineCacheDir(), "ocean-grid-v1.json");

let asked: { lats: number[]; lons: number[] }[] = [];
let failing = false;
/** An hour at which the first point of every answer has no value. */
let hole: number | null = null;
/** A current of (lat + 2) / 2 knots running east at every point, none in the last hour. */
const answer = (url: string) => {
  const query = new URL(url).searchParams;
  const lats = query.get("latitude")!.split(",").map(Number);
  asked.push({ lats, lons: query.get("longitude")!.split(",").map(Number) });
  return lats.map((lat, point) => ({
    latitude: lat,
    longitude: 73,
    hourly_units: { ocean_current_velocity: "kn" },
    hourly: { time: TIMES, ocean_current_velocity: [0, 1, 2].map((hour) => (hour === 2 || (point === 0 && hour === hole) ? null : (lat + 2) / 2)), ocean_current_direction: [90, 90, null] },
  }));
};

beforeEach(() => {
  asked = [];
  failing = false;
  hole = null;
  clearOceanGrid();
  clearModelRuns();
  fs.rmSync(file(), { force: true });
  vi.stubGlobal("fetch", async (url: string) => (failing ? new Response("down", { status: 503 }) : new Response(JSON.stringify(answer(String(url))))));
});
afterEach(() => vi.unstubAllGlobals());

describe("the ocean grid", () => {
  it("comes in bands of rows over two refreshes, then is whole, and is kept in a file", async () => {
    expect(await refreshOceanGrid(NOW)).toBe(4);
    expect(asked.every(({ lats }) => lats.length <= 104)).toBe(true);
    expect(await refreshOceanGrid(NOW)).toBe(3);
    // Whole and fresh: nothing more to ask for.
    expect(await refreshOceanGrid(NOW + 60 * 60 * 1000)).toBe(0);
    clearOceanGrid();
    const sea = (await oceanGridAt(TIMES[0], NOW))!;
    expect(sea.rows * sea.columns).toBe(asked.flatMap(({ lats }) => lats).length);
    const { east, north } = decodeVectors(sea.vectors);
    // Every row where the model has it: the vectors come back in the order of the rows.
    for (const row of [0, 10, 30, sea.rows - 1]) {
      const lat = sea.south + (row + 0.5) * sea.stepLat;
      expect(east[row * sea.columns + 5] * sea.scale).toBeCloseTo((lat + 2) / 2, 1);
      expect(north[row * sea.columns + 5]).toBeCloseTo(0, 5);
    }
  });

  it("covers the open sea the map draws round every atoll", async () => {
    await refreshOceanGrid(NOW);
    await refreshOceanGrid(NOW);
    const lats = asked.flatMap((item) => item.lats);
    const lons = asked.flatMap((item) => item.lons);
    expect(Math.min(...lats)).toBeLessThanOrEqual(-0.98);
    expect(Math.max(...lats)).toBeGreaterThanOrEqual(7.4);
    expect(Math.min(...lons)).toBeLessThanOrEqual(72.25);
    expect(Math.max(...lons)).toBeGreaterThanOrEqual(74.05);
  });

  it("is none for an hour the model does not reach, and while a band is missing", async () => {
    await refreshOceanGrid(NOW);
    failing = true;
    expect(await oceanGridAt(TIMES[0], NOW)).toBeNull();
    failing = false;
    await refreshOceanGrid(NOW);
    expect(await oceanGridAt(TIMES[1], NOW)).not.toBeNull();
    expect(await oceanGridAt(TIMES[2], NOW)).toBeNull();
  });

  it("keeps the grid it has when a day old one cannot be refreshed", async () => {
    await refreshOceanGrid(NOW);
    await refreshOceanGrid(NOW);
    failing = true;
    expect(await refreshOceanGrid(NOW + 25 * 60 * 60 * 1000)).toBe(0);
    expect(await oceanGridAt(TIMES[0], NOW + 25 * 60 * 60 * 1000)).not.toBeNull();
    // Past a missed run the ring points are newer.
    expect(await oceanGridAt(TIMES[0], NOW + 31 * 60 * 60 * 1000)).toBeNull();
  });

  it("does not save a part over a whole grid it could not read", async () => {
    await refreshOceanGrid(NOW);
    await refreshOceanGrid(NOW);
    const whole = fs.readFileSync(file(), "utf8");
    clearOceanGrid();
    const read = vi.spyOn(fs, "readFileSync").mockImplementation(() => {
      throw Object.assign(new Error("busy"), { code: "EIO" });
    });
    await expect(refreshOceanGrid(NOW)).rejects.toThrow("busy");
    expect(await oceanGridAt(TIMES[0], NOW)).toBeNull();
    read.mockRestore();
    expect(fs.readFileSync(file(), "utf8")).toBe(whole);
    expect(await oceanGridAt(TIMES[0], NOW)).not.toBeNull();
  });

  it("asks for nothing by itself when read, and behind a page on Node for one band at a time, once the forecast's own requests are done", async () => {
    await oceanGridAt(TIMES[0], NOW);
    expect(asked).toHaveLength(0);
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"], now: NOW });
    try {
      let done = () => {};
      const series = withRequestSlot(() => new Promise<void>((resolve) => (done = resolve)));
      refreshOceanGridBehind();
      refreshOceanGridBehind();
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      expect(asked).toHaveLength(0);
      done();
      await series;
      // Their calls count for a minute more.
      await vi.advanceTimersByTimeAsync(39 * 1000);
      expect(asked).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(22 * 1000);
      expect(asked).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(20 * 1000);
      expect(asked).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      expect(asked).toHaveLength(7);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the grid it has when an answer has a hole at one point, and asks again", async () => {
    await refreshOceanGrid(NOW);
    await refreshOceanGrid(NOW);
    const later = NOW + 25 * 60 * 60 * 1000;
    // In the middle, and at one point's end while the others go on.
    for (hole of [0, 1]) {
      expect(await refreshOceanGrid(later)).toBe(0);
      expect(await oceanGridAt(TIMES[1], later)).not.toBeNull();
    }
    hole = null;
    expect(await refreshOceanGrid(later)).toBe(4);
  });

  it("stops asking behind a page when the grid cannot be saved", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"], now: NOW });
    const write = vi.spyOn(fs, "writeFileSync").mockImplementation(() => {
      throw Object.assign(new Error("read-only"), { code: "EROFS" });
    });
    try {
      // Pages opened all through the next half hour.
      for (let minute = 0; minute < 30; minute += 1) {
        refreshOceanGridBehind();
        await vi.advanceTimersByTimeAsync(60 * 1000);
      }
      expect(asked).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(31 * 60 * 1000);
      refreshOceanGridBehind();
      await vi.advanceTimersByTimeAsync(61 * 1000);
      expect(asked).toHaveLength(2);
    } finally {
      write.mockRestore();
      vi.useRealTimers();
    }
  });
});
