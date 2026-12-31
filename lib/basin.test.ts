import { describe, expect, it } from "vitest";
import { DISCHARGE, headLoss, openingLengthM, windSetUpM, pressureRound, solveBasin, type BasinOpening, type HeadPlace } from "./basin";
import { onePart, type LagoonParts } from "./lagoon-parts";
import type { MarineHour } from "./types";

/** Four days: a tide of `rangeM` and a steady current toward `towardDeg`, the sea standing `levelM` higher. */
function sea(currentMs: number, towardDeg = 90, levelM = 0, rangeM = 0.8): MarineHour[] {
  return Array.from({ length: 96 }, (_, index) => ({
    time: new Date(Date.UTC(2026, 11, 6, index)).toISOString().slice(0, 16),
    seaLevelM: levelM + (rangeM / 2) * Math.sin((2 * Math.PI * index) / 12.42),
    tideM: (rangeM / 2) * Math.sin((2 * Math.PI * index) / 12.42),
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
    // The pressure differs by 2 velocity heads from side to side, half of it over each opening: C × U.
    expect(west).toBeCloseTo(DISCHARGE * 0.5, 1);
    expect(east).toBeCloseTo(-DISCHARGE * 0.5, 1);
  });

  it("runs on as it did where one place's series ends a day or starts a day apart from its neighbours'", () => {
    // Two places a kilometre apart on the west side, the opening's own sea standing 4 cm higher.
    const near = { ...WEST, lat: 4.01 };
    const own = sea(0.4, 90, 0.04);
    const run = (hours: MarineHour[]) => {
      const ring = [at(WEST, sea(0.4)), at(EAST, sea(0.4))];
      return solveBasin({ areaM2: AREA_M2, ring, places: [at(WEST, hours), at(near, sea(0.4)), at(EAST, sea(0.4))], openings: [opening(WEST, 20000), opening(EAST, 20000)] })!.speedsAt(WEST);
    };
    const whole = run(own);
    for (const cut of [own.slice(0, -24), own.slice(24)]) {
      const speeds = run(cut);
      expect(speeds.size).toBe(whole.size);
      for (const [time, speed] of speeds) expect(Math.abs(speed - whole.get(time)!)).toBeLessThan(0.03);
    }
  });

  it("keeps a side's own head past the end of its series, with no step, however far the other side's reaches", () => {
    // Hardly a tide, the west standing higher, by the same all week or by more each day.
    const flat = sea(0.4, 90, 0, 0.02);
    const run = (west: MarineHour[]) => {
      const ring = [at(WEST, flat), at(EAST, flat)];
      return [...solveBasin({ areaM2: AREA_M2, ring, places: [at(WEST, west), at(EAST, flat)], openings: [opening(WEST, 20000), opening(EAST, 20000)] })!.speedsAt(WEST).values()];
    };
    const steady = sea(0.4, 90, 0.05, 0.02);
    const whole = run(steady);
    run(steady.slice(0, -60)).forEach((speed, index) => expect(Math.abs(speed - whole[index])).toBeLessThan(0.02));
    const rising = flat.map((hour, index) => ({ ...hour, seaLevelM: hour.seaLevelM! + 0.03 * (index / 24) }));
    const most = (speeds: number[]) => Math.max(...speeds.slice(4).map((speed, index) => Math.abs(speed - speeds[index + 3])));
    expect(most(run(rising.slice(0, -40)))).toBeLessThan(most(run(rising)) + 0.01);
  });

  it("starts a side's own head only where its tide is known, so the hours before go back from a whole one", () => {
    // The west's tide runs the same day but higher and lower; its series starts a day after the ring's.
    const run = (west: MarineHour[]) => {
      const ring = [at(WEST, sea(0.4)), at(EAST, sea(0.4))];
      return solveBasin({ areaM2: AREA_M2, ring, places: [at(WEST, west), at(EAST, sea(0.4))], openings: [opening(WEST, 20000), opening(EAST, 20000)] })!.speedsAt(WEST);
    };
    const whole = sea(0.4, 90, 0, 1);
    const speeds = run(whole);
    const cut = run(whole.slice(28));
    for (const [time, speed] of cut) expect(Math.abs(speed - speeds.get(time)!)).toBeLessThan(0.1);
  });

  it("gives a fragment of a series no say in the hours it does not have", () => {
    const run = (extra: HeadPlace[]) => {
      const ring = [at(WEST, sea(0.4)), at(EAST, sea(0.4))];
      return solveBasin({ areaM2: AREA_M2, ring, places: [...ring, ...extra], openings: [opening(WEST, 20000), opening(EAST, 20000)] })!.speedsAt(WEST).get(MID);
    };
    expect(run([at(WEST, sea(0.4, 90, 0.3).slice(-20))])).toBe(run([]));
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
      // A 0.8 m tide rises 0.2 m/h at its fastest, and a lagoon this open follows it closely.
      expect(Math.max(...basin.riseMh.values())).toBeGreaterThan(0.16);
      expect(Math.max(...basin.riseMh.values())).toBeLessThan(0.23);
    }
  });

  it("turns after the level difference does: the water already moving has to be stopped first", () => {
    const turns = (widthM: number) => {
      const openings = [WEST, EAST].map((place) => ({ ...place, areaM2: 60000, widthM }));
      const speeds = [...solve(sea(0, 90, 0, 0.1), sea(0, 90, 0, 0), openings).speedsAt(openings[0])];
      const index = speeds.findIndex(([time, speed], at) => time >= MID && speed > 0 && speeds[at + 1][1] <= 0);
      return index + speeds[index][1] / (speeds[index][1] - speeds[index + 1][1]);
    };
    // A wider opening has more water to stop (openingLengthM), so it turns later.
    expect(openingLengthM(3000)).toBeGreaterThan(openingLengthM(100));
    expect(turns(3000)).toBeGreaterThan(turns(100) + 0.05);
  });

  it("takes the current that pushes from the sea 15 km off where it is given, not from beside the reef", () => {
    const calm = sea(0.1, 90, 0, 0.02);
    const input = { areaM2: AREA_M2, ring: [at(WEST, calm), at(EAST, calm)], places: [at(WEST, calm), at(EAST, calm)], openings: [opening(WEST, 20000), opening(EAST, 20000)] };
    const near = solveBasin(input)!.speedsAt(WEST).get(MID)!;
    const far = solveBasin({ ...input, approach: Array.from({ length: 6 }, () => sea(0.6, 90, 0, 0.02)) })!.speedsAt(WEST).get(MID)!;
    expect(far).toBeGreaterThan(near * 3);
  });

  it("gives an opening with no series of its own its neighbours' head, and one far from all of them the mean", () => {
    const basin = solve(sea(0.5), sea(0.5), [opening(WEST, 9000), opening(EAST, 30000)]);
    const beside = basin.speedsAt({ ...WEST, lat: 4.02 }).get(MID)!;
    expect(beside).toBeCloseTo(basin.speedsAt(WEST).get(MID)!, 6);
    const north = basin.speedsAt({ lat: 4.18, lon: 73.48, pushDeg: 180 }).get(MID)!;
    expect(north).toBeLessThan(basin.speedsAt(WEST).get(MID)!);
    expect(north).toBeGreaterThan(basin.speedsAt(EAST).get(MID)!);
  });

  it("does not step where some of the ring's series end before the others", () => {
    // The west side stands 10 cm higher; its series end a day before the east's.
    const [west, east] = [sea(0.3, 90, 0.1), sea(0.3)];
    const place = { ring: [at(WEST, west), at(WEST, west), at(EAST, east), at(EAST, east)], places: [at(WEST, west), at(EAST, east)] };
    const run = (cut: number) =>
      solveBasin({ areaM2: AREA_M2, ...place, ring: place.ring.map((item, index) => (index < 2 ? { ...item, hours: item.hours.slice(0, 96 - cut) } : item)), openings: [opening(WEST, 20000), opening(EAST, 20000)] })!.speedsAt(EAST);
    const [whole, short] = [run(0), run(24)];
    for (const [time, speed] of short) expect(Math.abs(speed - whole.get(time)!)).toBeLessThan(0.05);
    expect(short.size).toBe(whole.size);
  });

  it("runs out on the lee side and in on the windward one in a still sea, as the wind heaps the lagoon", () => {
    const still = sea(0, 90, 0, 0.02);
    const wind = { hours: still.map(({ time }) => ({ time, speedMs: 10, fromDeg: 270 })), centre: { lat: 4, lon: 73.48 } };
    const place = [at(WEST, still), at(EAST, still)];
    const openings = [opening(WEST, 20000), opening(EAST, 20000)];
    const basin = solveBasin({ areaM2: AREA_M2, ring: place, places: place, openings, wind })!;
    // A west wind, 10 m/s over 45 m: 7 mm up at each end's 20 km from the middle, so √(2g × 7 mm) × C.
    expect(windSetUpM(EAST, wind.hours[0], wind)).toBeCloseTo(0.0069, 3);
    expect(windSetUpM(EAST, wind.hours[0], wind, 90)).toBeCloseTo(0.0069 / 2, 3);
    expect(basin.speedsAt(EAST).get(MID)!).toBeCloseTo(-0.18, 1);
    expect(basin.speedsAt(WEST).get(MID)!).toBeCloseTo(0.18, 1);
    for (const [time, rise] of basin.riseMh) expect(((basin.speedsAt(WEST).get(time)! + basin.speedsAt(EAST).get(time)!) * 20000 * 3600) / AREA_M2).toBeCloseTo(rise, 6);
  });

  it("slows a shallow cut by its bed, and leaves the deep ones it was fitted on alone", () => {
    expect(headLoss(1000, 30)).toBeCloseTo(1 / (2 * 9.81 * DISCHARGE ** 2), 9);
    expect(headLoss(1000, 5)).toBeGreaterThan(1.2 * headLoss(1000, 20));
    const speed = (depthM: number) => {
      const openings = [{ ...opening(WEST, 20000), depthM }, opening(EAST, 20000)];
      const basin = solve(sea(0.8), sea(0.8), openings);
      // Read back without its size, an opening keeps its own.
      const own = basin.speedsAt(WEST);
      for (const [time, rise] of basin.riseMh) expect(((own.get(time)! + basin.speedsAt(EAST).get(time)!) * 20000 * 3600) / AREA_M2).toBeCloseTo(rise, 6);
      return own.get(MID)!;
    };
    expect(Math.abs(speed(4))).toBeLessThan(Math.abs(speed(20)));
  });

  describe("a long lagoon in parts", () => {
    // 140 km from south to north and 28 km wide: 14 parts, an opening at either end.
    const SOUTH = { lat: 5, lon: 73.2, pushDeg: 0 };
    const NORTH = { lat: 6.27, lon: 73.2, pushDeg: 180 };
    const COUNT = 14;
    const area = 28_000 * 140_000;
    const parts: LagoonParts = {
      areasM2: Array.from({ length: COUNT }, () => area / COUNT),
      links: Array.from({ length: COUNT - 1 }, () => ({ lengthM: 10_000, widthM: 28_000, narrowing: 1 })),
      shareAt: ({ lat }) => {
        const at = Math.min(Math.max(((lat - SOUTH.lat) / (NORTH.lat - SOUTH.lat)) * COUNT - 0.5, 0), COUNT - 1);
        const part = Math.min(Math.floor(at), COUNT - 2);
        return [{ part, share: part + 1 - at }, { part: part + 1, share: at - part }];
      },
    };
    const openings = [opening(SOUTH, 400_000), opening(NORTH, 400_000), opening({ ...SOUTH, lat: 5.6 }, 100_000)];
    /** The north's sea `higherM` over the south's, and its tide 0.8 m high or `rangeM`. */
    const run = (higherM: number, cut?: LagoonParts, rangeM?: number) => {
      const places = [at(SOUTH, sea(0)), at(NORTH, sea(0, 90, higherM, rangeM))];
      return solveBasin({ areaM2: area, parts: cut, ring: places, places, openings })!;
    };
    it("still lets in, less what leaves, what lifts it", () => {
      const basin = run(0.06, parts);
      const speeds = openings.map((item) => basin.speedsAt(item));
      for (const [time, rise] of basin.riseMh) {
        const inflow = openings.reduce((sum, item, index) => sum + item.areaM2 * speeds[index].get(time)!, 0);
        expect((inflow * 3600) / area).toBeCloseTo(rise, 6);
      }
    });

    it("does not let a tide higher at one end push water through to the other as if the lagoon had no length", () => {
      // What runs straight through: half the difference between what comes in at one end and at the other.
      const through = (cut?: LagoonParts) => {
        const basin = run(0, cut, 1.1);
        const [south, north] = [basin.speedsAt(SOUTH), basin.speedsAt(NORTH)];
        return Math.max(...[...north].map(([time, speed]) => Math.abs(speed - south.get(time)!) / 2));
      };
      expect(through()).toBeGreaterThan(0.4);
      expect(through(parts)).toBeLessThan(0.6 * through());
    });

    it("runs as one with one part", () => {
      expect([...run(0.06, onePart(area)).speedsAt(NORTH)]).toEqual([...run(0.06).speedsAt(NORTH)]);
    });
  });

  it("is null with no opening, no ring or no series", () => {
    const place = at(WEST, sea(0.5));
    expect(solveBasin({ areaM2: AREA_M2, ring: [place], places: [place], openings: [] })).toBeNull();
    expect(solveBasin({ areaM2: AREA_M2, ring: [], places: [place], openings: [opening(WEST, 100)] })).toBeNull();
    expect(solveBasin({ areaM2: AREA_M2, ring: [at(WEST, [])], places: [at(WEST, [])], openings: [opening(WEST, 100)] })).toBeNull();
  });
});

it("presses most where the current meets the atoll, less behind it, and draws water out where it runs past the sides", () => {
  expect(pressureRound(0)).toBeGreaterThan(pressureRound(180));
  expect(pressureRound(180)).toBeGreaterThan(pressureRound(90));
  expect(pressureRound(90)).toBeLessThan(0);
  expect(pressureRound(-60)).toBeCloseTo(pressureRound(60), 9);
});
