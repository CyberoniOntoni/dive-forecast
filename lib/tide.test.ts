import { describe, expect, it } from "vitest";
import {
  constituentSpeed,
  fitTide,
  gridReference,
  LONG_PERIOD,
  predictTide,
  tideConstantsAt,
  tideResiduals,
  type TideConstants,
  type TideTable,
} from "./tide";

const HOUR_MS = 60 * 60 * 1000;
const START = Date.UTC(2026, 9, 1);
const hourly = (count: number, from = START) => Array.from({ length: count }, (_, k) => from + k * HOUR_MS);

describe("tide constituents", () => {
  it("runs each main constituent at its textbook speed", () => {
    // Degrees per hour (Schureman / IHO).
    expect(constituentSpeed("M2")).toBeCloseTo(28.9841042, 5);
    expect(constituentSpeed("S2")).toBeCloseTo(30, 6);
    expect(constituentSpeed("N2")).toBeCloseTo(28.4397295, 5);
    expect(constituentSpeed("K1")).toBeCloseTo(15.0410686, 5);
    expect(constituentSpeed("O1")).toBeCloseTo(13.9430356, 5);
    expect(constituentSpeed("M4")).toBeCloseTo(57.9682084, 5);
  });

  it("carries each species across the chain by its own main line", () => {
    expect(gridReference("M2")).toBe("M2");
    expect(gridReference("N2")).toBe("M2");
    expect(gridReference("K2")).toBe("S2");
    expect(gridReference("K1")).toBe("K1");
    expect(gridReference("P1")).toBe("K1");
    expect(gridReference("Q1")).toBe("O1");
    expect(gridReference("MS4")).toBe("M4");
    expect(gridReference("M3")).toBeNull();
  });
});

describe("tide fit", () => {
  it("recovers the constants a tide was made from", () => {
    const truth: TideConstants = {
      names: ["M2", "S2", "N2", "K1", "O1"],
      amplitudeM: [0.23, 0.1, 0.045, 0.09, 0.05],
      phaseDeg: [226, 271, 210, 166, 150],
    };
    const times = hourly(24 * 60);
    const levels = predictTide(truth, times).map((level, k) => level + 0.4 + 0.004 * Math.sin(k));
    const fit = fitTide(times, levels, truth.names);
    expect(fit.meanM).toBeCloseTo(0.4, 3);
    truth.names.forEach((name, index) => {
      expect(fit.amplitudeM[index], name).toBeCloseTo(truth.amplitudeM[index], 3);
      const off = ((fit.phaseDeg[index] - truth.phaseDeg[index] + 540) % 360) - 180;
      expect(Math.abs(off), name).toBeLessThan(1);
    });
  });

  it("ignores a few wild readings", () => {
    const truth: TideConstants = { names: ["M2", "K1"], amplitudeM: [0.25, 0.1], phaseDeg: [200, 150] };
    const times = hourly(24 * 40);
    const levels = predictTide(truth, times);
    for (const k of [17, 400, 777]) levels[k] += 3;
    const fit = fitTide(times, levels, truth.names);
    expect(fit.amplitudeM[0]).toBeCloseTo(0.25, 3);
    expect(fit.amplitudeM[1]).toBeCloseTo(0.1, 3);
  });
});

describe("tide residuals", () => {
  const constants: TideConstants = {
    names: ["M2", "S2", "K1", "O1", "M4"],
    amplitudeM: [0.23, 0.1, 0.09, 0.05, 0.01],
    phaseDeg: [226, 271, 166, 150, 40],
  };

  it("is the tide less its 25-hour mean, the same on the hourly fast path as worked out directly", () => {
    const times = hourly(24 * 7, START + HOUR_MS / 2);
    const fast = tideResiduals(constants, times);
    // Off the hourly grid (one instant moved a minute) every instant is worked out directly.
    const direct = tideResiduals(constants, [...times, times[0] + 60_000]).slice(0, times.length);
    // The fast path takes the nodal factors once for the week, so they differ by a fraction of a millimetre.
    fast.forEach((value, k) => expect(Math.abs(value - direct[k])).toBeLessThan(0.0005));
    // And directly is what it says: the level less the mean of the 25 hourly levels around it.
    const k = 50;
    const window = Array.from({ length: 25 }, (_, j) => times[k] + (j - 12) * HOUR_MS);
    const levels = predictTide(constants, window);
    expect(direct[k]).toBeCloseTo(levels[12] - levels.reduce((sum, level) => sum + level, 0) / 25, 9);
  });

  it("takes fresh nodal factors every 10 days over a long span, with no step where they change", () => {
    const withPerigee: TideConstants = { names: ["M2", "K1", "M1", "L2"], amplitudeM: [0.23, 0.09, 0.004, 0.01], phaseDeg: [226, 166, 30, 200] };
    const times = hourly(24 * 99);
    const long = tideResiduals(withPerigee, times);
    // Each 10-day piece is what that piece gives alone.
    const piece = times.slice(24 * 30, 24 * 40);
    expect(long.slice(24 * 30, 24 * 40)).toEqual(tideResiduals(withPerigee, piece));
    // And worked out directly (nodal factors at each instant) the whole span is within a fraction of a millimetre.
    const direct = tideResiduals(withPerigee, [...times, times[0] + 60_000]).slice(0, times.length);
    long.forEach((value, k) => expect(Math.abs(value - direct[k])).toBeLessThan(0.0005));
  });
});

describe("tide constants across the chain", () => {
  const gauge = (name: string, lat: number, lon: number, m2: [number, number]) => ({
    id: 0,
    name,
    lat,
    lon,
    from: "",
    to: "",
    samples: 0,
    rmsM: 0,
    amplitudeM: [m2[0], 0.05, 0.02],
    phaseDeg: [m2[1], 150, 0],
  });
  // The ocean model's M2: 0.2 m everywhere, 30° later per degree of longitude east, and 10° later per degree north.
  const lats = [0, 2, 4, 6];
  const lons = [72, 73, 74];
  const table: TideTable = {
    constituents: ["M2", "K1", "Mm"],
    gauges: [gauge("south", 1, 73, [0.25, 250]), gauge("north", 5, 73, [0.3, 200])],
    grid: {
      from: "",
      to: "",
      lats,
      lons,
      refs: ["M2", "K1"],
      amplitudeM: [lats.map(() => lons.map(() => 0.2)), lats.map(() => lons.map(() => 0.1))],
      phaseDeg: [lats.map((lat) => lons.map((lon) => 180 + 30 * (lon - 72) + 10 * lat)), lats.map(() => lons.map(() => 140))],
    },
  };

  it("gives a gauge its own constants and leaves the long-period ones out", () => {
    const at = tideConstantsAt(table, 5, 73);
    expect(at.names).toEqual(["M2", "K1"]);
    expect(LONG_PERIOD.has("Mm")).toBe(true);
    expect(at.amplitudeM[0]).toBeCloseTo(0.3, 9);
    expect(at.phaseDeg[0]).toBeCloseTo(200, 6);
    expect(at.amplitudeM[1]).toBeCloseTo(0.05, 9);
    expect(at.phaseDeg[1]).toBeCloseTo(150, 6);
  });

  it("moves a gauge's tide east by the ocean model's change in phase", () => {
    const east = tideConstantsAt(table, 5, 74);
    expect(east.phaseDeg[0]).toBeCloseTo(230, 6);
    expect(east.amplitudeM[0]).toBeCloseTo(0.3, 9);
  });

  it("blends the two gauges either side by latitude, and takes the nearest past the ends", () => {
    const between = tideConstantsAt(table, 3, 73);
    // Each gauge carried to 3°N (south +20°, north -20°), then an even blend.
    const south = { re: 0.25 * Math.cos((270 * Math.PI) / 180), im: 0.25 * Math.sin((270 * Math.PI) / 180) };
    const north = { re: 0.3 * Math.cos((180 * Math.PI) / 180), im: 0.3 * Math.sin((180 * Math.PI) / 180) };
    const re = (south.re + north.re) / 2;
    const im = (south.im + north.im) / 2;
    expect(between.amplitudeM[0]).toBeCloseTo(Math.hypot(re, im), 9);
    expect(between.phaseDeg[0]).toBeCloseTo((((Math.atan2(im, re) * 180) / Math.PI) % 360 + 360) % 360, 6);
    const beyond = tideConstantsAt(table, 6, 73);
    expect(beyond.phaseDeg[0]).toBeCloseTo(210, 6);
  });
});
