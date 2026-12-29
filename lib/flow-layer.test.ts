import { describe, expect, it } from "vitest";
import { FLOW_CLASSES, FLOW_TONES, flowTone, gatesOf } from "./flow-layer";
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

describe("flowTone", () => {
  it("draws every forecast band in its own class's colour, the one the key shows", () => {
    Object.values(FLOW_KNOTS).forEach((knots, index) => expect(FLOW_TONES[flowTone(knots)]).toBe(FLOW_CLASSES[index]));
  });

  it("never steps back a shade as the water speeds up, and is in the next class's colour by its edge", () => {
    let last = 0;
    for (let step = 0; step <= 500; step += 1) {
      const knots = step / 100;
      const tone = flowTone(knots);
      expect(tone).toBeGreaterThanOrEqual(last);
      expect(tone - last).toBeLessThanOrEqual(1);
      last = tone;
      const nearEdge = FLOW_CLASSES.some(({ from }) => from > 0 && knots < from && from - knots < from * 0.13);
      if (!nearEdge) expect(FLOW_CLASSES).toContain(FLOW_TONES[tone]);
    }
    expect(last).toBe(FLOW_TONES.length - 1);
  });
});
