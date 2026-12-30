import { describe, expect, it } from "vitest";
import { ringSamples, type AtollRing } from "./atoll-ring";
import { gapFlows, reefFlows, wideGapShare } from "./flow-gaps";
import { channelForPin, readChannels } from "./channels";
import { SECTION_TO_CORE } from "./flow-balance";
import { OPEN_RIM_SHARE } from "./flow-raster";
import { FLOW_KNOTS } from "./flow-wire";
import { flowClass } from "./flow-layer";
import { CHANNEL_BANDS_MS, channelStrength } from "./forecast";
import type { RimRing } from "./rim";
import { readCatalog } from "./store";
import { STRENGTHS, type HourForecast, type MarineHour } from "./types";

// A square atoll about 22 km across round 4°N 73.5°E.
const RIM: RimRing = [
  [3.9, 73.4],
  [3.9, 73.6],
  [4.1, 73.6],
  [4.1, 73.4],
  [3.9, 73.4],
];

/** Four days of hours: a semi-diurnal tide and a steady current heading `currentDeg` at `currentMs`. */
function week(currentDeg: number, currentMs: number): MarineHour[] {
  return Array.from({ length: 96 }, (_, index) => {
    const day = 1 + Math.floor(index / 24);
    return {
      time: `2026-09-0${day}T${String(index % 24).padStart(2, "0")}:00`,
      seaLevelM: 0.4 * Math.sin((2 * Math.PI * index) / 12.42),
      currentVelocityMs: currentMs,
      currentDirectionDeg: currentDeg,
    };
  });
}

function ring(series: MarineHour[]): AtollRing {
  const samples = ringSamples(RIM);
  return { samples, series: samples.map(() => series), level: [] };
}


describe("gapFlows", () => {
  const channel = channelForPin(readCatalog().sites.find((site) => site.id === "helengeli-thila")!)!;
  const hours = [
    { time: "t1", direction: "incoming", strength: "strong" },
    { time: "t2", direction: "outgoing", strength: "mild" },
  ] as HourForecast[];
  const run = (time: string, widthM = 400) =>
    gapFlows([{ channel: { ...channel, gapWidthM: widthM }, inwardDeg: 230, hours }], readCatalog().sites, time);

  it("runs each channel by its own forecast, in along its inward bearing and out along it, with its dive sites listed", () => {
    expect(run("t1")[0]).toMatchObject({ headingDeg: 230, knots: 3, widthM: 400 });
    expect(run("t2")[0]).toMatchObject({ headingDeg: 50, knots: 1.2 });
    expect(run("t1")[0].siteIds).toContain("helengeli-thila");
    for (const id of run("t1")[0].siteIds) {
      expect(channelForPin(readCatalog().sites.find((site) => site.id === id)!)?.id).toBe(channel.id);
    }
    expect(run("t3")).toEqual([]);
  });

  it("runs a very wide channel at open water's share of its band, and keeps the band's speed beside it", () => {
    const knots = (widthM: number) => run("t1", widthM)[0].knots;
    expect([knots(1500), knots(2000), knots(2500), knots(4500)]).toEqual([3, 2.25, 1.5, 1.5]);
    expect([run("t1", 1500)[0].bandKnots, run("t1", 4500)[0].bandKnots]).toEqual([undefined, 3]);
    expect(wideGapShare(0)).toBe(1);
  });

  it("runs a channel of a solved lagoon at its own speed and section, whatever its band or width", () => {
    const solved = (speedMs: number) =>
      gapFlows([{ channel: { ...channel, gapWidthM: 4000, widthM: 500 }, inwardDeg: 230, hours, speedMs, depthM: 30 }], [], "t1")[0];
    // Apps from before read `knots`: the band's speed, less for the width, as ever.
    expect(solved(0.5)).toMatchObject({ headingDeg: 230, knots: 1.5, bandKnots: 3, meanKnots: 0.97, areaM2: 15000, inward: true });
    expect(solved(-0.5)).toMatchObject({ headingDeg: 50, meanKnots: 0.97, areaM2: 15000, inward: false });
    // Its core draws in the class of the band its pins show, on either side of each band's edge.
    for (const edge of Object.values(CHANNEL_BANDS_MS)) {
      for (const speed of [edge * 0.96, edge * 1.04]) expect(flowClass(SECTION_TO_CORE * solved(speed).meanKnots!)).toBe(STRENGTHS.indexOf(channelStrength(speed)));
    }
  });

  it("keeps a solved channel on the map while its own series is still on the way, and leaves one with neither out", () => {
    const pending = { channel, inwardDeg: 230, hours: [] };
    expect(gapFlows([{ ...pending, speedMs: -0.5, depthM: 30 }], [], "t1")[0]).toMatchObject({ headingDeg: 50, knots: expect.any(Number), meanKnots: 0.97, inward: false });
    expect(gapFlows([pending], [], "t1")).toEqual([]);
  });

  it("lists every catalog channel site in one channel at most", () => {
    const all = readChannels().map((item) => ({ channel: item, inwardDeg: 0, hours }));
    const ids = gapFlows(all, readCatalog().sites, "t1").flatMap((gap) => gap.siteIds);
    expect(ids.length).toBeGreaterThan(100);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("reefFlows", () => {
  it("takes the water crossing the open rim from the solved lagoon, else from the tide there", () => {
    const basin = { riseMh: new Map(), speedsAt: () => new Map([["2026-09-02T10:00", -0.25]]) };
    const across = (solved: typeof basin | null) => reefFlows(ring(week(0, 0)), "2026-09-02T10:00", true, solved).map((point) => point.across!);
    // Half a knot out, over the share of this the map runs open rim at (OPEN_RIM_SHARE).
    for (const knots of across(basin)) expect(knots * OPEN_RIM_SHARE).toBeCloseTo(-0.49, 1);
    for (const knots of across(null)) expect(Object.values(FLOW_KNOTS)).toContain(Math.abs(knots));
  });

  it("signs each ring point's along-reef current by which way round the atoll it runs", () => {
    // A steady 1 m/s current heading north: on the east rim that is the inward normal (west) turned clockwise.
    const north = reefFlows(ring(week(0, 1)), "2026-09-02T10:00");
    const south = reefFlows(ring(week(180, 1)), "2026-09-02T10:00");
    const samples = ringSamples(RIM);
    const eastIndex = samples.findIndex((sample) => sample.on.lon > 73.599 && Math.abs(sample.on.lat - 4) < 0.06);
    expect(eastIndex).toBeGreaterThanOrEqual(0);
    const east = (list: typeof north) => list.find((point) => point.lat === Math.round(samples[eastIndex].on.lat * 1e5) / 1e5)!;
    expect(east(north).knots).toBeGreaterThan(0);
    expect(east(south).knots).toBeLessThan(0);
  });
});
