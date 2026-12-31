import { describe, expect, it } from "vitest";
import { STRENGTH_KNOTS } from "./route-current";
import { atollsBeside, FLOW_CLASSES, flowClass, gatesOf, stirred } from "./flow-layer";
import { buildFlowRaster, cellAt, KIND_LAND, KIND_SEA } from "./flow-raster";
import { FLOW_KNOTS, type FlowAtoll } from "./flow-wire";

const atoll = (extra: Partial<FlowAtoll>): FlowAtoll => ({ wayId: "1", atollId: "a", lagoon: null, ocean: [], channels: [], walls: [], ...extra });

describe("gatesOf", () => {
  it("runs a slowed wide gap at its site's own speed, or slowed when the site has no arrow", () => {
    const wide = atoll({ gaps: [{ lat: 4, lon: 73.6, widthM: 2500, headingDeg: 270, knots: 1.5, bandKnots: 3, siteIds: ["pass"] }] });
    const [pinned] = gatesOf(wide, new Map([["pass", { lat: 4, lon: 73.6, headingDeg: 270, knots: 1.2 }]]));
    expect(pinned.knots).toBe(1.2);
    expect(pinned.bandKnots).toBeUndefined();
    expect(gatesOf(wide, new Map())[0]).toMatchObject({ knots: 1.5, bandKnots: 3 });
  });

  it("opens every gap at its own flow, and a gap with a catalog site at that site's forecast across the whole gap", () => {
    const gates = gatesOf(
      atoll({
        gaps: [
          { lat: 4, lon: 73.6, widthM: 900, headingDeg: 270, knots: 0.8, siteIds: ["pass"] },
          { lat: 4.05, lon: 73.6, widthM: 300, headingDeg: 90, knots: 0.32, siteIds: [] },
        ],
        channels: [
          { id: "pass", widthM: 200 },
          { id: "lone", widthM: null },
        ],
      }),
      new Map([
        // The pass's pin says strong, ebbing out a little north of east.
        ["pass", { lat: 4.001, lon: 73.601, headingDeg: 80, knots: 1.6 }],
        ["lone", { lat: 3.95, lon: 73.6, headingDeg: 270, knots: 0.8 }],
      ]),
    );
    expect(gates).toHaveLength(3);
    // The gap keeps its place, width and axis; the pin sets the speed and the way it runs.
    expect(gates[0]).toEqual({ lat: 4, lon: 73.6, headingDeg: 90, knots: 1.6, widthKm: 0.9 });
    expect(gates[1]).toEqual({ lat: 4.05, lon: 73.6, headingDeg: 90, knots: 0.32, widthKm: 0.3 });
    // A catalog channel in no gap keeps its own arrow.
    expect(gates[2]).toMatchObject({ lat: 3.95, headingDeg: 270, knots: 0.8, widthKm: 0.4 });
  });
});

it("keeps a solved gap's own water under its site's arrow, turned round when a report says it runs the other way", () => {
  const solved = atoll({ gaps: [{ lat: 4, lon: 73.6, widthM: 900, headingDeg: 270, knots: 3, meanKnots: 0.7, areaM2: 18000, inward: true, siteIds: ["pass"] }] });
  const run = (headingDeg: number) => gatesOf(solved, new Map([["pass", { lat: 4, lon: 73.6, headingDeg, knots: 3 }]]))[0];
  expect(gatesOf(solved, new Map())[0]).toMatchObject({ headingDeg: 270, knots: 0.7, areaM2: 18000, inward: true });
  expect(run(280)).toMatchObject({ headingDeg: 270, knots: 0.7, inward: true });
  expect(run(90)).toMatchObject({ headingDeg: 90, knots: 0.7, areaM2: 18000, inward: false });
});

it("draws a solved gap's core at its site's band where a report has moved that from the solved one", () => {
  const solved = atoll({ gaps: [{ lat: 4, lon: 73.6, widthM: 900, headingDeg: 270, knots: 1.2, meanKnots: 0.39, areaM2: 18000, inward: true, siteIds: ["pass"] }] });
  const gate = (knots: number) => gatesOf(solved, new Map([["pass", { lat: 4, lon: 73.6, headingDeg: 270, knots }]]))[0];
  expect(gate(FLOW_KNOTS.mild).coreKnots).toBeUndefined();
  expect(gate(FLOW_KNOTS.too_strong)).toMatchObject({ knots: 0.39, coreKnots: FLOW_KNOTS.too_strong });
  expect(gate(FLOW_KNOTS.slack)).toMatchObject({ knots: 0.39, coreKnots: FLOW_KNOTS.slack });
});

describe("the look of a speed", () => {
  it("draws every forecast band in its own class's colour, the one the key shows", () => {
    expect(Object.values(FLOW_KNOTS).map(flowClass)).toEqual([0, 1, 2, 3]);
    // The boat route reckons with the same speeds, but for slack.
    expect({ ...STRENGTH_KNOTS, slack: FLOW_KNOTS.slack }).toEqual(FLOW_KNOTS);
    FLOW_CLASSES.forEach(({ from }, index) => expect(flowClass(from)).toBe(index));
  });

  it("glows brighter the faster the water, and never past full", () => {
    let last = 0;
    for (let step = 0; step <= 800; step += 1) {
      const glow = stirred(step / 100);
      expect(glow).toBeGreaterThanOrEqual(last);
      expect(glow).toBeLessThanOrEqual(1);
      last = glow;
    }
    expect(stirred(0)).toBeGreaterThan(0.2);
    expect(stirred(3)).toBeGreaterThan(stirred(1.2) + 0.15);
  });
});

describe("atollsBeside", () => {
  const square = (west: number): [number, number][] => [[3.9, west], [4.1, west], [4.1, west + 0.2], [3.9, west + 0.2], [3.9, west]];
  const bare = (wayId: string): FlowAtoll => ({ wayId, atollId: wayId, lagoon: null, ocean: [], channels: [], walls: [] });
  const other = { ...bare("2"), rim: [{ lat: 4, lon: 73.63, lengthM: 500, depthM: 15, knots: 0.3 }] };
  const shapes = { outline: square(73.4), islands: [], neighbours: [{ wayId: "2", outline: square(73.63) }] };
  const over = (atolls: FlowAtoll[]) => {
    const beside = atollsBeside({ atolls }, "1", shapes.neighbours, new Map());
    const raster = buildFlowRaster(bare("1"), shapes, [], [], [], beside);
    return { beside, kind: raster.kind[cellAt(raster, 4, 73.64)] };
  };

  it("walls off a neighbour in the hour's field, with its openings", () => {
    const { beside, kind } = over([bare("1"), other]);
    expect(beside.rim).toEqual(other.rim);
    expect(kind).toBe(KIND_LAND);
  });

  it("lets the sea run over a neighbour left out this hour, which no raster draws", () => {
    expect(over([bare("1")]).kind).toBe(KIND_SEA);
  });
});
