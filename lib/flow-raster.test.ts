import { describe, expect, it } from "vitest";
import { encodeRing } from "./atlas-overlays";
import {
  buildFlowRaster,
  buildSeaRaster,
  cellAt,
  eddyAt,
  FlowParticles,
  KIND_LAGOON,
  KIND_LAND,
  KIND_SEA,
  landAt,
  rasterAt,
  shoreBetween,
  stopsBetween,
  velocityAt,
  type FlowChannel,
  type FlowRaster,
  type OceanPoint,
} from "./flow-raster";
import { decodeVectors, encodeVectors, FLOW_QUANTUM_KN, nearestWallHour, type FlowAtoll } from "./flow-wire";
import type { RimRing } from "./rim";

// A square atoll about 22 km across round 4°N 73.5°E, with an island in the middle of its south half.
const RIM: RimRing = [
  [3.9, 73.4],
  [3.9, 73.6],
  [4.1, 73.6],
  [4.1, 73.4],
  [3.9, 73.4],
];
const ISLAND: RimRing = [
  [3.94, 73.49],
  [3.94, 73.51],
  [3.96, 73.51],
  [3.96, 73.49],
  [3.94, 73.49],
];

/** A lagoon grid over the outline's box with the same velocity in every cell. */
function uniformLagoon(east: number, north: number): FlowAtoll["lagoon"] {
  const rows = 6;
  const columns = 6;
  const count = rows * columns;
  return {
    south: 3.86,
    west: 73.36,
    stepLat: 0.05,
    stepLon: 0.05,
    rows,
    columns,
    vectors: encodeVectors(Array(count).fill(east), Array(count).fill(north)),
  };
}

function atoll(lagoon: FlowAtoll["lagoon"], ocean: FlowAtoll["ocean"] = []): FlowAtoll {
  return { wayId: "1", atollId: "square", lagoon, ocean, channels: [], walls: [] };
}

const view = { south: 3.8, west: 73.3, north: 4.2, east: 73.7 };

/** A channel in the middle of the east rim, the flood running west into the lagoon. */
const EAST_PASS: FlowChannel = { lat: 4.0, lon: 73.6, headingDeg: 270, knots: 1.6, widthKm: 0.4 };

function speedAt(raster: FlowRaster, lat: number, lon: number): { east: number; north: number } {
  const out = [0, 0];
  expect(velocityAt(raster, lat, lon, out)).toBe(true);
  return { east: out[0], north: out[1] };
}

describe("flow wire", () => {
  it("sends each lagoon cell as two signed bytes, back within half a step", () => {
    const east = [0, 1.23, -2.5, 3.5];
    const north = [-0.01, 0.6, 2.2, -4];
    const back = decodeVectors(encodeVectors(east, north));
    expect(back.east).toHaveLength(4);
    for (let index = 0; index < 3; index += 1) {
      expect(Math.abs(back.east[index] - east[index])).toBeLessThanOrEqual(FLOW_QUANTUM_KN / 2 + 1e-6);
      expect(Math.abs(back.north[index] - north[index])).toBeLessThanOrEqual(FLOW_QUANTUM_KN / 2 + 1e-6);
    }
    // Past the byte's reach it holds at the top, keeping its sign.
    expect(back.east[3]).toBeCloseTo(127 * FLOW_QUANTUM_KN);
    expect(back.north[3]).toBeCloseTo(-127 * FLOW_QUANTUM_KN);
  });

  it("rounds a wall time to the hour the map's pins show", () => {
    expect(nearestWallHour("2026-11-26T18:36")).toBe("2026-11-26T19:00");
    // Half past keeps the earlier hour, as nearestForecastHour does.
    expect(nearestWallHour("2026-11-26T18:30")).toBe("2026-11-26T18:00");
    expect(nearestWallHour("2026-12-31T23:45")).toBe("2027-01-01T00:00");
    expect(nearestWallHour("soon")).toBeNull();
  });
});

describe("buildFlowRaster", () => {
  it("marks the lagoon, the island and the sea, and keeps the lagoon model's heading inside", () => {
    const raster = buildFlowRaster(atoll(uniformLagoon(0.5, 0)), { outline: RIM, islands: [ISLAND] }, []);
    expect(raster.kind[cellAt(raster, 4.05, 73.5)]).toBe(KIND_LAGOON);
    expect(raster.kind[cellAt(raster, 3.95, 73.5)]).toBe(KIND_LAND);
    expect(raster.kind[cellAt(raster, 4.0, 73.65)]).toBe(KIND_SEA);
    const inside = speedAt(raster, 4.05, 73.5);
    expect(inside.east).toBeGreaterThan(0);
    // With no channel running to set it, the model's unitless flow is turned down, not shown at face value.
    expect(inside.east).toBeLessThan(0.5);
    expect(Math.abs(inside.north)).toBeLessThan(1e-6);
    // No ocean points and no sites: the sea is still.
    expect(Math.hypot(...Object.values(speedAt(raster, 4.0, 73.64)))).toBeLessThan(1e-6);
  });

  it("slows the lagoon to what the channels carry: speed × width spread over a half circle", () => {
    // The model says 1 knot everywhere; the one channel carries 1.6 knots through 400 m.
    const raster = buildFlowRaster(atoll(uniformLagoon(-1, 0)), { outline: RIM, islands: [] }, [EAST_PASS]);
    const expected = (1.6 * 0.4) / (Math.PI * 2);
    // Well away from the channel's jet and from the reef.
    const far = speedAt(raster, 3.96, 73.5);
    expect(-far.east).toBeCloseTo(expected, 1);
    expect(-far.east).toBeLessThan(0.2);
  });

  it("sets that scale from the lagoon side of the channel, whatever the model says out at sea", () => {
    // The model's grid runs past the outline; there (east of 73.6) it says 3 knots, inside 1 knot.
    const rows = 6;
    const columns = 6;
    const east = Array.from({ length: rows * columns }, (_, cell) => (cell % columns === 5 ? -3 : -1));
    const lagoon = { ...uniformLagoon(0, 0)!, vectors: encodeVectors(east, Array(rows * columns).fill(0)) };
    const raster = buildFlowRaster(atoll(lagoon), { outline: RIM, islands: [] }, [EAST_PASS]);
    expect(-speedAt(raster, 3.96, 73.5).east).toBeCloseTo((1.6 * 0.4) / (Math.PI * 2), 2);
  });

  it("leaves the lagoon's scale to the running channels, not to reef-flat sills on a mild stream", () => {
    // Two sills on the west rim at a mild gap's reef-flat share (0.8 × 0.4 knots), flooding east.
    const sills = [3.94, 4.06].map((lat) => ({ lat, lon: 73.4, headingDeg: 90, knots: 0.32, widthKm: 0.4 }));
    const alone = buildFlowRaster(atoll(uniformLagoon(-1, 0)), { outline: RIM, islands: [] }, [EAST_PASS]);
    const withSills = buildFlowRaster(atoll(uniformLagoon(-1, 0)), { outline: RIM, islands: [] }, [EAST_PASS, ...sills]);
    // Mid-lagoon, away from every channel's jet and fan.
    expect(speedAt(withSills, 4.0, 73.5).east).toBeCloseTo(speedAt(alone, 4.0, 73.5).east, 3);
  });

  it("does not run the lagoon flow into the reef away from a channel", () => {
    // The model runs east, straight at the east rim, which has no channel.
    const raster = buildFlowRaster(atoll(uniformLagoon(0.5, 0)), { outline: RIM, islands: [] }, []);
    expect(Math.abs(speedAt(raster, 4.05, 73.599).east)).toBeLessThan(0.01);
  });

  it("draws a current running past an incoming channel's mouth in toward it", () => {
    // 0.5 knots north along the east rim, past a channel flooding west.
    const ocean = [
      { lat: 4.0, lon: 73.7, east: 0, north: 0.5 },
      { lat: 3.8, lon: 73.7, east: 0, north: 0.5 },
    ];
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0), ocean), { outline: RIM, islands: [] }, [EAST_PASS]);
    // 0.5 km south of the mouth, just outside: still running north, and now also west, into the pass.
    const below = speedAt(raster, 4.0 - 0.5 / 110.57, 73.603);
    expect(below.north).toBeGreaterThan(0);
    expect(below.east).toBeLessThan(-0.1);
    // Out where the fan has faded, the current runs straight past.
    const away = speedAt(raster, 4.0 - 3 / 110.57, 73.603);
    expect(Math.abs(away.east)).toBeLessThan(0.02);
  });

  it("turns the ocean current to run along the reef next to it, and leaves it as it is far out", () => {
    // 1 knot toward the north-west everywhere round the atoll.
    const knots = 1 / Math.SQRT2;
    const ocean = [
      { lat: 4.0, lon: 73.7, east: -knots, north: knots },
      { lat: 4.0, lon: 73.3, east: -knots, north: knots },
    ];
    const raster = buildFlowRaster(atoll(null, ocean), { outline: RIM, islands: [] }, []);
    // Just off the east rim (a north-south reef) the water runs north along it: no westward part into the reef.
    const near = speedAt(raster, 4.0, 73.602);
    expect(Math.abs(near.east)).toBeLessThan(0.1);
    expect(near.north).toBeGreaterThan(0.7);
    // Five km out the ocean current is untouched.
    const far = speedAt(raster, 4.0, 73.6 + 5 / 111);
    expect(far.east).toBeCloseTo(-knots, 1);
    expect(far.north).toBeCloseTo(knots, 1);
  });

  it("runs a channel's jet along its heading at its band speed, a gate in the reef, wider and slower downstream", () => {
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [] }, [EAST_PASS]);
    const inGap = speedAt(raster, 4.0, 73.6);
    expect(inGap.east).toBeLessThan(-1.2);
    expect(Math.abs(inGap.north)).toBeLessThan(0.2);
    expect(raster.gate[cellAt(raster, 4.0, 73.599)]).toBe(1);
    expect(raster.gate[cellAt(raster, 4.0, 73.601)]).toBe(1);
    // 2 km into the lagoon the plume has spread and slowed.
    const inside = speedAt(raster, 4.0, 73.6 - 2 / 111);
    expect(inside.east).toBeLessThan(0);
    expect(-inside.east).toBeLessThan(-inGap.east);
    // Elsewhere on the rim there is no gate.
    expect(raster.gate[cellAt(raster, 4.05, 73.6)]).toBe(0);
  });

  it("turns a channel's jet off an islet in its own gate cell, so its particles are not stopped there", () => {
    const base = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [] }, [EAST_PASS]);
    const cell = cellAt(base, 4.0, 73.599);
    expect(base.gate[cell]).toBe(1);
    const row = Math.floor(cell / base.columns);
    const column = cell % base.columns;
    // A ~20 m islet in the middle of the cell's west sub-column, second row: one sub-cell.
    const lat = base.south + (row + 1.5 / 4) * base.stepLat;
    const lon = base.west + (column + 0.5 / 4) * base.stepLon;
    const dLat = 0.01 / 110.57;
    const dLon = 0.01 / (111.32 * Math.cos((lat * Math.PI) / 180));
    const islet: RimRing = [
      [lat - dLat, lon - dLon],
      [lat - dLat, lon + dLon],
      [lat + dLat, lon + dLon],
      [lat + dLat, lon - dLon],
      [lat - dLat, lon - dLon],
    ];
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [islet] }, [EAST_PASS]);
    expect(raster.gate[cell]).toBe(1);
    expect(raster.shore?.[cell]).toBe(1 << 4);
    const east = (0.5 / 4 - 0.5) * base.stepLon * 111.32 * Math.cos((4 * Math.PI) / 180);
    const north = (1.5 / 4 - 0.5) * base.stepLat * 110.57;
    const length = Math.hypot(east, north);
    const into = (r: typeof raster) => (r.vEast[cell] * east + r.vNorth[cell] * north) / length;
    expect(into(base)).toBeGreaterThan(0.5);
    expect(into(raster)).toBeLessThan(1e-3);
  });

  it("runs the sea next to the reef at the along-reef model's current, not the lagoon behind it", () => {
    // The ring point on the east rim says 1.6 knots along the reef the "incoming" way: inward (west) turned 90°
    // clockwise, so north there. The ocean is still.
    const reef = [{ lat: 4.05, lon: 73.6, knots: 1.6 }];
    const raster = buildFlowRaster({ ...atoll(uniformLagoon(0, 0)), reef }, { outline: RIM, islands: [] }, []);
    expect(speedAt(raster, 4.05, 73.602).north).toBeGreaterThan(1.2);
    // Round the corner on the north rim it runs on the same way round the atoll: inward (south) turned 90°
    // clockwise is west.
    const north = speedAt(raster, 4.102, 73.5);
    expect(north.east).toBeLessThan(-1);
    expect(Math.abs(north.north)).toBeLessThan(0.2);
    expect(Math.hypot(...Object.values(speedAt(raster, 4.05, 73.59)))).toBeLessThan(0.05);
  });

  it("runs the water at a wall's pin as its own forecast says, against the ring points nearby", () => {
    // The ring point on the east rim says 1.6 knots north along the reef; a wall pin 5 km south of it says 1.6 knots
    // south. At the pin the wall's own way shows; at the ring point the ring's still does.
    const reef = [{ lat: 4.05, lon: 73.6, knots: 1.6 }];
    const wall = { lat: 4.005, lon: 73.602, headingDeg: 180, knots: 1.6 };
    const raster = buildFlowRaster({ ...atoll(uniformLagoon(0, 0)), reef }, { outline: RIM, islands: [] }, [], [], [wall]);
    expect(speedAt(raster, 4.005, 73.603).north).toBeLessThan(-0.9);
    expect(speedAt(raster, 4.05, 73.603).north).toBeGreaterThan(0.5);
    // With no pin the same place runs north with the ring.
    const plain = buildFlowRaster({ ...atoll(uniformLagoon(0, 0)), reef }, { outline: RIM, islands: [] }, []);
    expect(speedAt(plain, 4.005, 73.603).north).toBeGreaterThan(0.9);
    // Behind the reef, in the lagoon, the pin changes nothing.
    expect(speedAt(raster, 4.005, 73.59)).toEqual(speedAt(plain, 4.005, 73.59));
  });

  it("blends its open sea from a neighbouring atoll's ring points too", () => {
    // The atoll's own points run east; a neighbour 40 km west runs north. Midway between, both show.
    const own = ringOf(4.0, 73.5, 14, 1, 0);
    const neighbour = ringOf(4.0, 73.14, 6, 0, 1);
    const alone = buildFlowRaster(atoll(uniformLagoon(0, 0), own), { outline: RIM, islands: [] }, []);
    const shared = buildFlowRaster(atoll(uniformLagoon(0, 0), own), { outline: RIM, islands: [] }, [], [...own, ...neighbour]);
    const west = (raster: FlowRaster) => speedAt(raster, 4.0, 73.4 - 5 / 111);
    expect(west(alone).north).toBeCloseTo(0, 2);
    expect(west(shared).north).toBeGreaterThan(0.1);
    expect(west(shared).east).toBeGreaterThan(0.3);
  });
});

/** A box from (south, west) to (north, east) as an encoded ring. */
function boxRing(south: number, west: number, north: number, east: number): number[] {
  return encodeRing([
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ]);
}

/** A reef top: a box, with any pools in it. */
function reefTop(south: number, west: number, north: number, east: number, ...pools: number[][]): number[][] {
  return [boxRing(south, west, north, east), ...pools];
}

describe("reef tops as the walls", () => {
  // Reef along the east rim, but for 6 km of open water in its middle with no listed channel.
  const reefs = [reefTop(3.9, 73.598, 3.97, 73.602), reefTop(4.03, 73.598, 4.1, 73.602)];

  it("lets the lagoon run out through open water between reefs, never over a reef top", () => {
    const raster = buildFlowRaster(atoll(uniformLagoon(2, 0)), { outline: RIM, islands: [], reefs }, []);
    expect(raster.kind[cellAt(raster, 3.95, 73.6)]).toBe(KIND_LAND);
    expect(raster.kind[cellAt(raster, 4.0, 73.6)]).not.toBe(KIND_LAND);
    const flock = new FlowParticles(400, 4, seeded(17));
    let out = 0;
    for (let step = 0; step < 400; step += 1) {
      const sides = Array.from(flock.lat, (lat, index) => (flock.rasterOf_(index) < 0 ? -1 : raster.kind[cellAt(raster, lat, flock.lon[index])]));
      flock.step(0.05, [raster], view, 0.001, true);
      for (let index = 0; index < flock.count; index += 1) {
        if (flock.rasterOf_(index) < 0) continue;
        const cell = cellAt(raster, flock.lat[index], flock.lon[index]);
        expect(raster.kind[cell]).not.toBe(KIND_LAND);
        if (sides[index] === KIND_LAGOON && raster.kind[cell] === KIND_SEA && flock.filled[index] >= 2) {
          out += 1;
          // Out through the open stretch only.
          expect(flock.lat[index]).toBeGreaterThan(3.96);
          expect(flock.lat[index]).toBeLessThan(4.04);
        }
      }
    }
    expect(out).toBeGreaterThan(0);
  });

  it("keeps a channel's gate open through a reef top along the whole rim", () => {
    const solid = [reefTop(3.9, 73.598, 4.1, 73.602)];
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs: solid }, [EAST_PASS]);
    expect(raster.kind[cellAt(raster, 4.0, 73.6)]).not.toBe(KIND_LAND);
    expect(raster.kind[cellAt(raster, 3.95, 73.6)]).toBe(KIND_LAND);
  });

  it("opens a gap's whole passage through a thick reef flat, on the ebb as on the flood", () => {
    // A reef flat about 670 m thick across the axis of a 400 m gap: the passage runs through all of it.
    const thick = [reefTop(3.9, 73.597, 4.1, 73.603)];
    for (const headingDeg of [270, 90]) {
      const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs: thick }, [{ ...EAST_PASS, headingDeg }]);
      for (const lon of [73.5975, 73.6, 73.6025]) expect(raster.kind[cellAt(raster, 4.0, lon)], `${headingDeg} at ${lon}`).not.toBe(KIND_LAND);
      expect(raster.kind[cellAt(raster, 3.97, 73.6)]).toBe(KIND_LAND);
    }
    // A reef flat 2.2 km thick: still open right through, and the water beyond it is reached.
    const wide = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs: [reefTop(3.9, 73.59, 4.1, 73.61)] }, [EAST_PASS]);
    for (const lon of [73.5905, 73.6, 73.6095]) expect(wide.kind[cellAt(wide, 4.0, lon)], `wide at ${lon}`).not.toBe(KIND_LAND);
  });

  it("takes the water between the outline and the reef behind it for the sea, not the lagoon", () => {
    // The reef stands 330 m inside the east rim, with a narrow cut through it: the strip outside is joined to the lagoon
    // only by the cut's passage. An open lagoon shore (the west rim, no reef) stays lagoon.
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs: [reefTop(3.9, 73.59, 4.1, 73.597)] }, [{ ...EAST_PASS, widthKm: 0.05 }]);
    for (const lat of [3.93, 4.0, 4.07]) expect(raster.kind[cellAt(raster, lat, 73.5989)], `${lat}`).toBe(KIND_SEA);
    expect(raster.kind[cellAt(raster, 4.0, 73.593)]).toBe(KIND_LAGOON);
    expect(raster.kind[cellAt(raster, 4.0, 73.402)]).toBe(KIND_LAGOON);
  });

  it("keeps a tiny atoll's whole lagoon a lagoon, however near the sea all of it is", () => {
    const small: RimRing = [[3.996, 73.496], [3.996, 73.504], [4.004, 73.504], [4.004, 73.496], [3.996, 73.496]];
    const gap: FlowChannel = { ...EAST_PASS, lon: 73.504, widthKm: 0.1 };
    for (const channels of [[], [gap]]) {
      const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: small, islands: [], reefs: [reefTop(3.996, 73.5025, 4.004, 73.504)] }, channels);
      expect(raster.kind[cellAt(raster, 4.0, 73.499)], `${channels.length}`).toBe(KIND_LAGOON);
    }
  });

  it("draws the water into a narrow gap between reef banks, without a solved lagoon too", () => {
    const into = (reefs: number[][][]) => {
      const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs }, [{ ...EAST_PASS, widthKm: 0.3 }]);
      return -speedAt(raster, 4.0, 73.6035).east;
    };
    const free = into([]);
    expect(free).toBeGreaterThan(0.2);
    expect(into([reefTop(3.9, 73.598, 3.9988, 73.6), reefTop(4.0012, 73.598, 4.1, 73.6)])).toBeGreaterThan(0.6 * free);
  });

  it("reads no water from behind a thin reef crest into the water beside it", () => {
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs: [] }, []);
    const left = cellAt(raster, 4.0, 73.5);
    // A crest one sub-cell wide up the left cells' east side: a knot north on the left, a knot south on the right.
    for (let cell = 0; cell < raster.kind.length; cell += 1) {
      const column = cell % raster.columns;
      raster.vEast[cell] = 0;
      raster.vNorth[cell] = column <= left % raster.columns ? 1 : -1;
      if (column === left % raster.columns) raster.shore![cell] = 0x8888;
    }
    const lon = (share: number) => raster.west + ((left % raster.columns) + share) * raster.stepLon;
    const out = [0, 0];
    velocityAt(raster, 4.0, lon(0.7), out);
    expect(out[1]).toBeCloseTo(1);
    velocityAt(raster, 4.0, lon(1.05), out);
    expect(out[1]).toBeCloseTo(-1);
    // Nor round a land cell: one north of the left cell, near that corner.
    raster.kind[left + raster.columns] = KIND_LAND;
    raster.vNorth[left + raster.columns] = 0;
    const row = Math.floor(left / raster.columns);
    velocityAt(raster, raster.south + (row + 0.95) * raster.stepLat, lon(0.7), out);
    expect(out[1]).toBeGreaterThan(0.3);
    expect(out[1] / ((0.8 * 0.55) / (0.8 * 0.55 + 0.8 * 0.45))).toBeCloseTo(1, 2);
  });

  it("leaves a passage its stream where reef covers a corner of its cell, without a solved lagoon too", () => {
    const bank = (south: number) => buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs: [reefTop(3.9, 73.598, south, 73.602)] }, [EAST_PASS]);
    const open = bank(3.95);
    const cell = cellAt(open, 4.0 - open.stepLat, 73.6);
    // Reef up into the lowest quarter of a cell of the gap's, south of its middle.
    const south = open.south + (Math.floor(cell / open.columns) + 0.3) * open.stepLat;
    const beside = bank(south);
    expect(beside.shore![cell]).not.toBe(0);
    expect(Math.hypot(beside.vEast[cell], beside.vNorth[cell])).toBeGreaterThan(0.9 * Math.hypot(open.vEast[cell], open.vNorth[cell]));
  });

  it("carries a gap's passage on past a pool in its reef flat", () => {
    // A reef flat 2.4 km thick with a pool about 330 m long on the gap's axis, just seaward of its point.
    const pooled = [reefTop(3.9, 73.588, 4.1, 73.61, boxRing(3.98, 73.602, 4.02, 73.605))];
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs: pooled }, [EAST_PASS]);
    for (const lon of [73.591, 73.6035, 73.607]) expect(raster.kind[cellAt(raster, 4.0, lon)], `at ${lon}`).not.toBe(KIND_LAND);
  });

  it("feeds particles into a reef-flat gap running on a mild stream, not into slack water", () => {
    const bridgedMild = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [] }, [{ ...EAST_PASS, knots: 0.32 }]);
    const slack = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [] }, [{ ...EAST_PASS, knots: 0.1 }]);
    expect(bridgedMild.jets).toHaveLength(1);
    expect(slack.jets).toHaveLength(0);
  });

  it("keeps a channel 300 m wide between two lagoon reefs open, however it lies on the grid", () => {
    // Furanafushi and Kandu Oiy Giri: whole 200 m cells of reef shut it. Moved by a quarter of a cell at a time.
    for (let shift = 0; shift < 4; shift += 1) {
      const at = 73.5 + shift * 0.00045;
      const pair = [...reefs, reefTop(3.96, at - 0.02, 4.04, at - 0.00135), reefTop(3.96, at + 0.00135, 4.04, at + 0.02)];
      const raster = buildFlowRaster(atoll(uniformLagoon(0, 2)), { outline: RIM, islands: [], reefs: pair }, []);
      for (let lat = 3.965; lat < 4.035; lat += 0.0005) {
        expect(landAt(raster, lat, at), `${lat} ${at}`).toBe(false);
        expect(shoreBetween(raster, lat, at, lat + 0.0005, at), `${lat} ${at}`).toBe(false);
      }
      expect(landAt(raster, 4, at - 0.0025)).toBe(true);
      expect(landAt(raster, 4, at + 0.0025)).toBe(true);
    }
  });

  it("keeps the whole of a wide passage through reef a gate, its fully open cells too", () => {
    // 600 m wide through a reef 2 km thick: 0.9 km in, past half the width, the stream is not turned off the banks.
    const thick = [reefTop(3.9, 73.582, 4.1, 73.602)];
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs: thick }, [{ ...EAST_PASS, widthKm: 0.6 }]);
    const cell = cellAt(raster, 4.0, 73.5915);
    expect(raster.kind[cell]).not.toBe(KIND_LAND);
    expect(raster.shore![cell]).toBe(0);
    expect(raster.gate[cell]).toBe(1);
  });

  it("draws a thin crest across the middle of its cells with water on one side only", () => {
    // A crest some 30 m wide: a cell holds one velocity, so the cut-off strip behind it in the same cell is covered too.
    const crest = [...reefs, reefTop(3.95, 73.5, 4.05, 73.5003)];
    const raster = buildFlowRaster(atoll(uniformLagoon(2, 0)), { outline: RIM, islands: [], reefs: crest }, []);
    for (let lat = 3.96; lat < 4.04; lat += 0.0011) {
      for (let from = 73.4955; from < 73.4995; from += 0.0005) expect(shoreBetween(raster, lat, from, lat, from + 0.005)).toBe(true);
      const cell = cellAt(raster, lat, 73.50015);
      if (raster.kind[cell] === KIND_LAND) continue;
      const sides = [0.125, 0.875].map((part) => landAt(raster, lat, raster.west + ((cell % raster.columns) + part) * raster.stepLon));
      expect(sides).toContain(true);
    }
  });

  it("cuts no passage through a reef inside the lagoon behind a gap that is already open", () => {
    // No reef at the gap itself; an inner reef flat 0.8 km inside, on its axis.
    const inner = [...reefs, reefTop(3.95, 73.592, 4.05, 73.5935)];
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs: inner }, [EAST_PASS]);
    expect(landAt(raster, 4.0, 73.5928)).toBe(true);
  });

  it("leaves the reef beside a gap measured wider than its water standing", () => {
    // Open water from 3.996 to 4.004 N (0.9 km), but the gap listed 2 km wide: the reef either side is its banks.
    const banks = [reefTop(3.9, 73.598, 3.996, 73.602), reefTop(4.004, 73.598, 4.1, 73.602)];
    const wide = { ...EAST_PASS, widthKm: 2 };
    for (const headingDeg of [270, 90]) {
      const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs: banks }, [{ ...wide, headingDeg }]);
      expect(raster.kind[cellAt(raster, 4.0, 73.6)]).not.toBe(KIND_LAND);
      for (const lat of [3.994, 3.992, 4.006, 4.008]) expect(raster.kind[cellAt(raster, lat, 73.6)], `${headingDeg} at ${lat}`).toBe(KIND_LAND);
    }
  });

  it("stops a diagonal step between two reef cells that touch only at their corners", () => {
    // Reef drawn corner to corner: (0,2), (1,1), (2,0) on a 3 × 3 raster; the step (0,1) → (1,2) passes between.
    const kind = new Uint8Array(9).fill(KIND_SEA);
    for (const cell of [2, 4, 6]) kind[cell] = KIND_LAND;
    const raster = { columns: 3, rows: 3, kind, gate: new Uint8Array(9), openRim: true } as unknown as FlowRaster;
    expect(stopsBetween(raster, 1, 5)).toBe(true);
    expect(stopsBetween(raster, 1, 0)).toBe(false);
  });

  it("keeps a pool one cell across as water, never closed as a sliver", () => {
    // A pool about 280 m by 220 m: it holds one or two cell centres, with reef all round them.
    const pooled = [reefTop(3.9, 73.59, 4.1, 73.6, boxRing(3.999, 73.594, 4.001, 73.5965))];
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs: pooled }, []);
    let water = 0;
    for (let lat = 3.998; lat <= 4.002; lat += 0.0005) {
      for (let lon = 73.593; lon <= 73.5975; lon += 0.0005) if (raster.kind[cellAt(raster, lat, lon)] !== KIND_LAND) water += 1;
    }
    expect(water).toBeGreaterThan(0);
  });

  it("leaves a pool inside a reef top as water", () => {
    const pooled = [reefTop(3.9, 73.59, 4.1, 73.6, boxRing(3.98, 73.592, 4.02, 73.598))];
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs: pooled }, []);
    expect(raster.kind[cellAt(raster, 4.0, 73.595)]).not.toBe(KIND_LAND);
    expect(raster.kind[cellAt(raster, 3.95, 73.595)]).toBe(KIND_LAND);
  });

  it("walls the whole outline as before when no reef tops are given", () => {
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [], reefs: [] }, []);
    expect(raster.openRim).toBeFalsy();
  });

  it("lets the ocean run straight in across an open stretch, not turned along the outline", () => {
    // 1 knot west, straight at the east rim; 330 m outside it, 1.3 km along from where the reef ends.
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0), ringOf(4.0, 73.5, 14, -1, 0)), { outline: RIM, islands: [], reefs }, []);
    expect(speedAt(raster, 3.985, 73.603).east).toBeLessThan(-0.93);
    // Off the reef itself it still turns.
    expect(Math.abs(speedAt(raster, 3.93, 73.603).east)).toBeLessThan(0.2);
  });

  it("leaves an open stretch's exchange to its own ring point, not to a gate on the far rim pointing the other way", () => {
    // The east rim floods in at 1.6 knots by its ring point 9 km down the rim; ten gates on the west rim, 22 km off,
    // flood east into the lagoon.
    const flood = { ...atoll(uniformLagoon(0, 0), ringOf(4.0, 73.5, 14, 0, 0)), reef: [{ lat: 3.92, lon: 73.6, knots: 0, across: 1.6 }] };
    const west: FlowChannel[] = Array.from({ length: 10 }, (_, index) => ({ lat: 3.91 + index * 0.02, lon: 73.4, headingDeg: 90, knots: 2.5, widthKm: 0.4 }));
    const raster = buildFlowRaster(flood, { outline: RIM, islands: [], reefs }, west);
    expect(speedAt(raster, 3.995, 73.6025).east).toBeLessThan(-0.4);
  });

  it("does not add the open rim's exchange on top of a gate's own fan next to it", () => {
    // A gap in the open stretch flooding at 1.6 knots, still ocean: 400 m off its edge the fan alone draws the water in
    // (about 0.6 knots), not the fan and the open rim's 0.8 knots on top (about 1 knot).
    const flood = { ...atoll(uniformLagoon(0, 0), ringOf(4.0, 73.5, 14, 0, 0)), reef: [{ lat: 4.0, lon: 73.6, knots: 0, across: 1.6 }] };
    const raster = buildFlowRaster(flood, { outline: RIM, islands: [], reefs }, [{ ...EAST_PASS, knots: 1.6 }]);
    const at = speedAt(raster, 4.004, 73.603);
    expect(Math.hypot(at.east, at.north)).toBeLessThan(0.8);
  });

  it("slides a jet aimed at an island round it instead of running it into the shore", () => {
    // The east pass's flood jet runs west straight at an island 2 km in.
    const island: RimRing = [
      [3.99, 73.575],
      [3.99, 73.58],
      [4.01, 73.58],
      [4.01, 73.575],
      [3.99, 73.575],
    ];
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [island] }, [EAST_PASS]);
    // Right against its east shore nothing runs on into it; the jet still runs a few hundred metres off.
    expect(speedAt(raster, 4.0, 73.5815).east).toBeGreaterThan(-0.15);
    expect(speedAt(raster, 4.0, 73.59).east).toBeLessThan(-0.5);
  });

  it("runs the water across an open stretch out on the ebb, against an ocean running in, as the gaps beside it do", () => {
    // The same 1-knot ocean running west at the east rim, but the ring points say the rim is ebbing at 1.6 knots.
    const ebb = { ...atoll(uniformLagoon(0, 0), ringOf(4.0, 73.5, 14, -1, 0)), reef: [{ lat: 4.0, lon: 73.6, knots: 0, across: -1.6 }] };
    const raster = buildFlowRaster(ebb, { outline: RIM, islands: [], reefs }, []);
    // Right at the open rim, outside and inside, the water heads out (east) at the open rim's share of the band speed.
    expect(speedAt(raster, 3.995, 73.6025).east).toBeGreaterThan(0.4);
    expect(speedAt(raster, 3.995, 73.5975).east).toBeGreaterThan(0.4);
    // Far out at sea the ocean runs on as it was.
    expect(speedAt(raster, 3.995, 73.64).east).toBeLessThan(-0.95);
    // A gap beside the open stretch running in sets the way there over the ring point's ebb.
    const gap: FlowChannel = { lat: 4.0, lon: 73.6, headingDeg: 270, knots: 1.6, widthKm: 0.4 };
    const flooding = buildFlowRaster(ebb, { outline: RIM, islands: [], reefs }, [gap]);
    expect(speedAt(flooding, 4.02, 73.6025).east).toBeLessThan(0);
  });

  it("goes by a slowed wide gap's band speed for the open rim beside it and for whether it runs", () => {
    const still = { ...atoll(uniformLagoon(0.2, 0), ringOf(4.0, 73.5, 14, 0, 0)), reef: [{ lat: 3.92, lon: 73.6, knots: 0, across: 0 }] };
    const gap: FlowChannel = { lat: 4.0, lon: 73.6, headingDeg: 270, knots: 1.2, widthKm: 0.4 };
    const build = (gate: FlowChannel) => buildFlowRaster(still, { outline: RIM, islands: [], reefs }, [gate]);
    const slowed = build({ ...gap, knots: 0.6, bandKnots: 1.2 });
    // 2.2 km up the open rim, out of the gap's own fan: as beside the same gap at full speed.
    expect(speedAt(slowed, 4.02, 73.6025).east).toBeCloseTo(speedAt(build(gap), 4.02, 73.6025).east, 2);
    expect(speedAt(slowed, 4.02, 73.6025).east).toBeLessThan(-0.2);
    // Its own water is at the lower speed, and it still feeds particles below the cut-off.
    expect(speedAt(slowed, 4.0, 73.6).east).toBeGreaterThan(speedAt(build(gap), 4.0, 73.6).east + 0.3);
    expect(build({ ...gap, knots: 0.2, bandKnots: 0.4 }).jets).toHaveLength(1);
    expect(build({ ...gap, knots: 0.2 }).jets).toHaveLength(0);
  });

  it("feeds particles into a solved channel by its core's speed, not by its section's mean", () => {
    const still = atoll(uniformLagoon(0.2, 0), ringOf(4.0, 73.5, 14, 0, 0));
    // A mild channel: 0.2 kn through the whole section, 0.7 in the core divers meet.
    const mild: FlowChannel = { lat: 4.0, lon: 73.6, headingDeg: 270, knots: 0.2, widthKm: 0.4, areaM2: 8000 };
    const jets = (gate: FlowChannel) => buildFlowRaster(still, { outline: RIM, islands: [], reefs }, [gate]).jets;
    expect(jets(mild)).toHaveLength(1);
    expect(jets({ ...mild, knots: 0.05 })).toHaveLength(0);
  });

  it("turns the water along the reef at a wall's pin even where no reef top is mapped", () => {
    // The same open stretch, with a wall pin there running north at 0.8 knots.
    const wall = { lat: 3.985, lon: 73.602, headingDeg: 0, knots: 0.8 };
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0), ringOf(4.0, 73.5, 14, -1, 0)), { outline: RIM, islands: [], reefs }, [], undefined, [wall]);
    const at = speedAt(raster, 3.985, 73.603);
    expect(at.north).toBeGreaterThan(0.5);
    expect(Math.abs(at.east)).toBeLessThan(0.2);
    // 3 km along the open stretch, beyond the pin's reach, the ocean runs straight in again.
    expect(speedAt(raster, 4.012, 73.603).east).toBeLessThan(-0.6);
  });

  it("keeps a wall pin's turn near it when the atoll has no along-reef samples", () => {
    // No ring point along-reef values; the ocean runs north, a pin on the east rim says 1.6 knots south.
    const wall = { lat: 4.0, lon: 73.602, headingDeg: 180, knots: 1.6 };
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0), ringOf(4.0, 73.5, 14, 0, 1)), { outline: RIM, islands: [] }, [], undefined, [wall]);
    expect(speedAt(raster, 4.0, 73.603).north).toBeLessThan(-0.8);
    // Across the atoll, 22 km off, the ocean's own along-reef part.
    expect(speedAt(raster, 4.0, 73.397).north).toBeGreaterThan(0.5);
  });
});

describe("buildSeaRaster", () => {
  it("takes the sea from the ocean model's grid when there is one, between the atolls as beside them", () => {
    const points = [...ringOf(4.0, 73.5, 14, 2, 0), ...ringOf(4.0, 74.3, 14, 2, 0)];
    // A stream running north at 4 knots between them that no ring point feels.
    const columns = 7;
    const sea = {
      south: 3, west: 73.05, stepLat: 0.5, stepLon: 0.25, rows: 4, columns, scale: 2,
      vectors: encodeVectors(Array(4 * columns).fill(0), Array.from({ length: 4 * columns }, (_, cell) => (cell % columns === 3 ? 2 : 0))),
    };
    const out = [0, 0];
    velocityAt(buildSeaRaster(points, [], sea)!, 4.0, 73.925, out);
    expect(out[1]).toBeGreaterThan(3.8);
    const beside = buildFlowRaster(atoll(uniformLagoon(0, 0), points), { outline: RIM, islands: [] }, [], points, [], { sea });
    velocityAt(beside, 4.0, 73.645, out);
    expect(out[0]).toBeCloseTo(0, 1);
  });

  it("fills the sea between two atolls from both sides' ring points", () => {
    const north = ringOf(5.0, 73.5, 10, 1, 0);
    const south = ringOf(4.0, 73.5, 10, -1, 0);
    const sea = buildSeaRaster([...north, ...south])!;
    expect(sea.regional).toBe(true);
    // Beside each atoll its own current; midway, the two cancel.
    expect(speedAt(sea, 5.0, 73.5).east).toBeGreaterThan(0.6);
    expect(speedAt(sea, 4.0, 73.5).east).toBeLessThan(-0.6);
    expect(Math.abs(speedAt(sea, 4.5, 73.5).east)).toBeLessThan(0.1);
    // It reaches past the outermost points.
    expect(sea.south).toBeLessThan(4.0 - 10 / 111 - 0.2);
  });

  it("stops a particle at an island out on the open sea", () => {
    // The sea runs east at 2 knots onto an island 4 km across, with no atoll raster anywhere.
    const island = { south: 4.48, north: 4.52, west: 73.58, east: 73.62 };
    const sea = buildSeaRaster(ringOf(4.5, 73.5, 20, 2, 0), [island])!;
    expect(sea.kind[cellAt(sea, 4.5, 73.6)]).toBe(KIND_LAND);
    expect(sea.kind[cellAt(sea, 4.5, 73.5)]).toBe(KIND_SEA);
    const near = { south: 4.45, west: 73.45, north: 4.55, east: 73.65 };
    const flock = new FlowParticles(300, 4, seeded(9));
    for (let step = 0; step < 300; step += 1) {
      flock.step(0.1, [sea], near, 0.001, true);
      for (let index = 0; index < flock.count; index += 1) {
        if (flock.rasterOf_(index) < 0) continue;
        expect(sea.kind[cellAt(sea, flock.lat[index], flock.lon[index])]).not.toBe(KIND_LAND);
      }
    }
  });

  it("has no raster with no points", () => {
    expect(buildSeaRaster([])).toBeNull();
  });
});

/** Twelve ring points `km` from a centre, all with the same current (knots). */
function ringOf(lat: number, lon: number, km: number, east: number, north: number): OceanPoint[] {
  return Array.from({ length: 12 }, (_, index) => {
    const angle = (index / 12) * 2 * Math.PI;
    return { lat: lat + (km * Math.cos(angle)) / 110.57, lon: lon + (km * Math.sin(angle)) / 111, east, north };
  });
}

/** A fixed sequence, so the particles' random places repeat. */
function seeded(seed = 1): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

describe("FlowParticles", () => {
  const degPerKnotSecond = 0.001;

  it("never takes a particle across the reef away from a gate", () => {
    // The lagoon runs east at 2 knots, straight at the east rim, which has no channel.
    const raster = buildFlowRaster(atoll(uniformLagoon(2, 0)), { outline: RIM, islands: [] }, []);
    const flock = new FlowParticles(300, 4, seeded(7));
    for (let step = 0; step < 400; step += 1) {
      const before = Array.from(flock.lat, (lat, index) => [lat, flock.lon[index]]);
      flock.step(0.05, [raster], view, degPerKnotSecond, true);
      for (let index = 0; index < flock.count; index += 1) {
        const [lat, lon] = before[index];
        // A particle that moved (not one placed afresh) stays on its side.
        if (flock.filled[index] < 2 || lat === 0) continue;
        const from = raster.kind[cellAt(raster, lat, lon)];
        const to = raster.kind[cellAt(raster, flock.lat[index], flock.lon[index])];
        expect(to).toBe(from);
      }
    }
  });

  it("carries particles from the sea into the lagoon through an incoming channel", () => {
    const raster = buildFlowRaster(atoll(uniformLagoon(-0.4, 0)), { outline: RIM, islands: [] }, [EAST_PASS]);
    // Close round the pass, so most new particles are fed into it.
    const near = { south: 3.97, west: 73.55, north: 4.03, east: 73.65 };
    const flock = new FlowParticles(200, 4, seeded(3));
    let crossed = 0;
    for (let step = 0; step < 300; step += 1) {
      const sides = Array.from(flock.lat, (lat, index) => (lat === 0 ? -1 : raster.kind[cellAt(raster, lat, flock.lon[index])]));
      flock.step(0.05, [raster], near, degPerKnotSecond, true);
      for (let index = 0; index < flock.count; index += 1) {
        if (flock.filled[index] < 2) continue;
        if (sides[index] === KIND_SEA && raster.kind[cellAt(raster, flock.lat[index], flock.lon[index])] === KIND_LAGOON) crossed += 1;
      }
    }
    expect(crossed).toBeGreaterThan(20);
  });

  it("carries particles from the open sea onto an atoll's raster and never across its reef", () => {
    // The open sea heads west at 2 knots, straight at the east rim, which has no channel.
    const points = ringOf(4.0, 73.5, 14, -2, 0);
    const sea = buildSeaRaster(points)!;
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0), points), { outline: RIM, islands: [] }, []);
    const rasters = [raster, sea];
    const wide = { south: 3.8, west: 73.3, north: 4.2, east: 73.9 };
    const flock = new FlowParticles(300, 4, seeded(5));
    let handed = 0;
    for (let step = 0; step < 300; step += 1) {
      const before = Array.from({ length: flock.count }, (_, index) => flock.rasterOf_(index));
      const ages = Float32Array.from(flock.age);
      flock.step(0.1, rasters, wide, degPerKnotSecond, true);
      for (let index = 0; index < flock.count; index += 1) {
        // Handed over, not placed anew (a new particle starts its age again).
        if (before[index] !== 1 || flock.rasterOf_(index) !== 0 || flock.age[index] < ages[index]) continue;
        handed += 1;
        // A particle that came from the sea is on the atoll raster's sea, never inside the lagoon.
        expect(raster.kind[cellAt(raster, flock.lat[index], flock.lon[index])]).toBe(KIND_SEA);
      }
    }
    expect(handed).toBeGreaterThan(0);
    for (let index = 0; index < flock.count; index += 1) {
      if (flock.rasterOf_(index) !== 1) continue;
      // On the open sea's raster, never over the atoll's.
      expect(cellAt(raster, flock.lat[index], flock.lon[index])).toBe(-1);
    }
  });

  it("keeps a particle on one atoll's margin off its neighbour's reef, and hands it on to the neighbour's raster", () => {
    // A second square atoll 3 km east of the first, inside the first's sea margin; the sea runs east at 2 knots.
    const shift = 0.23;
    const east: RimRing = RIM.map(([lat, lon]) => [lat, lon + shift]);
    const points = [...ringOf(4.0, 73.5, 14, 2, 0), ...ringOf(4.0, 73.5 + shift, 14, 2, 0)];
    const a = buildFlowRaster(atoll(uniformLagoon(0, 0), points), { outline: RIM, islands: [] }, []);
    const b = buildFlowRaster({ ...atoll(uniformLagoon(0, 0), points), wayId: "2" }, { outline: east, islands: [] }, []);
    const boxes = [RIM, east].map((ring) => ({
      south: Math.min(...ring.map((p) => p[0])),
      north: Math.max(...ring.map((p) => p[0])),
      west: Math.min(...ring.map((p) => p[1])),
      east: Math.max(...ring.map((p) => p[1])),
    }));
    const sea = buildSeaRaster(points, boxes)!;
    const rasters = [a, b, sea];
    // The strip between them, where the first's margin reaches the neighbour's reef, and the sea south of both, where
    // the first's margin ends on the neighbour's.
    const strip = { south: 3.86, west: 73.6, north: 4.05, east: 73.68 };
    const flock = new FlowParticles(300, 4, seeded(13));
    let handed = 0;
    for (let step = 0; step < 300; step += 1) {
      const before = Array.from({ length: flock.count }, (_, index) => flock.rasterOf_(index));
      const ages = Float32Array.from(flock.age);
      flock.step(0.1, rasters, strip, 0.001, true);
      for (let index = 0; index < flock.count; index += 1) {
        if (flock.rasterOf_(index) === 0) {
          const cell = cellAt(b, flock.lat[index], flock.lon[index]);
          if (cell >= 0) expect(b.kind[cell]).toBe(KIND_SEA);
        }
        if (before[index] === 0 && flock.rasterOf_(index) === 1 && flock.age[index] >= ages[index]) handed += 1;
      }
    }
    expect(handed).toBeGreaterThan(0);
  });

  it("places no particle on the sub-cells of a neighbour's reef where its cell is sea", () => {
    // Each atoll's reef on the other's side reaches a little way into its cells: water to the other's raster.
    const shift = 0.23;
    const east: RimRing = RIM.map(([lat, lon]) => [lat, lon + shift]);
    const points = [...ringOf(4.0, 73.5, 14, 2, 0), ...ringOf(4.0, 73.5 + shift, 14, 2, 0)];
    const a = buildFlowRaster(atoll(uniformLagoon(0, 0), points), { outline: RIM, islands: [], reefs: [reefTop(3.9, 73.598, 4.1, 73.6029)] }, []);
    const b = buildFlowRaster({ ...atoll(uniformLagoon(0, 0), points), wayId: "2" }, { outline: east, islands: [], reefs: [reefTop(3.9, 73.6271, 4.1, 73.632)] }, []);
    let reef = 0;
    for (const rasters of [[a, b], [b, a]]) {
      for (let lat = 3.92; lat < 4.08; lat += 0.0013) {
        for (let lon = 73.595; lon < 73.635; lon += 0.0004) {
          const at = rasterAt(rasters, lat, lon);
          if (at >= 0) expect(landAt(rasters[at], lat, lon)).toBe(false);
          if (landAt(a, lat, lon) && a.kind[cellAt(a, lat, lon)] === KIND_SEA) {
            reef += 1;
            expect(at, `${lat},${lon}`).toBe(-1);
          }
        }
      }
    }
    expect(reef).toBeGreaterThan(0);
  });

  it("never steps a particle over a thin reef top, however long its step", () => {
    // A reef crest about 110 m thick across the lagoon, 2 km in from the east rim, with the lagoon running east at it
    // (0.6 knots once scaled to the channels); each step is about 6 cells.
    const thin = [reefTop(3.9, 73.5795, 4.1, 73.5805)];
    const raster = buildFlowRaster(atoll(uniformLagoon(2, 0)), { outline: RIM, islands: [], reefs: thin }, []);
    const flock = new FlowParticles(300, 4, seeded(21));
    for (let step = 0; step < 200; step += 1) {
      const before = Float64Array.from(flock.lon);
      flock.step(0.05, [raster], view, 0.3, true);
      for (let index = 0; index < flock.count; index += 1) {
        if (flock.rasterOf_(index) < 0 || flock.filled[index] < 2) continue;
        expect(before[index] < 73.579 && flock.lon[index] > 73.581).toBe(false);
      }
    }
  });

  it("draws the sea between two atolls from the nearer one's raster, whichever comes first", () => {
    // The neighbour 3 km east; each raster's sea runs a different way, so which one a particle is on shows.
    const shift = 0.23;
    const east: RimRing = RIM.map(([lat, lon]) => [lat, lon + shift]);
    const a = buildFlowRaster(atoll(uniformLagoon(0, 0), ringOf(4.0, 73.5, 14, 0, 1)), { outline: RIM, islands: [] }, []);
    const b = buildFlowRaster({ ...atoll(uniformLagoon(0, 0), ringOf(4.0, 73.5 + shift, 14, 0, -1)), wayId: "2" }, { outline: east, islands: [] }, []);
    const strip = { south: 3.95, west: 73.6, north: 4.05, east: 73.63 };
    const middle = 73.615;
    for (const order of [
      [a, b],
      [b, a],
    ]) {
      const flock = new FlowParticles(200, 4, seeded(29));
      for (let step = 0; step < 40; step += 1) flock.step(0.05, order, strip, 0.0005, true);
      let checked = 0;
      for (let index = 0; index < flock.count; index += 1) {
        const at = flock.rasterOf_(index);
        if (at < 0 || Math.abs(flock.lon[index] - middle) < 0.006) continue;
        expect(order[at] === (flock.lon[index] < middle ? a : b)).toBe(true);
        checked += 1;
      }
      expect(checked).toBeGreaterThan(50);
    }
  });

  it("keeps the water by a small atoll on its raster though a big atoll's box reaches deeper there", () => {
    // A big triangular atoll whose box runs far past its long diagonal side, and a small square one in that corner of
    // the box, 40 km from the big one's reef: near the small one's reef its own raster draws the water.
    const big: RimRing = [
      [3.5, 73.0],
      [4.5, 73.0],
      [3.5, 74.0],
      [3.5, 73.0],
    ];
    const small: RimRing = [
      [4.3, 73.85],
      [4.3, 73.89],
      [4.34, 73.89],
      [4.34, 73.85],
      [4.3, 73.85],
    ];
    const a = buildFlowRaster(atoll(uniformLagoon(0, 0), ringOf(4.0, 73.5, 60, 0, 1)), { outline: big, islands: [] }, []);
    const b = buildFlowRaster({ ...atoll(uniformLagoon(0, 0), ringOf(4.32, 73.87, 5, 0, -1)), wayId: "2" }, { outline: small, islands: [] }, []);
    const strip = { south: 4.27, west: 73.82, north: 4.37, east: 73.92 };
    for (const order of [
      [a, b],
      [b, a],
    ]) {
      const flock = new FlowParticles(300, 4, seeded(31));
      for (let step = 0; step < 40; step += 1) flock.step(0.05, order, strip, 0.0005, true);
      let checked = 0;
      for (let index = 0; index < flock.count; index += 1) {
        const at = flock.rasterOf_(index);
        if (at < 0) continue;
        const cell = cellAt(b, flock.lat[index], flock.lon[index]);
        if (cell < 0 || b.kind[cell] !== KIND_SEA || b.edge![cell] > 20) continue;
        expect(order[at]).toBe(b);
        checked += 1;
      }
      expect(checked).toBeGreaterThan(50);
    }
  });

  it.each([false, true])("hands a particle from one atoll's margin into its neighbour's lagoon across an open rim (drawn as a wall there: %s)", (walled) => {
    // The neighbour 3 km east has reef tops only at its far east side, so its west rim is open water.
    const shift = 0.23;
    const east: RimRing = RIM.map(([lat, lon]) => [lat, lon + shift]);
    const points = [...ringOf(4.0, 73.5, 14, 2, 0), ...ringOf(4.0, 73.5 + shift, 14, 2, 0)];
    const a = buildFlowRaster(atoll(uniformLagoon(0, 0), points), { outline: RIM, islands: [] }, [], points, [], walled ? { outlines: [east] } : {});
    const b = buildFlowRaster(
      { ...atoll(uniformLagoon(0, 0), points), wayId: "2" },
      { outline: east, islands: [], reefs: [reefTop(3.9, 73.828, 4.1, 73.832)] },
      [],
    );
    const strip = { south: 3.95, west: 73.6, north: 4.05, east: 73.68 };
    const flock = new FlowParticles(300, 4, seeded(23));
    // Each particle's life since it was last on a's raster: it may pass onto b's sea first (b is nearer there).
    const fromA = new Array<boolean>(flock.count).fill(false);
    let handed = 0;
    for (let step = 0; step < 300; step += 1) {
      const ages = Float32Array.from(flock.age);
      flock.step(0.1, [a, b], strip, 0.003, true);
      for (let index = 0; index < flock.count; index += 1) {
        if (flock.age[index] < ages[index]) fromA[index] = false;
        if (flock.rasterOf_(index) === 0) fromA[index] = true;
        if (!fromA[index] || flock.rasterOf_(index) !== 1) continue;
        if (b.kind[cellAt(b, flock.lat[index], flock.lon[index])] === KIND_LAGOON) handed += 1;
      }
    }
    expect(handed).toBeGreaterThan(0);
  });

  it.each([true, false])("lets no long step over the atoll's own reef into its neighbour's lagoon (reef tops drawn: %s)", (tops) => {
    const shift = 0.23;
    const east: RimRing = RIM.map(([lat, lon]) => [lat, lon + shift]);
    const points = [...ringOf(4.0, 73.5, 14, 2, 0), ...ringOf(4.0, 73.5 + shift, 14, 2, 0)];
    // Reef all down this atoll's east side; the neighbour's west side is open.
    const a = buildFlowRaster(atoll(uniformLagoon(2, 0), points), { outline: RIM, islands: [], ...(tops ? { reefs: [reefTop(3.8, 73.594, 4.2, 73.6)] } : {}) }, [], points, [], { outlines: [east] });
    const b = buildFlowRaster(
      { ...atoll(uniformLagoon(0, 0), points), wayId: "2" },
      { outline: east, islands: [], reefs: [reefTop(3.9, 73.828, 4.1, 73.832)] },
      [],
    );
    const inside = { south: 3.95, west: 73.55, north: 4.05, east: 73.59 };
    const flock = new FlowParticles(300, 4, seeded(23));
    // Steps of some 6 km, as a new flock at low zoom takes.
    let handed = 0;
    for (let step = 0; step < 60; step += 1) {
      const before = Array.from({ length: flock.count }, (_, index) => flock.rasterOf_(index));
      const ages = Float32Array.from(flock.age);
      flock.step(0.12, [a, b], inside, 0.7, true);
      for (let index = 0; index < flock.count; index += 1) if (before[index] === 0 && flock.age[index] > ages[index] && flock.rasterOf_(index) === 1) handed += 1;
    }
    expect(handed).toBe(0);
  });

  it("feeds each running gate by its width, whatever named it", () => {
    // A 200 m gap and a 1.8 km gap on the east rim, both flooding at the same speed.
    const narrow = { ...EAST_PASS, lat: 3.95, widthKm: 0.2 };
    const wide = { ...EAST_PASS, lat: 4.05, widthKm: 1.8 };
    const raster = buildFlowRaster(atoll(uniformLagoon(0, 0)), { outline: RIM, islands: [] }, [narrow, wide]);
    const flock = new FlowParticles(4000, 4, seeded(29));
    flock.step(0.05, [raster], view, 0.001, false);
    const near = (gate: FlowChannel) =>
      Array.from(flock.lat).filter((lat, index) => Math.abs(lat - gate.lat) < 0.012 && flock.lon[index] > 73.6 && flock.lon[index] < 73.615).length;
    expect(near(wide)).toBeGreaterThan(3 * near(narrow));
  });

  it("lays particles more evenly over the view when asked to", () => {
    const raster = buildFlowRaster(atoll(uniformLagoon(0.1, 0)), { outline: RIM, islands: [] }, []);
    const inside = { south: 3.93, west: 73.43, north: 4.07, east: 73.57 };
    /** Squares of the view with no particle, of as many squares as there are particles. */
    const empty = (even: boolean) => {
      const flock = new FlowParticles(400, 4, seeded(17), { even });
      for (let step = 0; step < 40; step += 1) flock.step(0.05, [raster], inside, degPerKnotSecond, true);
      const taken = new Set<string>();
      for (let index = 0; index < flock.count; index += 1) {
        taken.add([Math.floor((flock.lat[index] - inside.south) / 0.007), Math.floor((flock.lon[index] - inside.west) / 0.007)].join());
      }
      return 400 - taken.size;
    };
    expect(empty(true)).toBeLessThan(empty(false) / 2);
  });

  it("lets the water wander on eddies that never turn it back and leave it heading where the field says", () => {
    const push = [0, 0];
    let east = 0;
    let north = 0;
    let most = 0;
    let samples = 0;
    for (let x = 0; x < 60; x += 0.7) {
      for (let y = 0; y < 60; y += 0.7) {
        eddyAt(x, y, 3, push);
        east += push[0];
        north += push[1];
        most = Math.max(most, Math.hypot(push[0], push[1]));
        samples += 1;
      }
    }
    expect(most).toBeLessThanOrEqual(1);
    expect(most).toBeGreaterThan(0.4);
    expect(Math.hypot(east, north) / samples).toBeLessThan(0.05);

    // The open sea heads west; every particle does, and together they keep its line.
    const sea = buildSeaRaster(ringOf(4.0, 73.5, 14, -1, 0))!;
    const wide = { south: 3.8, west: 73.3, north: 4.2, east: 73.9 };
    const flock = new FlowParticles(300, 4, seeded(37), { even: true, eddies: true });
    let west = 0;
    let across = 0;
    for (let step = 0; step < 200; step += 1) {
      const before = [Float64Array.from(flock.lat), Float64Array.from(flock.lon), Float32Array.from(flock.age)];
      flock.step(0.05, [sea], wide, degPerKnotSecond, true);
      for (let index = 0; index < flock.count; index += 1) {
        if (flock.age[index] <= before[2][index] || flock.rasterOf_(index) < 0 || flock.speed[index] === 0) continue;
        expect(flock.lon[index]).toBeLessThan(before[1][index]);
        west += before[1][index] - flock.lon[index];
        across += flock.lat[index] - before[0][index];
      }
    }
    expect(Math.abs(across) / west).toBeLessThan(0.08);
  });

  it("keeps the water's speed at every point of a trail, also once a reef has stopped the particle", () => {
    const raster = buildFlowRaster(atoll(uniformLagoon(2, 0)), { outline: RIM, islands: [] }, []);
    const flock = new FlowParticles(200, 6, seeded(41), { even: true });
    let stopped = 0;
    for (let step = 0; step < 200; step += 1) {
      flock.step(0.05, [raster], view, degPerKnotSecond * 4, true);
      for (let index = 0; index < flock.count; index += 1) {
        if (flock.rasterOf_(index) < 0 || flock.water[index] < 0) continue;
        if (flock.speed[index] === 0 && flock.water[index] > 0) stopped += 1;
        for (let back = 0; back < flock.filled[index]; back += 1) {
          const at = index * flock.trail + ((flock.head[index] - back + flock.trail) % flock.trail);
          const { east, north } = speedAt(raster, flock.trailLat[at], flock.trailLon[at]);
          // The speed was read a step before the point was reached, 0.05 s of travel away.
          expect(Math.abs(flock.trailSpeed[at] - Math.hypot(east, north))).toBeLessThan(0.25);
        }
      }
    }
    expect(stopped).toBeGreaterThan(0);
  });

  it("goes on where it is when its raster moves in the list, and starts anew when it is gone", () => {
    const raster = buildFlowRaster(atoll(uniformLagoon(0.1, 0)), { outline: RIM, islands: [] }, []);
    const flock = new FlowParticles(50, 4, seeded(19), { even: true });
    flock.step(0.05, [raster], view, degPerKnotSecond, true);
    const lat = Float64Array.from(flock.lat);
    flock.rebase([1]);
    expect(Array.from({ length: 50 }, (_, index) => flock.rasterOf_(index)).every((at) => at === 1)).toBe(true);
    expect(flock.lat).toEqual(lat);
    flock.rebase([0, -1]);
    expect(Array.from({ length: 50 }, (_, index) => flock.rasterOf_(index)).every((at) => at === -1)).toBe(true);
  });

  it("never places a particle on an island", () => {
    const raster = buildFlowRaster(atoll(uniformLagoon(0.3, 0.3)), { outline: RIM, islands: [ISLAND] }, []);
    const flock = new FlowParticles(500, 3, seeded(11));
    for (let step = 0; step < 50; step += 1) {
      flock.step(0.05, [raster], view, degPerKnotSecond, true);
      for (let index = 0; index < flock.count; index += 1) {
        const cell = cellAt(raster, flock.lat[index], flock.lon[index]);
        if (cell >= 0) expect(raster.kind[cell]).not.toBe(KIND_LAND);
      }
    }
  });
  it("never draws water over an islet smaller than a cell", () => {
    // An islet about 90 m across, off any cell centre: no cell is land, yet particles must stop at its shore.
    const islet: RimRing = [
      [4.0302, 73.4502],
      [4.0302, 73.451],
      [4.031, 73.451],
      [4.031, 73.4502],
      [4.0302, 73.4502],
    ];
    const raster = buildFlowRaster(atoll(uniformLagoon(0.6, 0.2)), { outline: RIM, islands: [ISLAND, islet] }, []);
    expect(landAt(raster, 4.0306, 73.4506)).toBe(true);
    expect(landAt(raster, 4.0306, 73.4525)).toBe(false);
    const inside = (ring: RimRing, lat: number, lon: number) => {
      let hit = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [la1, lo1] = ring[i];
        const [la2, lo2] = ring[j];
        if (la1 > lat !== la2 > lat && lon < lo1 + ((lo2 - lo1) * (lat - la1)) / (la2 - la1)) hit = !hit;
      }
      return hit;
    };
    // Land is found to the shore's sub-cell (~50 m): a point 30 m inside the shore is land on the raster.
    const grownIn = (ring: RimRing, km: number): RimRing => {
      const [south, west] = ring[0];
      const [north, east] = ring[2];
      const dLat = km / 110.57;
      const dLon = km / (111.32 * Math.cos((4 * Math.PI) / 180));
      return [
        [south + dLat, west + dLon],
        [south + dLat, east - dLon],
        [north - dLat, east - dLon],
        [north - dLat, west + dLon],
        [south + dLat, west + dLon],
      ];
    };
    const core = [grownIn(islet, 0.03)];
    const view = { south: 4.025, west: 73.445, north: 4.036, east: 73.457 };
    const flock = new FlowParticles(400, 3, seeded(5));
    for (let step = 0; step < 200; step += 1) {
      flock.step(0.05, [raster], view, 0.0004, true);
      for (let index = 0; index < flock.count; index += 1) {
        if (flock.rasterOf_(index) < 0) continue;
        for (const ring of core) expect(inside(ring, flock.lat[index], flock.lon[index])).toBe(false);
      }
    }
    // Zoomed out, a step of ~150 m straight over the islet (water at both ends) still meets it.
    expect(landAt(raster, 4.0306, 73.4496) || landAt(raster, 4.0306, 73.4516)).toBe(false);
    expect(shoreBetween(raster, 4.0306, 73.4496, 4.0306, 73.4516)).toBe(true);
    expect(shoreBetween(raster, 4.0296, 73.4496, 4.0296, 73.4516)).toBe(false);
    // The water slides round the islet rather than through it: right against its west side little runs on east.
    expect(speedAt(raster, 4.0306, 73.4497).east).toBeLessThan(0.3);
  });

  it("keeps water out of an islet's sub-cells even where it seeds no land, and where they lie on opposite sides", () => {
    const base = buildFlowRaster(atoll(uniformLagoon(0.6, 0.2)), { outline: RIM, islands: [] }, []);
    const row = Math.floor((4.03 - base.south) / base.stepLat);
    const column = Math.floor((73.45 - base.west) / base.stepLon);
    const cell = row * base.columns + column;
    // A ~20 m square islet in the middle of one sub-cell (column, row of the 4 x 4), so it covers that sub-cell only.
    const islet = (subColumn: number, subRow: number): RimRing => {
      const lat = base.south + (row + (subRow + 0.5) / 4) * base.stepLat;
      const lon = base.west + (column + (subColumn + 0.5) / 4) * base.stepLon;
      const dLat = 0.01 / 110.57;
      const dLon = 0.01 / (111.32 * Math.cos((lat * Math.PI) / 180));
      return [
        [lat - dLat, lon - dLon],
        [lat - dLat, lon + dLon],
        [lat + dLat, lon + dLon],
        [lat + dLat, lon - dLon],
        [lat - dLat, lon - dLon],
      ];
    };
    const flowInto = (islands: RimRing[], east: number, north: number) => {
      const raster = buildFlowRaster(atoll(uniformLagoon(0.6, 0.2)), { outline: RIM, islands }, []);
      return raster.vEast[cell] * east + raster.vNorth[cell] * north;
    };
    expect(base.vEast[cell]).toBeGreaterThan(0.05);
    // The only island in the atoll, one sub-cell on the east side: under SHORE_SEED_BITS, so no cell is seeded land.
    const alone = buildFlowRaster(atoll(uniformLagoon(0.6, 0.2)), { outline: RIM, islands: [islet(3, 1)] }, []);
    expect(alone.shore?.[cell]).toBe(1 << (1 * 4 + 3));
    const towardSub = (subColumn: number, subRow: number) => {
      const east = ((subColumn + 0.5) / 4 - 0.5) * base.stepLon * 111.32 * Math.cos((4.03 * Math.PI) / 180);
      const north = ((subRow + 0.5) / 4 - 0.5) * base.stepLat * 110.57;
      const length = Math.hypot(east, north);
      return [east / length, north / length] as const;
    };
    expect(flowInto([islet(3, 1)], ...towardSub(3, 1))).toBeLessThan(1e-3);
    // Two opposite corners, south-west and north-east: their middle is the cell's own, yet the flow toward the
    // north-east one is still taken away.
    expect(flowInto([islet(0, 0), islet(3, 3)], ...towardSub(3, 3))).toBeLessThan(1e-3);
    expect(flowInto([], ...towardSub(3, 3))).toBeGreaterThan(0.05);
  });
});
