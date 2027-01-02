/**
 * The Android app's golden file for its port of the current-flow field (android/app/src/test/resources/
 * flow-golden.json, written by scripts/flow-golden.ts): what lib/flow-raster.ts and gatesOf build from the file's
 * inputs. The app's FlowFieldTest builds the same in Kotlin and compares; flow-golden.test.ts checks the file still
 * says what the web code does.
 */
import { gatesOf, stirred, wallsOf } from "@/lib/flow-layer";
import { gridInParts, MOTE_NUMBERS, Motes, sameChance, type WaterGrid } from "@/lib/flow-plankton";
import { buildFlowRaster, buildSeaRaster, FlowParticles, type FlowRaster, type FlowShapes } from "@/lib/flow-raster";
import { encodeVectors, type FlowAtoll, type FlowGap, type FlowRim, type FlowSea } from "@/lib/flow-wire";

export type FlowGoldenInput = {
  atoll: FlowAtoll;
  shapes: { outline: [number, number][]; islands: [number, number][][]; reefs: number[][][] };
  arrows: { id: string; lat: number; lon: number; headingDeg: number; knots: number }[];
  /** Open-sea land boxes besides the atoll's own box. */
  land: { south: number; north: number; west: number; east: number }[];
};

/** The particles' run: this many, stepped this often by STEP_S, the trail recorded every other step. */
export const GOLDEN_PARTICLES = 80;
export const GOLDEN_STEPS = 12;
const STEP_S = 0.05;
const DEG_PER_KNOT_SECOND = 0.03;

/** A seeded generator both sides share (Numerical Recipes' LCG), so the particles go the same way. */
export function goldenRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const thousandths = (values: Float32Array) => Array.from(values, (value) => Math.round(value * 1000));
const digits = (values: Uint8Array) => Array.from(values).join("");

function rasterOut(raster: FlowRaster) {
  return {
    south: raster.south,
    west: raster.west,
    north: raster.north,
    east: raster.east,
    stepLat: raster.stepLat,
    stepLon: raster.stepLon,
    rows: raster.rows,
    columns: raster.columns,
    openRim: raster.openRim === true,
    kind: digits(raster.kind),
    gate: digits(raster.gate),
    shore: raster.shore ? Array.from(raster.shore) : null,
    vEast: thousandths(raster.vEast),
    vNorth: thousandths(raster.vNorth),
    jets: raster.jets,
  };
}

export function flowGolden(input: FlowGoldenInput) {
  const arrows = new Map(input.arrows.map(({ id, ...arrow }) => [id, arrow]));
  const gates = gatesOf(input.atoll, arrows);
  const shapes: FlowShapes = input.shapes;
  const walls = wallsOf({ atolls: [input.atoll] }, arrows);
  const raster = buildFlowRaster(input.atoll, shapes, gates, input.atoll.ocean, walls);
  const box = input.atoll.box!;
  const sea = buildSeaRaster(input.atoll.ocean, [...input.land, box])!;
  const flock = new FlowParticles(GOLDEN_PARTICLES, 16, goldenRandom(20261128));
  // Wider than the atoll's raster, so some particles start on the open sea and some pass between the two.
  const view = { south: raster.south - 0.1, west: raster.west - 0.1, north: raster.north + 0.1, east: raster.east + 0.1 };
  for (let step = 0; step < GOLDEN_STEPS; step += 1) flock.step(STEP_S, [raster, sea], view, DEG_PER_KNOT_SECOND, step % 2 === 1);
  return {
    gates,
    walls,
    raster: rasterOut(raster),
    sea: rasterOut(sea),
    particles: {
      lat: Array.from(flock.lat),
      lon: Array.from(flock.lon),
      raster: Array.from({ length: flock.count }, (_, index) => flock.rasterOf_(index)),
      filled: Array.from(flock.filled),
      speed: Array.from(flock.speed),
    },
  };
}

/**
 * The same outline and arrows in a solved lagoon (balanceFlow): each gap with a section, the first one's report turning
 * it round, and an open stretch between the second gap and the third. The sea comes from the ocean model's grid, and a
 * neighbouring atoll reaches into the sea margin in the east, with a channel and an open stretch of its own on the strait.
 */
export function flowGoldenSolved(input: FlowGoldenInput) {
  const outline = input.shapes.outline;
  const gaps: FlowGap[] = input.atoll.gaps!.map(({ lat, lon, widthM, headingDeg, knots, siteIds }, index) => ({
    lat, lon, widthM, headingDeg, knots, siteIds, areaM2: Math.round(widthM * (20 + 5 * index)), meanKnots: Math.round(knots * 27) / 100, inward: index % 2 === 0,
  }));
  const [lat, lon] = outline[Math.floor(outline.length * 0.55)];
  // The second stretch's middle lies a kilometre off the outline, so it has to reach for its water's way across.
  const corner = outline.reduce((most, point) => (point[1] > most[1] ? point : most));
  const rim: FlowRim[] = [
    { lat, lon, lengthM: 900, depthM: 15, knots: -0.4 },
    { lat: corner[0], lon: corner[1] + 0.009, lengthM: 300, depthM: 25, knots: 0.8 },
  ];
  const box = input.atoll.box!;
  const [south, north] = [box.south * 0.7 + box.north * 0.3, box.south * 0.2 + box.north * 0.8];
  const [west, east] = [box.east + 0.02, box.east + 0.09];
  const neighbours: [number, number][][] = [[[south, west], [north, west], [north, east], [south, east], [south, west]]];
  const cells = Array.from({ length: 12 }, (_, index) => index);
  const sea: FlowSea = {
    south: box.south - 0.2, west: box.west - 0.2, stepLat: (box.north - box.south + 0.4) / 4, stepLon: (box.east - box.west + 0.4) / 3, rows: 4, columns: 3, scale: 2,
    vectors: encodeVectors(cells.map((cell) => 0.3 + 0.05 * cell), cells.map((cell) => 0.4 - 0.08 * cell)),
  };
  const beside = {
    channels: [{ lat: (south + north) / 2, lon: west, headingDeg: 90, knots: 0.7, widthKm: 0.8, areaM2: 24000, inward: true }],
    rim: [{ lat: south + 0.01, lon: west, lengthM: 700, depthM: 15, knots: -0.5 }],
  };
  const atoll: FlowAtoll = { ...input.atoll, gaps, rim };
  const arrows = new Map(input.arrows.map(({ id, ...arrow }) => [id, arrow]));
  const gates = gatesOf(atoll, arrows);
  const raster = buildFlowRaster(atoll, input.shapes, gates, atoll.ocean, wallsOf({ atolls: [atoll] }, arrows), { sea, outlines: neighbours, ...beside });
  return { gaps, rim, gates, neighbours, sea, beside, raster: rasterOut(raster) };
}

/**
 * The plankton over the same atoll and sea (flowGolden's rasters): the water sampled over a view as wide as a phone's, and
 * a few motes run through its middle, as the Android app's port (domain/FlowPlankton.kt) must have them.
 */
export function flowGoldenPlankton(input: FlowGoldenInput) {
  const arrows = new Map(input.arrows.map(({ id, ...arrow }) => [id, arrow]));
  const raster = buildFlowRaster(input.atoll, input.shapes, gatesOf(input.atoll, arrows), input.atoll.ocean, wallsOf({ atolls: [input.atoll] }, arrows));
  const sea = buildSeaRaster(input.atoll.ocean, [...input.land, input.atoll.box!])!;
  const scale = (360 * 360) / (raster.east - raster.west + 0.1);
  const mercator = (lat: number) => scale * (0.5 - Math.log((1 + Math.sin((lat * Math.PI) / 180)) / (1 - Math.sin((lat * Math.PI) / 180))) / (4 * Math.PI));
  const projectX = (lon: number) => (scale * (lon + 180)) / 360;
  const anchor = { scale, x: Math.round(projectX(raster.west - 0.05)), y: Math.round(mercator(raster.north + 0.05)) };
  const box = { left: 0, top: 0, width: 360, height: 480 };
  const wests = [raster.west, sea.west];
  const easts = [raster, sea].map((item) => item.west + item.columns * item.stepLon);
  const norths = [raster, sea].map((item) => item.south + item.rows * item.stepLat);
  const souths = [raster.south, sea.south];
  const known = {
    left: Math.min(...wests.map(projectX)) - anchor.x,
    right: Math.max(...easts.map(projectX)) - anchor.x,
    top: Math.min(...norths.map(mercator)) - anchor.y,
    bottom: Math.max(...souths.map(mercator)) - anchor.y,
  };
  const grid = gridInParts(
    [raster, sea],
    box,
    (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + anchor.y)) / scale))) * 180) / Math.PI,
    (x) => ((x + anchor.x) / scale) * 360 - 180,
    known,
    22,
  )(Infinity) as WaterGrid;
  const view = { left: 60, top: 80, width: 240, height: 320 };
  const motes = new Motes(60, stirred, 22, sameChance());
  motes.fill(grid, view);
  for (let step = 0; step < 30; step += 1) motes.step(0.05, grid, view);
  return {
    anchor,
    columns: grid.columns,
    rows: grid.rows,
    share: grid.share,
    wet: digits(grid.wet),
    shut: digits(grid.shut),
    // Every seventh cell is enough to tell.
    knots: thousandths(grid.knots.filter((_, at) => at % 7 === 0)),
    vx: thousandths(grid.vx.filter((_, at) => at % 7 === 0)),
    vy: thousandths(grid.vy.filter((_, at) => at % 7 === 0)),
    motes: Array.from({ length: motes.count }, (_, at) => thousandths(motes.numbers.slice(at * MOTE_NUMBERS, (at + 1) * MOTE_NUMBERS))),
  };
}
