import { describe, expect, it } from "vitest";
import { openingSpeed, solveBasin, type BasinOpening, type HeadPlace } from "./basin";
import type { MarineHour } from "./types";

/** Four days: a tide of `rangeM` and a steady current toward `towardDeg`, the sea standing `levelM` higher. */
function sea(currentMs: number, towardDeg = 90, levelM = 0, rangeM = 0.8): MarineHour[] {
  return Array.from({ length: 96 }, (_, index) => ({
    time: new Date(Date.UTC(2026, 11, 6, index)).toISOString().slice(0, 16),
    seaLevelM: levelM + (rangeM / 2) * Math.sin((2 * Math.PI * index) / 12.42),
    currentVelocityMs: currentMs,
    currentDirectionDeg: towardDeg,
  }));
}

// A round atoll 40 km across: an opening on the west side, which faces east, and one on the east side.
const WEST = { lat: 4, lon: 73.3, pushDeg: 90 };
const EAST = { lat: 4, lon: 73.66, pushDeg: 270 };
const AREA_M2 = 1.2e9;
const at = (place: typeof WEST, hours: MarineHour[]): HeadPlace => ({ ...place, hours });
const opening = (place: typeof WEST, areaM2: number): BasinOpening => ({ ...place, areaM2 });
const MID = "2026-12-08T00:00";

const solve = (west: MarineHour[], east: MarineHour[], openings: BasinOpening[]) =>
  solveBasin({ areaM2: AREA_M2, ring: [at(WEST, west), at(EAST, east)], places: [at(WEST, west), at(EAST, east)], openings })!;

describe("solveBasin", () => {
  it("lets in, less what leaves, exactly what the tide lifts the lagoon by at every hour", () => {
    const openings = [opening(WEST, 9000), opening(EAST, 30000)];
    const basin = solve(sea(0.5), sea(0.5), openings);
    const speeds = openings.map((item) => basin.speedsAt(item));
    expect(basin.riseMh.size).toBeGreaterThan(60);
    expect(Math.max(...basin.riseMh.values())).toBeGreaterThan(0.15);
    for (const [time, rise] of basin.riseMh) {
      const inflow = openings.reduce((sum, item, index) => sum + item.areaM2 * speeds[index].get(time)!, 0);
      expect((inflow * 3600) / AREA_M2).toBeCloseTo(rise, 6);
    }
  });

  it("runs in on the side the current meets and out on the other, over a tide too small to turn either", () => {
    const calm = 0.02;
    const basin = solve(sea(0.5, 90, 0, calm), sea(0.5, 90, 0, calm), [opening(WEST, 20000), opening(EAST, 20000)]);
    const [west, east] = [basin.speedsAt(WEST).get(MID)!, basin.speedsAt(EAST).get(MID)!];
    expect(west).toBeGreaterThan(0.3);
    expect(east).toBeLessThan(-0.3);
    expect(west).toBeCloseTo(-east, 1);
  });

  it("fills and empties through every opening together in a still sea", () => {
    const basin = solve(sea(0), sea(0), [opening(WEST, 20000), opening(EAST, 20000)]);
    for (const [time, rise] of basin.riseMh) {
      if (Math.abs(rise) < 0.02) continue;
      expect(Math.sign(basin.speedsAt(WEST).get(time)!)).toBe(Math.sign(rise));
      expect(basin.speedsAt(EAST).get(time)!).toBeCloseTo(basin.speedsAt(WEST).get(time)!, 6);
    }
  });

  it("runs from the side where the sea stands higher, with no current at all", () => {
    const basin = solve(sea(0, 90, 0.02), sea(0, 90, 0), [opening(WEST, 40000), opening(EAST, 40000)]);
    const mean = (place: typeof WEST) => [...basin.speedsAt(place).values()].reduce((sum, speed) => sum + speed, 0);
    expect(mean(WEST)).toBeGreaterThan(0);
    expect(mean(EAST)).toBeLessThan(0);
  });

  it("carries the whole tide through a lagoon's only opening, whatever current runs at it", () => {
    for (const current of [0, 1]) {
      const basin = solve(sea(current), sea(current), [opening(EAST, 60000)]);
      for (const [time, rise] of basin.riseMh) expect(basin.speedsAt(EAST).get(time)!).toBeCloseTo((rise * AREA_M2) / 3600 / 60000, 5);
    }
  });

  it("gives an opening with no series of its own its neighbours' head, and one far from all of them the mean", () => {
    const basin = solve(sea(0.5), sea(0.5), [opening(WEST, 9000), opening(EAST, 30000)]);
    const beside = basin.speedsAt({ ...WEST, lat: 4.02 }).get(MID)!;
    expect(beside).toBeCloseTo(basin.speedsAt(WEST).get(MID)!, 6);
    const north = basin.speedsAt({ lat: 4.18, lon: 73.48, pushDeg: 180 }).get(MID)!;
    expect(north).toBeLessThan(basin.speedsAt(WEST).get(MID)!);
    expect(north).toBeGreaterThan(basin.speedsAt(EAST).get(MID)!);
  });

  it("is null with no opening, no ring or no series", () => {
    const place = at(WEST, sea(0.5));
    expect(solveBasin({ areaM2: AREA_M2, ring: [place], places: [place], openings: [] })).toBeNull();
    expect(solveBasin({ areaM2: AREA_M2, ring: [], places: [place], openings: [opening(WEST, 100)] })).toBeNull();
    expect(solveBasin({ areaM2: AREA_M2, ring: [at(WEST, [])], places: [at(WEST, [])], openings: [opening(WEST, 100)] })).toBeNull();
  });
});

it("drives an opening as fast as its level difference does, either way", () => {
  // √(2 × 9.81 × 0.05) × 0.8
  expect(openingSpeed(0.05)).toBeCloseTo(0.792, 3);
  expect(openingSpeed(-0.05)).toBeCloseTo(-0.792, 3);
  expect(openingSpeed(0)).toBeCloseTo(0);
});
