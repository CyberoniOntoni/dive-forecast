import fs from "fs";
import path from "path";
import { flowGolden, flowGoldenPlankton, flowGoldenSolved, type FlowGoldenInput } from "../tests/flow-golden";
import { readRimReefs } from "../lib/rim-reefs";
import { SEA_MARGIN_KM } from "../lib/flow-raster";
import { encodeVectors, type FlowAtoll } from "../lib/flow-wire";
import { flowOutlineShapes } from "../lib/shelter-grid";

/**
 * Writes the Android app's golden file for its port of the current-flow field (android/app/src/test/resources/
 * flow-golden.json): one real outline with its islands and reef tops, a made-up hour of flow round it, and what
 * lib/flow-raster.ts builds from them. The app's FlowFieldTest builds the same from the same inputs and compares;
 * tests/flow-golden.test.ts checks the file still matches the web code. Rerun after changing lib/flow-raster.ts,
 * lib/flow-balance.ts, the motes of lib/flow-plankton.ts, or gatesOf, wallsOf or stirred in lib/flow-layer.ts.
 *
 *   npx tsx scripts/flow-golden.ts
 */

const WAY_ID = "671807123";
const shapes = flowOutlineShapes(WAY_ID, SEA_MARGIN_KM + 1);
if (!shapes) throw new Error(`No outline ${WAY_ID}`);
const reefs = readRimReefs().get(WAY_ID) ?? [];

const box = shapes.outline.reduce(
  (acc, [lat, lon]) => ({ south: Math.min(acc.south, lat), north: Math.max(acc.north, lat), west: Math.min(acc.west, lon), east: Math.max(acc.east, lon) }),
  { south: Infinity, north: -Infinity, west: Infinity, east: -Infinity },
);
const round = (value: number, places = 5) => Math.round(value * 10 ** places) / 10 ** places;
const midLat = (box.south + box.north) / 2;
const midLon = (box.west + box.east) / 2;

// A smooth made-up lagoon pattern on a coarse grid over the box, as the server sends it.
const rows = 12;
const columns = 10;
const stepLat = (box.north - box.south) / rows;
const stepLon = (box.east - box.west) / columns;
const east: number[] = [];
const north: number[] = [];
for (let row = 0; row < rows; row += 1) {
  for (let column = 0; column < columns; column += 1) {
    east.push(0.4 * Math.sin(row / 2) + 0.1);
    north.push(0.3 * Math.cos(column / 3) - 0.05);
  }
}

// Twelve ring points 3 km off the box, the ocean current turning round them; the along-reef current at the outline's
// every eighth point, with the exchange across it there; four gaps on the outline, one with a catalog channel in it.
const ocean = Array.from({ length: 12 }, (_, index) => {
  const angle = (index / 12) * 2 * Math.PI;
  return {
    lat: round(midLat + Math.cos(angle) * ((box.north - box.south) / 2 + 0.03)),
    lon: round(midLon + Math.sin(angle) * ((box.east - box.west) / 2 + 0.03)),
    east: round(0.5 + 0.2 * Math.sin(angle), 3),
    north: round(-0.3 + 0.25 * Math.cos(angle), 3),
  };
});
const reef = shapes.outline
  .filter((_, index) => index % 8 === 0)
  .map(([lat, lon], index) => ({ lat, lon, knots: round(0.9 * Math.sin(index), 3), across: round(1.6 * Math.cos(index / 2), 3) }));
const at = (share: number) => shapes.outline[Math.floor(shapes.outline.length * share)];
const gaps = [
  { lat: at(0.1)[0], lon: at(0.1)[1], widthM: 300, headingDeg: 80, knots: 1.6, siteIds: ["golden-channel"] },
  { lat: at(0.45)[0], lon: at(0.45)[1], widthM: 150, headingDeg: 200, knots: 0.8, siteIds: [] },
  { lat: at(0.7)[0], lon: at(0.7)[1], widthM: 600, headingDeg: 300, knots: 0.32, siteIds: [] },
  // Measured wider than its water: its gate must not open the reef beside it. Slowed for its width too.
  { lat: at(0.15)[0], lon: at(0.15)[1], widthM: 2500, headingDeg: 120, knots: 0.6, bandKnots: 1.2, siteIds: [] },
];
const atoll: FlowAtoll = {
  wayId: WAY_ID,
  atollId: "golden",
  box,
  lagoon: { south: box.south, west: box.west, stepLat, stepLon, rows, columns, vectors: encodeVectors(east, north) },
  ocean,
  channels: [
    { id: "golden-channel", widthM: 300 },
    { id: "golden-pass", widthM: null },
  ],
  walls: ["golden-wall", "golden-strait"],
  gaps,
  reef,
};
// The pinned channel in the first gap runs the other way (an ebb), and a catalog pass in no gap runs too. Two wall
// pins just off the outline steer the water along the reef near them.
const passAt = at(0.85);
const wallAt = at(0.3);
const straitAt = at(0.6);
const arrows = new Map([
  ["golden-channel", { lat: gaps[0].lat, lon: gaps[0].lon, headingDeg: 250, knots: 2.5 }],
  ["golden-pass", { lat: passAt[0], lon: passAt[1], headingDeg: 135, knots: 1.6 }],
  ["golden-wall", { lat: wallAt[0], lon: wallAt[1], headingDeg: 20, knots: 1.6 }],
  ["golden-strait", { lat: straitAt[0], lon: straitAt[1], headingDeg: 190, knots: 0.8 }],
]);

const input: FlowGoldenInput = {
  atoll,
  shapes: { outline: shapes.outline.map(([lat, lon]) => [lat, lon]), islands: shapes.islands.map((ring) => ring.map(([lat, lon]) => [lat, lon])), reefs },
  arrows: [...arrows].map(([id, arrow]) => ({ id, ...arrow })),
  land: [{ south: box.north + 0.15, north: box.north + 0.16, west: box.west, east: box.west + 0.02 }],
};
const file = path.join(process.cwd(), "android/app/src/test/resources/flow-golden.json");
fs.writeFileSync(file, `${JSON.stringify({ input, output: flowGolden(input), solved: flowGoldenSolved(input), plankton: flowGoldenPlankton(input) })}\n`);
console.log(`Wrote ${path.relative(process.cwd(), file)}`);
