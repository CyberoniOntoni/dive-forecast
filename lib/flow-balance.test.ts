import { describe, expect, it } from "vitest";
import { encodeRing } from "./atlas-overlays";
import { buildFlowRaster, KIND_LAGOON, KIND_LAND, KIND_SEA, type FlowChannel, type FlowRaster } from "./flow-raster";
import { encodeVectors, type FlowAtoll, type FlowRim } from "./flow-wire";
import type { RimRing } from "./rim";

// A square atoll about 22 km across round 4°N 73.5°E, reef all round but for its openings.
const RIM: RimRing = [
  [3.9, 73.4],
  [3.9, 73.6],
  [4.1, 73.6],
  [4.1, 73.4],
  [3.9, 73.4],
];
const KNOTS_PER_MS = 1.94384;

const lagoon = {
  south: 3.86,
  west: 73.36,
  stepLat: 0.05,
  stepLon: 0.05,
  rows: 6,
  columns: 6,
  vectors: encodeVectors(Array(36).fill(0.2), Array(36).fill(0.1)),
};
const ocean = [3.88, 4.12].flatMap((lat) => [73.38, 73.62].map((lon) => ({ lat, lon, east: 0.6, north: 0.2 })));
const atoll = (rim?: FlowRim[]): FlowAtoll => ({ wayId: "1", atollId: "square", lagoon, ocean, channels: [], walls: [], ...(rim ? { rim } : {}) });

/** A west pass running in and an east pass running out, 800 m wide and 30 m deep. */
const pass = (lon: number, inward: boolean, knots: number): FlowChannel => ({ lat: 4, lon, headingDeg: 90, knots, widthKm: 0.8, areaM2: 24000, inward });
const IN = pass(73.4, true, 1);
const OUT = pass(73.6, false, 1);
const build = (channels: FlowChannel[], rim: FlowRim[] = []) => buildFlowRaster(atoll(rim), { outline: RIM, islands: [] }, channels);

const at = (raster: FlowRaster, lat: number, lon: number) =>
  Math.floor((lat - raster.south) / raster.stepLat) * raster.columns + Math.floor((lon - raster.west) / raster.stepLon);
/** The water crossing the lagoon eastward at a longitude, over its 40 m, m³/s. */
function eastward(raster: FlowRaster, lon: number): number {
  const side = raster.stepLat * 110570;
  let sum = 0;
  for (let lat = 3.9 + raster.stepLat / 2; lat < 4.1; lat += raster.stepLat) {
    const cell = at(raster, lat, lon);
    if (raster.kind[cell] === KIND_LAGOON) sum += (raster.vEast[cell] / KNOTS_PER_MS) * 40 * side;
  }
  return sum;
}

describe("balanceFlow", () => {
  it("carries what comes in at one pass right across the lagoon and out at the other", () => {
    const raster = build([IN, OUT]);
    const through = 24000 / KNOTS_PER_MS;
    for (const lon of [73.45, 73.5, 73.55]) expect(eastward(raster, lon) / through).toBeCloseTo(1, 1);
  });

  it("still lets its water across at an opening whose middle lies off the outline, or whose sides all lie nearer a neighbour", () => {
    // A narrow pass a kilometre outside the reef, and one inside the wide stretch of open rim beside it.
    const off = build([{ ...IN, lon: 73.39, widthKm: 0.2 }, OUT]);
    expect(eastward(off, 73.5) / (24000 / KNOTS_PER_MS)).toBeCloseTo(1, 1);
    // Three narrow cuts within one cell side of each other share it.
    const third = { ...IN, widthKm: 0.1, areaM2: 8000 };
    const cuts = build([third, { ...third, lat: 4.0003 }, { ...third, lat: 3.9997 }, OUT]);
    expect(eastward(cuts, 73.5) / (24000 / KNOTS_PER_MS)).toBeCloseTo(1, 1);
    const still = [{ lat: 4, lon: 73.4, lengthM: 3000, depthM: 15, knots: 0 }];
    const hidden = build([{ ...IN, widthKm: 0.2 }, OUT], still);
    expect(eastward(hidden, 73.5) / (24000 / KNOTS_PER_MS)).toBeCloseTo(1, 1);
  });

  it("spreads a pass's water over the whole lagoon where only the tide takes it up", () => {
    // Half of the lagoon lies east of the middle, so half of what comes in on the west side crosses it.
    const raster = build([IN]);
    expect(eastward(raster, 73.5) / (24000 / KNOTS_PER_MS)).toBeCloseTo(0.5, 1);
    expect(eastward(raster, 73.55) / (24000 / KNOTS_PER_MS)).toBeCloseTo(0.25, 1);
  });

  it("lets water in along an open stretch of the rim as through a pass", () => {
    const rim = [{ lat: 4.05, lon: 73.4, lengthM: 2000, depthM: 12, knots: 1 }];
    expect(eastward(build([OUT], rim), 73.5) / (24000 / KNOTS_PER_MS)).toBeCloseTo(1, 1);
  });

  it("runs each pass its own way, whatever was drawn there", () => {
    const raster = build([IN, OUT]);
    const swapped = build([{ ...IN, inward: false }, { ...OUT, inward: true }]);
    for (const lon of [73.4, 73.6]) {
      expect(raster.vEast[at(raster, 4, lon)]).toBeGreaterThan(0.3);
      expect(swapped.vEast[at(swapped, 4, lon)]).toBeLessThan(-0.3);
    }
  });

  it("keeps land still, no cell past the map's top speed, and the sea at the edge as the open sea beyond draws it", () => {
    const plain = buildFlowRaster(atoll(), { outline: RIM, islands: [] }, [IN, OUT]);
    const raster = build([{ ...IN, areaM2: 200000 }, { ...OUT, areaM2: 200000 }]);
    raster.kind.forEach((kind, cell) => {
      const speed = Math.hypot(raster.vEast[cell], raster.vNorth[cell]);
      if (kind === KIND_LAND) expect(speed).toBe(0);
      expect(speed).toBeLessThanOrEqual(4.001);
    });
    const corner = raster.columns + 1;
    expect(raster.kind[corner]).toBe(KIND_SEA);
    expect(Math.hypot(raster.vEast[corner] - plain.vEast[corner], raster.vNorth[corner] - plain.vNorth[corner])).toBeLessThan(0.1);
  });

  it("leaves a raster no opening reaches as it was", () => {
    const far = [{ ...IN, lat: 9 }];
    const plain = buildFlowRaster(atoll(), { outline: RIM, islands: [] }, far);
    const raster = build(far);
    const cell = at(raster, 4, 73.7 - 0.02);
    expect(raster.vEast[cell]).toBeCloseTo(plain.vEast[cell], 6);
  });
});

describe("closed circles beside the channels", () => {
  /** The places water runs round and round: the flow's heading turns full circle round a block of four cells of one kind, spinning more than it stretches. */
  function circles(raster: FlowRaster): number {
    const { rows, columns, kind, vEast, vNorth } = raster;
    const heading = (cell: number) => Math.atan2(vNorth[cell], vEast[cell]);
    const turn = (from: number, to: number) => {
      const d = heading(to) - heading(from);
      return d > Math.PI ? d - 2 * Math.PI : d <= -Math.PI ? d + 2 * Math.PI : d;
    };
    let count = 0;
    for (let row = 0; row + 1 < rows; row += 1) {
      for (let column = 0; column + 1 < columns; column += 1) {
        const a = row * columns + column;
        const [b, c, d] = [a + 1, a + columns + 1, a + columns];
        if (kind[a] === KIND_LAND || [b, c, d].some((cell) => kind[cell] !== kind[a])) continue;
        if (Math.round((turn(a, b) + turn(b, c) + turn(c, d) + turn(d, a)) / (2 * Math.PI)) !== 1) continue;
        const [ex, nx, ey, ny] = [vEast[b] - vEast[a], vNorth[b] - vNorth[a], vEast[d] - vEast[a], vNorth[d] - vNorth[a]];
        if (ex * ny - ey * nx > ((ex + ny) / 2) ** 2) count += 1;
      }
    }
    return count;
  }
  const still = ocean.map((point) => ({ ...point, east: 0, north: 0 }));
  const calm = { ...lagoon, vectors: encodeVectors(Array(36).fill(0), Array(36).fill(0)) };

  it("sends a shallow pass's water away without running it back in a circle", () => {
    // 10 m deep into a lagoon taken as 40: a jet at the pass's own speed would carry four times its water.
    const shallow = { areaM2: 8000 };
    const raster = buildFlowRaster({ ...atoll([]), ocean: still, lagoon: calm }, { outline: RIM, islands: [] }, [{ ...IN, ...shallow }, { ...OUT, ...shallow }]);
    expect(circles(raster)).toBe(0);
  });

  it("sends all of a very wide channel's water off in the jet it draws narrower", () => {
    // 4 km wide and 20 m deep, drawn 2 km wide: the water of 40 m, all the lagoon's depth, so it is not slowed.
    const wide = { widthKm: 4, areaM2: 80000 };
    const same = { widthKm: 2, areaM2: 80000 };
    const far = (width: typeof wide) => {
      const raster = buildFlowRaster({ ...atoll([]), ocean: still, lagoon: calm }, { outline: RIM, islands: [] }, [{ ...IN, ...width }, { ...OUT, ...width }]);
      return raster.vEast[at(raster, 4, 73.412)];
    };
    expect(far(wide) / far(same)).toBeGreaterThan(0.85);
  });

  it("does not draw a shallow pass's outflow turning back where the sea already runs away from the reef", () => {
    const east = ocean.map((point) => ({ ...point, east: 0.6, north: 0 }));
    const shallow = { knots: 0.6, areaM2: 8000 };
    const raster = buildFlowRaster({ ...atoll([]), ocean: east, lagoon: calm }, { outline: RIM, islands: [] }, [{ ...IN, ...shallow }, { ...OUT, ...shallow }]);
    for (let lon = 73.602; lon < 73.63; lon += 0.002) expect(raster.vEast[at(raster, 4, lon)]).toBeGreaterThan(0);
  });

  it("does not run the ring points' along-reef current against the sea, but follows a wall site's own forecast", () => {
    // The ring points say south along the east reef; the sea runs north.
    const north = ocean.map((point) => ({ ...point, east: 0, north: 0.6 }));
    const reef = [3.95, 4, 4.05].map((lat) => ({ lat, lon: 73.6, knots: 1.5 }));
    const wall = { lat: 3.95, lon: 73.6, headingDeg: 180, knots: 3 };
    const [ring, back] = [1, -1].map((way) => ({ ...atoll([]), ocean: north, reef: reef.map((point) => ({ ...point, knots: way * point.knots })) }));
    const off = (raster: FlowRaster, lat: number) => raster.vNorth[at(raster, lat, 73.605)];
    for (const field of [ring, back]) expect(off(buildFlowRaster(field, { outline: RIM, islands: [] }, [IN, OUT]), 3.95)).toBeGreaterThan(0.2);
    expect(off(buildFlowRaster(ring, { outline: RIM, islands: [] }, [IN, OUT], undefined, [wall]), 3.95)).toBeLessThan(-0.5);
  });
});

describe("islands across the lagoon", () => {
  it("lose hardly any of the water that gathers into the gap between them", () => {
    const bar = (south: number, north: number) => [encodeRing([[73.498, south], [73.502, south], [73.502, north], [73.498, north], [73.498, south]])];
    const raster = buildFlowRaster(atoll([]), { outline: RIM, islands: [], reefs: [bar(3.89, 3.995), bar(4.005, 4.11)] }, [IN, OUT]);
    const through = (lon: number) => {
      const column = Math.floor((lon - raster.west) / raster.stepLon);
      let sum = 0;
      for (let row = 0; row < raster.rows; row += 1) {
        const lat = raster.south + row * raster.stepLat;
        if (lat > 3.9 && lat < 4.1) sum += raster.vEast[row * raster.columns + column];
      }
      return sum;
    };
    for (let lon = 73.48; lon < 73.52; lon += raster.stepLon) expect(through(lon)).toBeGreaterThan(through(73.47) * 0.88);
  });
});

describe("the atoll's own mouths", () => {
  it("carry the balanced water, the reef beside them or not", () => {
    // A mile of open rim on the slant between two reef tops: the water beside the reef is not turned off it.
    const slant: RimRing = [[3.9, 73.4], [3.9, 73.6], [4.02, 73.6], [4.1, 73.52], [4.1, 73.4], [3.9, 73.4]];
    const top = (lat: number, lon: number) => [encodeRing([[lon - 0.006, lat - 0.006], [lon + 0.006, lat - 0.006], [lon + 0.006, lat + 0.006], [lon - 0.006, lat + 0.006], [lon - 0.006, lat - 0.006]])];
    const stretch = { lat: 4.06, lon: 73.56, lengthM: 800, depthM: 15, knots: -1 };
    const raster = buildFlowRaster(atoll([stretch]), { outline: slant, islands: [], reefs: [top(4.07, 73.55), top(4.05, 73.57)] }, [IN]);
    const crossing = [...raster.mouth!.keys()].filter((cell) => raster.mouth![cell] && raster.west + (cell % raster.columns) * raster.stepLon > 73.5);
    expect(crossing.length).toBeGreaterThan(3);
    // Out is north-east: no cell of the mouth has lost either part of it.
    for (const cell of crossing) expect(Math.min(raster.vEast[cell], raster.vNorth[cell])).toBeGreaterThan(0.05);
  });
});

describe("a mouth on the slant", () => {
  it("runs straight through, not along the steps of the grid", () => {
    // The north side falls 7.7 km over 22: a pass in the middle of it runs out 19° east of north, across steps of the
    // grid whose east sides, taken for as much as they are long, turned it by another 11°.
    const slant: RimRing = [[3.9, 73.4], [3.9, 73.6], [4.03, 73.6], [4.1, 73.4], [3.9, 73.4]];
    const out: FlowChannel = { lat: 4.065, lon: 73.5, headingDeg: 19.2, knots: 1, widthKm: 1.2, areaM2: 36000, inward: false };
    const still = ocean.map((point) => ({ ...point, east: 0, north: 0 }));
    const raster = buildFlowRaster({ ...atoll([]), lagoon: null, ocean: still }, { outline: slant, islands: [] }, [IN, out]);
    let east = 0;
    let north = 0;
    for (const cell of raster.mouth!.keys()) {
      if (!raster.mouth![cell] || raster.west + (cell % raster.columns) * raster.stepLon < 73.45) continue;
      east += raster.vEast[cell];
      north += raster.vNorth[cell];
    }
    expect(Math.abs((Math.atan2(east, north) * 180) / Math.PI - 19.2)).toBeLessThan(6);
  });
});

describe("an islet in a pass", () => {
  it("turns the balanced water off it, in the middle of a cell or beside it, in the pass's own cells too", () => {
    const free = buildFlowRaster(atoll([]), { outline: RIM, islands: [], reefs: [] }, [IN, OUT]);
    for (const lon of [73.4, 73.42]) {
      const cell = at(free, 4, lon);
      const south = free.south + Math.floor(cell / free.columns) * free.stepLat;
      const west = free.west + (cell % free.columns) * free.stepLon;
      // The four middle sub-cells of the cell.
      const box = (n: number, e: number): [number, number] => [south + n * free.stepLat, west + e * free.stepLon];
      const islet: RimRing = [box(0.3, 0.3), box(0.3, 0.7), box(0.7, 0.7), box(0.7, 0.3), box(0.3, 0.3)];
      const raster = buildFlowRaster(atoll([]), { outline: RIM, islands: [islet], reefs: [] }, [IN, OUT]);
      expect(free.vEast[cell], `${lon}`).toBeGreaterThan(0.2);
      expect(raster.kind[cell] === KIND_LAND || Math.hypot(raster.vEast[cell], raster.vNorth[cell]) < 0.01, `${lon}`).toBe(true);
    }
  });

  it("leaves the pass its stream between islands that are its banks", () => {
    // Islands over the pass's own cell's north edge: its water runs past them.
    const free = buildFlowRaster(atoll([]), { outline: RIM, islands: [], reefs: [] }, [IN, OUT]);
    const cell = at(free, 4, 73.4);
    const top = free.south + (Math.floor(cell / free.columns) + 0.7) * free.stepLat;
    const west = free.west + (cell % free.columns) * free.stepLon;
    const bank: RimRing = [[top, west + 0.0003], [top, west + 0.0015], [top + 0.001, west + 0.0015], [top + 0.001, west + 0.0003], [top, west + 0.0003]];
    const raster = buildFlowRaster(atoll([]), { outline: RIM, islands: [bank], reefs: [] }, [IN, OUT]);
    expect(raster.shore![cell]).not.toBe(0);
    expect(raster.vEast[cell]).toBeGreaterThan(0.7 * free.vEast[cell]);
  });
});

describe("a narrow cut whose reef starts inside the outline", () => {
  it("carries its water in, whatever the tide lifts the strip outside the reef by", () => {
    // Reef 330 m inside the whole west rim, cut by one 50 m channel; a big pass in the east fills the lagoon.
    const reefs = [[encodeRing([[73.403, 3.89], [73.41, 3.89], [73.41, 4.11], [73.403, 4.11], [73.403, 3.89]])]];
    const cut: FlowChannel = { ...IN, widthKm: 0.05, areaM2: 500 };
    const raster = buildFlowRaster(atoll([]), { outline: RIM, islands: [], reefs }, [cut, { ...OUT, inward: true, headingDeg: 270 }]);
    expect(raster.vEast[at(raster, 4, 73.4065)]).toBeGreaterThan(0.1);
  });
});

describe("the current along the reef", () => {
  const north = ocean.map((point) => ({ ...point, east: 0, north: 0.4 }));
  const northward = (raster: FlowRaster, lat: number) => raster.vNorth[at(raster, lat, 73.605)];

  it("is steered by wall sites only near them, however many they are", () => {
    const pins = [3.91, 3.92, 3.93, 3.94, 3.95].map((lat) => ({ lat, lon: 73.6, headingDeg: 180, knots: 1.5 }));
    const raster = buildFlowRaster({ ...atoll([]), ocean: north }, { outline: RIM, islands: [] }, [IN, OUT], undefined, pins);
    expect(northward(raster, 3.93)).toBeLessThan(-0.3);
    expect(northward(raster, 4.08)).toBeGreaterThan(0.2);
  });

  it("is not steered by a wall site across the lagoon of a small atoll", () => {
    const small: RimRing = [[3.975, 73.475], [3.975, 73.525], [4.025, 73.525], [4.025, 73.475], [3.975, 73.475]];
    const [west, east] = [{ ...IN, lat: 4.015, lon: 73.475 }, { ...OUT, lat: 4.015, lon: 73.525 }];
    const make = (walls: { lat: number; lon: number; headingDeg: number; knots: number }[]) =>
      buildFlowRaster({ ...atoll([]), ocean: north }, { outline: small, islands: [] }, [west, east], undefined, walls);
    const off = (raster: FlowRaster) => raster.vNorth[at(raster, 3.99, 73.53)];
    expect(off(make([{ lat: 3.99, lon: 73.475, headingDeg: 180, knots: 3 }]))).toBeGreaterThan(off(make([])) * 0.8);
  });

  it("keeps the ring points' forecast at an hour the lagoon's solution leaves out", () => {
    const reef = [3.95, 4, 4.05].map((lat) => ({ lat, lon: 73.6, knots: 1.5 }));
    const gap = { ...IN, areaM2: undefined };
    const field = (rim?: FlowRim[]) => buildFlowRaster({ ...atoll(rim), ocean: north, reef }, { outline: RIM, islands: [] }, [gap]);
    expect(northward(field([]), 3.95)).toBeCloseTo(northward(field(), 3.95), 5);
  });
});

describe("what the balance leaves to the drawing", () => {
  const speed = (raster: FlowRaster, lat: number, lon: number) => Math.hypot(raster.vEast[at(raster, lat, lon)], raster.vNorth[at(raster, lat, lon)]);

  it("turns water off an islet smaller than a cell", () => {
    const plain = build([IN, OUT]);
    const cell = at(plain, 4, 73.418);
    const west = plain.west + (cell % plain.columns) * plain.stepLon;
    const south = plain.south + Math.floor(cell / plain.columns) * plain.stepLat;
    // The east half of the cell, short of its middle.
    const [a, b] = [west + 0.55 * plain.stepLon, west + 0.99 * plain.stepLon];
    const [c, d] = [south + 0.01 * plain.stepLat, south + 0.99 * plain.stepLat];
    const islet: RimRing = [[c, a], [c, b], [d, b], [d, a], [c, a]];
    const raster = buildFlowRaster(atoll([]), { outline: RIM, islands: [islet] }, [IN, OUT]);
    expect(plain.vEast[cell]).toBeGreaterThan(0.1);
    expect(raster.kind[cell]).toBe(KIND_LAGOON);
    expect(raster.vEast[cell]).toBeLessThan(0.02);
  });

  it("keeps the jets of a lagoon the reef splits in two", () => {
    const wall = (lon: number) => [[encodeRing([[lon, 3.89], [lon, 4.11], [lon + 0.004, 4.11], [lon + 0.004, 3.89], [lon, 3.89]])]];
    const south = [{ lat: 3.9, lon: 73.45, headingDeg: 0, knots: 1, widthKm: 0.8, areaM2: 24000, inward: true }, { lat: 4.1, lon: 73.45, headingDeg: 0, knots: 1, widthKm: 0.8, areaM2: 24000, inward: false }];
    const both = [...south, ...south.map((gate) => ({ ...gate, lon: 73.55 }))];
    // The western half is the smaller one, then the larger.
    const [smaller, larger] = [73.49, 73.506].map((lon) => {
      const raster = buildFlowRaster(atoll([]), { outline: RIM, islands: [], reefs: wall(lon) }, both);
      return raster.vNorth[at(raster, 3.91, 73.45)];
    });
    expect(smaller / larger).toBeGreaterThan(0.85);
  });

  it("keeps the jets of both halves of a small lagoon", () => {
    // Some 20 km², split in two.
    const small: RimRing = [[3.98, 73.48], [3.98, 73.52], [4.02, 73.52], [4.02, 73.48], [3.98, 73.48]];
    const [smaller, larger] = [73.496, 73.504].map((lon) => {
      const reef = [encodeRing([[lon - 0.002, 3.97], [lon - 0.002, 4.03], [lon + 0.002, 4.03], [lon + 0.002, 3.97], [lon - 0.002, 3.97]])];
      const gate = (lat: number, at: number, inward: boolean) => ({ lat, lon: at, headingDeg: 0, knots: 1, widthKm: 0.4, areaM2: 12000, inward });
      const both = [73.487, 73.513].flatMap((at) => [gate(3.98, at, true), gate(4.02, at, false)]);
      const raster = buildFlowRaster(atoll([]), { outline: small, islands: [], reefs: [reef] }, both);
      return raster.vNorth[at(raster, 3.988, 73.487)];
    });
    expect(smaller / larger).toBeGreaterThan(0.8);
  });

  it("keeps the water still in a pond the reef shuts in", () => {
    // A ring of reef a kilometre across in the lagoon, with a current drawn over it that turns from side to side.
    const ring = (half: number): RimRing => [[4 - half, 73.5 - half], [4 - half, 73.5 + half], [4 + half, 73.5 + half], [4 + half, 73.5 - half], [4 - half, 73.5 - half]];
    const shear = { ...lagoon, vectors: encodeVectors(Array(36).fill(0), Array.from({ length: 36 }, (_, index) => (index % 6 < 3 ? 1 : -1))) };
    const raster = buildFlowRaster({ ...atoll([]), lagoon: shear }, { outline: RIM, islands: [], reefs: [[0.012, 0.008].map((half) => encodeRing(ring(half).map(([lat, lon]) => [lon, lat])))] }, [IN, OUT]);
    expect(raster.kind[at(raster, 4, 73.5)]).toBe(KIND_LAGOON);
    expect(raster.kind[at(raster, 4, 73.49)]).toBe(KIND_LAND);
    for (const lon of [73.496, 73.5, 73.504]) expect(speed(raster, 4, lon)).toBeLessThan(0.02);
  });

  it("still gathers the water into a channel with no solved section", () => {
    const north: FlowChannel = { lat: 4.1, lon: 73.5, headingDeg: 0, knots: 3, widthKm: 0.4 };
    expect(speed(build([IN, OUT, north]), 4.0975, 73.5)).toBeGreaterThan(0.5);
  });

  it("turns water off land where no opening let the balance run", () => {
    const island: RimRing = [[3.99, 73.5], [3.99, 73.52], [4.01, 73.52], [4.01, 73.5], [3.99, 73.5]];
    const fast = { ...lagoon, vectors: encodeVectors(Array(36).fill(0.6), Array(36).fill(0)) };
    const raster = buildFlowRaster({ ...atoll([]), lagoon: fast }, { outline: RIM, islands: [island] }, []);
    expect(raster.vEast[at(raster, 4, 73.499)]).toBeLessThan(0.1);
  });

  it("keeps most of a shallow strong pass's speed just inside its mouth", () => {
    const shallow = { widthKm: 0.4, knots: 0.8, areaM2: 4000 };
    const raster = build([{ ...IN, ...shallow }, { ...OUT, ...shallow }]);
    for (const lon of [73.401, 73.403]) expect(speed(raster, 4, lon)).toBeGreaterThan(1.5);
  });
});

describe("a neighbour across a strait", () => {
  // Its reef 3 km off the east side, with a pass running out into the strait.
  const OTHER: RimRing = RIM.map(([lat, lon]) => [lat, lon + 0.227]);
  const theirs = { ...pass(73.627, false, 1), lat: 3.95 };
  const make = (channels: FlowChannel[]) => buildFlowRaster(atoll([]), { outline: RIM, islands: [] }, [IN, OUT], ocean, [], { outlines: [OTHER], channels });

  it("is a wall in the sea margin, marked as the neighbour's, and leaves the atoll's own cells alone", () => {
    const raster = make([]);
    const plain = build([IN, OUT]);
    const over = at(raster, 4, 73.64);
    expect([raster.kind[over], raster.neighbour![over]]).toEqual([KIND_LAND, 1]);
    expect(plain.kind[over]).toBe(KIND_SEA);
    expect(raster.neighbour![at(raster, 4, 73.61)]).toBe(0);
    expect(raster.kind[at(raster, 4, 73.55)]).toBe(KIND_LAGOON);
  });

  it("lets the strait's water run on into its pass", () => {
    const calm = ocean.map((point) => ({ ...point, east: 0, north: 0 }));
    const into = { ...pass(73.627, true, 1), lat: 3.95 };
    const raster = buildFlowRaster(atoll([]), { outline: RIM, islands: [] }, [IN, OUT], calm, [], { outlines: [OTHER], channels: [into] });
    let last = at(raster, 3.95, 73.62);
    while (raster.kind[last + 1] === KIND_SEA) last += 1;
    expect(raster.vEast[last]).toBeGreaterThan(0.5);
    expect(raster.vEast[last]).toBeGreaterThan(raster.vEast[last - 3]);
  });

  it("runs the strait's water into a pass whose listed point lies inside its reef", () => {
    const calm = ocean.map((point) => ({ ...point, east: 0, north: 0 }));
    const into = { ...pass(73.635, true, 1), lat: 3.95, widthKm: 0.3, areaM2: 9000 };
    const raster = buildFlowRaster(atoll([]), { outline: RIM, islands: [] }, [IN, OUT], calm, [], { outlines: [OTHER], channels: [into] });
    let last = at(raster, 3.95, 73.62);
    while (raster.kind[last + 1] === KIND_SEA) last += 1;
    expect(raster.vEast[last]).toBeGreaterThan(0.4);
  });

  it("turns the strait's water off an islet beside its pass", () => {
    const into = { ...pass(73.627, true, 1), lat: 3.95 };
    const make2 = (islands: RimRing[]) => buildFlowRaster(atoll([]), { outline: RIM, islands }, [IN, OUT], ocean, [], { outlines: [OTHER], channels: [into] });
    const plain = make2([]);
    const cell = at(plain, 3.95, 73.6235);
    const west = plain.west + (cell % plain.columns) * plain.stepLon;
    const south = plain.south + Math.floor(cell / plain.columns) * plain.stepLat;
    const [a, b, c, d] = [west + 0.55 * plain.stepLon, west + 0.99 * plain.stepLon, south + 0.01 * plain.stepLat, south + 0.99 * plain.stepLat];
    const raster = make2([[[c, a], [c, b], [d, b], [d, a], [c, a]]]);
    expect(plain.vEast[cell]).toBeGreaterThan(0.4);
    expect(raster.kind[cell]).toBe(KIND_SEA);
    expect(raster.vEast[cell]).toBeLessThan(0.02);
  });

  it("turns the sea off its outline where this atoll's own lagoon is not solved", () => {
    const raster = buildFlowRaster(atoll(), { outline: RIM, islands: [] }, [], ocean, [], { outlines: [OTHER], channels: [theirs] });
    let last = at(raster, 3.95, 73.62);
    while (raster.kind[last + 1] === KIND_SEA) last += 1;
    expect(raster.vEast[last]).toBeLessThan(0.1);
  });

  it("lets its pass's water into the strait, and none of it into this lagoon", () => {
    const shut = make([]);
    const open = make([theirs]);
    // The strait runs on faster past the pass, by the water the pass brings (24,000 m² at a knot over the sea's 60 m).
    const strait = (raster: FlowRaster, lat: number) => {
      let sum = 0;
      for (let lon = 73.6 + raster.stepLon / 2; lon < 73.627; lon += raster.stepLon) sum += raster.vNorth[at(raster, lat, lon)];
      return sum * raster.stepLon * 111320 * Math.cos((4 * Math.PI) / 180) * 60;
    };
    const north = strait(open, 4.05) - strait(shut, 4.05);
    const south = strait(open, 3.91) - strait(shut, 3.91);
    expect((north - south) / 24000).toBeGreaterThan(0.85);
    expect((north - south) / 24000).toBeLessThan(1.15);
    expect(Math.abs(eastward(open, 73.5) / eastward(shut, 73.5) - 1)).toBeLessThan(0.01);
  });
});

describe("showCores", () => {
  it("draws the core at the band a report moved the forecast to, faster or slower, and carries the same water", () => {
    const [plain, fast, slow] = [undefined, 4, 0.1].map((coreKnots) => build([{ ...IN, knots: 0.4, coreKnots }, { ...OUT, knots: 0.4 }]));
    const inPass = (raster: FlowRaster) => Math.hypot(raster.vEast[at(raster, 4, 73.4)], raster.vNorth[at(raster, 4, 73.4)]);
    expect(inPass(fast)).toBeGreaterThan(inPass(plain) * 1.5);
    expect(inPass(slow)).toBeLessThan(0.2);
    for (const raster of [fast, slow]) expect(eastward(raster, 73.5)).toBeCloseTo(eastward(plain, 73.5), 0);
  });

  it("leaves the current running past a pass along the reef as it was when a report moves the pass's band", () => {
    const north = ocean.map((point) => ({ ...point, east: 0, north: 0.8 }));
    const [plain, fast] = [undefined, 4].map((coreKnots) =>
      buildFlowRaster({ ...atoll([]), ocean: north }, { outline: RIM, islands: [] }, [{ ...IN, knots: 0.1, coreKnots }, { ...OUT, knots: 0.1 }]),
    );
    const speed = (raster: FlowRaster, lon: number) => Math.hypot(raster.vEast[at(raster, 4, lon)], raster.vNorth[at(raster, 4, lon)]);
    expect(speed(fast, 73.4)).toBeGreaterThan(2);
    // Half a kilometre off the reef, inside the pass's fade.
    expect(speed(plain, 73.394)).toBeGreaterThan(0.5);
    expect(speed(fast, 73.394)).toBeLessThan(speed(plain, 73.394) * 1.3);
  });

  it("draws a pass at what divers meet in its core, and leaves the lagoon and the sea away from it at the water's own speed", () => {
    const raster = build([IN, OUT]);
    const speed = (lat: number, lon: number) => Math.hypot(raster.vEast[at(raster, lat, lon)], raster.vNorth[at(raster, lat, lon)]);
    // 1 knot over the section, up to 3.65 in its core, never past that.
    expect(Math.max(...[-0.002, 0, 0.002].map((off) => speed(4 + off, 73.4)))).toBeGreaterThan(2);
    for (let lon = 73.39; lon < 73.42; lon += 0.002) expect(speed(4, lon)).toBeLessThanOrEqual(3.66);
    // 24,000 m² at 1 knot over a lagoon 22 km across and 40 m deep: hundredths of a knot in its middle.
    expect(speed(4, 73.5)).toBeLessThan(0.1);
  });
});
