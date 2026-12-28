import fs from "fs";
import path from "path";
import { ringBox, ringProblem } from "../lib/rim";

/**
 * Builds data/islands.json from OpenStreetMap's land polygons (osmdata.openstreetmap.de, "land-polygons-split-4326",
 * a shapefile of every coastline-closed land area). Keeps the rings in the Maldives, with their area, for the sea
 * state's shelter (lib/islands.ts). Then adds the land OSM still lacks, mostly reclaimed, from
 * data/sources/hand-traced-islands.json (found on our Sentinel-2 tiles and checked by eye) and
 * data/sources/imagery-islands.json (traced from the same satellite's near and short-wave infrared, `wooded` where it is
 * green), each tagged handTraced. That second file's "dropped" list names the OSM rings the imagery shows under water or
 * badly out of place, which are left out. Keeps apart, under piers, what OSM draws as land but water flows round: the
 * bridge piers in the hand-traced file's "bridges" boxes.
 *
 *   npm run islands -- <path to land_polygons.shp>
 */
const BOX = { south: -1.0, north: 7.3, west: 72.4, east: 74.0 };
/** A ring this small inside a bridge's box is one of its piers, ha (the Malé to Hulhulé ones are 0.03 to 0.04). */
const PIER_MAX_HA = 0.1;
const OUT = path.join(process.cwd(), "data", "islands.json");

function main(): void {
  const file = process.argv[2];
  if (!file) throw new Error("usage: npm run islands -- <land_polygons.shp>");
  const buffer = fs.readFileSync(file);
  const islands: { areaHa: number; ring: [number, number][]; handTraced?: true; wooded?: true }[] = [];
  // Shapefile: a 100-byte header, then records of an 8-byte big-endian header and a little-endian shape.
  for (let offset = 100; offset + 8 <= buffer.length; ) {
    const length = buffer.readInt32BE(offset + 4) * 2;
    const at = offset + 8;
    offset = at + length;
    if (buffer.readInt32LE(at) !== 5) continue; // polygons only
    const [west, south, east, north] = [0, 1, 2, 3].map((index) => buffer.readDoubleLE(at + 4 + index * 8));
    if (east < BOX.west || west > BOX.east || north < BOX.south || south > BOX.north) continue;
    const partCount = buffer.readInt32LE(at + 36);
    const pointCount = buffer.readInt32LE(at + 40);
    const parts = Array.from({ length: partCount }, (_, index) => buffer.readInt32LE(at + 44 + index * 4));
    const points = at + 44 + partCount * 4;
    parts.push(pointCount);
    for (let part = 0; part < partCount; part += 1) {
      const ring: [number, number][] = [];
      for (let index = parts[part]; index < parts[part + 1]; index += 1) {
        const lon = buffer.readDoubleLE(points + index * 16);
        const lat = buffer.readDoubleLE(points + index * 16 + 8);
        ring.push([round(lat, 5), round(lon, 5)]);
      }
      if (ring.length >= 4) islands.push({ areaHa: round(areaHa(ring), 2), ring });
    }
  }
  const { traced, bridges } = readHandTraced();
  // The piers of the Malé to Hulhulé bridge are coastline in OSM: as islands they closed half that channel. Kept apart,
  // for the boat route alone.
  const isPier = ({ areaHa, ring }: { areaHa: number; ring: [number, number][] }) =>
    areaHa < PIER_MAX_HA && bridges.some((box) => ring.every(([lat, lon]) => lat >= box.south && lat <= box.north && lon >= box.west && lon <= box.east));
  const piers = islands.filter(isPier).map(({ ring }) => ring);
  const imagery = readImagery();
  const found = new Set<number>();
  const isDropped = ({ areaHa, ring }: { areaHa: number; ring: [number, number][] }) => {
    const { south, west, north, east } = ringBox(ring);
    const at = imagery.dropped.findIndex(
      (drop) => Math.abs(drop.lat - (south + north) / 2) < DROP_NEAR_DEG && Math.abs(drop.lon - (west + east) / 2) < DROP_NEAR_DEG && Math.abs(drop.areaHa - areaHa) <= 0.05 * drop.areaHa,
    );
    if (at >= 0) found.add(at);
    return at >= 0;
  };
  const land = islands.filter((island) => !isPier(island) && !isDropped(island));
  islands.splice(0, islands.length, ...land, ...traced, ...imagery.traced);
  islands.sort((a, b) => b.areaHa - a.areaHa);
  const body = {
    attribution:
      "Island outlines from OpenStreetMap land polygons (osmdata.openstreetmap.de), (c) OpenStreetMap contributors, ODbL, plus land OSM lacks (handTraced) from data/sources/hand-traced-islands.json and imagery-islands.json, found on Sentinel-2 imagery (contains modified Copernicus Sentinel data). Ring is [lat, lon] pairs, closed. piers are bridge piers OSM maps as land: water passes between them, so only the boat route reads them.",
    piers,
    islands,
  };
  fs.writeFileSync(OUT, `${JSON.stringify(body)}\n`);
  // OSM may have mended a ring since: then what was traced in its place may overlap it, and both need another look.
  for (const [index, drop] of imagery.dropped.entries()) if (!found.has(index)) console.log(`No OSM ring matches the dropped one at ${drop.lat}, ${drop.lon} (${drop.areaHa} ha): check it`);
  console.log(`${found.size} OSM rings dropped, ${imagery.traced.length} rings traced from imagery added`);
  console.log(`${piers.length} bridge piers kept apart`);
  console.log(`${traced.length} hand-traced rings added`);
  console.log(`${islands.length} islands written to ${path.relative(process.cwd(), OUT)}`);
}

/** A dropped OSM ring is found again by the middle of its box, within this many degrees, and its area, within 5 %. */
const DROP_NEAR_DEG = 0.0003;

type Traced = { areaHa: number; ring: [number, number][]; handTraced: true; wooded?: true };

/** data/sources/imagery-islands.json: land traced from the imagery, and the OSM rings it shows are not land as drawn. */
function readImagery(): { traced: Traced[]; dropped: { lat: number; lon: number; areaHa: number }[] } {
  const file = path.join(process.cwd(), "data", "sources", "imagery-islands.json");
  if (!fs.existsSync(file)) return { traced: [], dropped: [] };
  const { islands, dropped } = JSON.parse(fs.readFileSync(file, "utf8")) as { islands: { ring: [number, number][]; wooded?: boolean }[]; dropped: { lat: number; lon: number; areaHa: number }[] };
  const traced = islands.map(({ ring, wooded }, index) => {
    const problem = ringProblem(ring);
    if (problem) throw new Error(`imagery-islands.json: island ${index} ring ${problem}`);
    return { areaHa: round(areaHa(ring), 2), ring, handTraced: true as const, ...(wooded ? { wooded: true as const } : {}) };
  });
  return { traced, dropped };
}

type Box = { south: number; west: number; north: number; east: number };

/** The hand-traced rings, closed if the file left them open, and the boxes round the bridges. */
function readHandTraced(): { traced: { areaHa: number; ring: [number, number][]; handTraced: true }[]; bridges: Box[] } {
  const file = path.join(process.cwd(), "data", "sources", "hand-traced-islands.json");
  if (!fs.existsSync(file)) return { traced: [], bridges: [] };
  const { islands, bridges = [] } = JSON.parse(fs.readFileSync(file, "utf8")) as { islands: { name: string; ring: [number, number][] }[]; bridges?: Box[] };
  const traced = islands.map(({ name, ring }) => {
    const closed: [number, number][] = (Array.isArray(ring) ? ring : []).map(([lat, lon]) => [round(lat, 5), round(lon, 5)]);
    const [first, last] = [closed[0], closed[closed.length - 1]];
    if (first && last && (first[0] !== last[0] || first[1] !== last[1])) closed.push([first[0], first[1]]);
    // Checked as the app checks islands.json (lib/islands.ts), which refuses the whole file over one bad ring.
    const problem = ringProblem(closed);
    if (problem) throw new Error(`hand-traced-islands.json: ${name}: ring ${problem}`);
    return { areaHa: round(areaHa(closed), 2), ring: closed, handTraced: true as const };
  });
  return { traced, bridges };
}

function areaHa(ring: readonly [number, number][]): number {
  const kmPerLon = 111.32 * Math.cos((ring[0][0] * Math.PI) / 180);
  let twice = 0;
  for (let index = 0; index + 1 < ring.length; index += 1) {
    const [lat0, lon0] = ring[index];
    const [lat1, lon1] = ring[index + 1];
    twice += lon0 * kmPerLon * lat1 * 110.574 - lon1 * kmPerLon * lat0 * 110.574;
  }
  return (Math.abs(twice) / 2) * 100;
}

function round(value: number, places: number): number {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
}

main();
