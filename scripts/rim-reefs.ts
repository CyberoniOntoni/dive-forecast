import fs from "fs";
import path from "path";
import { ATLAS_OVERLAYS, decodeRing, encodeRing, ringAreaM2, simplifyRing } from "../lib/atlas-overlays";
import { parseRimReefs } from "../lib/rim-reefs";
import { flowLayerRims, padBox, rimEdgeKm, ringBox } from "../lib/rim";
import { readShoals } from "../lib/shoals";

/**
 * Builds data/rim-reefs.json for the map's current-flow layer: the reef tops along each atoll's rim, from the Allen
 * Coral Atlas reef zones already built for the map (public/overlays/reef-zones; npm run atlas-overlays).
 *
 *   npm run rim-reefs
 *
 * Reef Crest and Outer and Inner Reef Flat are awash or a metre or two down at low tide: the flow layer stops water
 * there, and lets it through the rim everywhere else (lib/flow-raster.ts). A shape is kept when some point of it lies
 * within RIM_KM of an outline, inside or out, and goes with every such outline. Rerun after the overlays or rims
 * change. Where the Atlas has not mapped a rim (parts of the north), only the islands stop the water there. Reefs traced by
 * hand where the Atlas has a hole (data/sources/hand-traced-reefs.json, most likely cloud in its imagery) are added to
 * every outline within RIM_KM, the same way.
 *
 * The boat route's cells are finer (about 50 m) and it needs every reef top that data/shoals.json does not hold. Those
 * the flow layer has no use for go in the file's `others` list, drawn finer: away from every outline, or too small or
 * thin for its cells. Rerun after `npm run shoals` too.
 *
 * Each outline's reef tops are shapes, each its outer ring then any pools in it (holes), as rings in the map tiles'
 * encoding (encodeRing in lib/atlas-overlays.ts: integer steps of 1e-5 degrees), which keeps the file about half the
 * size of plain coordinates.
 */

const HAND_TRACED = path.join(process.cwd(), "data", "sources", "hand-traced-reefs.json");

const KINDS = new Set(["Reef Crest", "Outer Reef Flat", "Inner Reef Flat"]);
/** A reef top this close to an outline is part of the rim. */
const RIM_KM = 1;
/** Simplified to about 45 m: the flow layer's cells are about 200 m. */
const TOLERANCE_DEG = 0.0004;
/** Reef tops smaller than this (about 70 m across) are left out: a 200 m cell would not show them. */
const MIN_AREA_M2 = 5000;
/** A ring as data/shoals.json writes it, to tell a reef top already there. */
const shoalKey = (ring: readonly (readonly number[])[]) => `${ring.length} ${ring[0].map((value) => value.toFixed(5)).join(" ")}`;
/** The same for the boat route's own list: about 22 m, and nothing under about 30 m across. */
const ROUTE_TOLERANCE_DEG = 0.0002;
const ROUTE_MIN_AREA_M2 = 1000;
/** Pools inside a reef top are kept from this size (half a 200 m cell), so the flow layer leaves them water. */
const MIN_HOLE_M2 = 20000;

function main(): void {
  const overlay = ATLAS_OVERLAYS.reefZones;
  const dir = path.join(process.cwd(), "public", overlay.path);
  const rims = [...flowLayerRims()].map(([wayId, ring]) => ({ wayId, ring, box: padBox(ringBox(ring), RIM_KM / 100) }));
  const byWay = new Map<string, number[][][]>();
  const others: number[][][] = [];
  const shoals = new Set(readShoals().map((shoal) => shoalKey(shoal.ring)));
  let points = 0;
  for (const file of fs.readdirSync(dir)) {
    if (file === "index.json") continue;
    const tile = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as [number, ...number[][]][];
    for (const [classIndex, outer, ...holes] of tile) {
      if (!KINDS.has(overlay.classes[classIndex].name)) continue;
      const ring = decodeRing(outer);
      if (ring.length < 4) continue;
      const lonLat = ring.map(([lat, lon]) => [lon, lat] as [number, number]);
      const areaM2 = ringAreaM2(lonLat);
      if (areaM2 < ROUTE_MIN_AREA_M2) continue;
      // Every outline it lies near: where two atolls' outlines run close, the reef walls both.
      const near = rims.filter(
        (rim) =>
          ring.some(([lat, lon]) => lat >= rim.box.south && lat <= rim.box.north && lon >= rim.box.west && lon <= rim.box.east) &&
          ring.some(([lat, lon]) => rimEdgeKm({ lat, lon }, rim.ring) <= RIM_KM),
      );
      let simple = near.length > 0 && areaM2 >= MIN_AREA_M2 ? simplifyRing(lonLat, TOLERANCE_DEG) : [];
      const forFlow = simple.length >= 4;
      if (!forFlow) {
        if (shoals.has(shoalKey(ring))) continue;
        simple = simplifyRing(lonLat, ROUTE_TOLERANCE_DEG);
        // A strip thinner than the tolerance folds up: kept as it is.
        if (simple.length < 4) simple = lonLat;
      }
      const pools = holes.flatMap((flat) => {
        const hole = decodeRing(flat).map(([lat, lon]) => [lon, lat] as [number, number]);
        if (hole.length < 4 || ringAreaM2(hole) < MIN_HOLE_M2) return [];
        const kept = simplifyRing(hole, forFlow ? TOLERANCE_DEG : ROUTE_TOLERANCE_DEG);
        return kept.length < 4 ? [] : [kept];
      });
      points += simple.length + pools.reduce((sum, hole) => sum + hole.length, 0);
      const shape = [encodeRing(simple), ...pools.map(encodeRing)];
      if (!forFlow) others.push(shape);
      else for (const rim of near) byWay.set(rim.wayId, [...(byWay.get(rim.wayId) ?? []), shape]);
    }
  }
  // Hand-traced reef tops, each a plain [lat, lon] ring, where the Atlas maps none.
  const traced = fs.existsSync(HAND_TRACED)
    ? (JSON.parse(fs.readFileSync(HAND_TRACED, "utf8")) as { reefs: { name: string; ring: [number, number][] }[] }).reefs
    : [];
  for (const { name, ring } of traced) {
    const near = rims.filter((rim) => ring.some(([lat, lon]) => rimEdgeKm({ lat, lon }, rim.ring) <= RIM_KM));
    if (near.length === 0) console.warn(`Hand-traced reef ${name} is near no outline; left out.`);
    const shape = [encodeRing(ring.map(([lat, lon]) => [lon, lat]))];
    points += ring.length;
    for (const rim of near) byWay.set(rim.wayId, [...(byWay.get(rim.wayId) ?? []), shape]);
  }
  const reefs = Object.fromEntries([...byWay].sort(([a], [b]) => a.localeCompare(b)));
  const out = path.join(process.cwd(), "data", "rim-reefs.json");
  const text = `${JSON.stringify({ source: "Allen Coral Atlas geomorphic zones (reef crest and reef flats), CC BY 4.0; plus reefs traced by hand from satellite imagery where the Atlas has a hole (data/sources/hand-traced-reefs.json)", reefs, others })}\n`;
  // As the app reads it, so an unclosed hand-traced ring stops here and not on the map.
  parseRimReefs(text);
  fs.writeFileSync(out, text);
  console.log(
    `${[...byWay.values()].reduce((sum, list) => sum + list.length, 0)} rim reef tops, ${points} points, on ` +
      `${byWay.size} outlines and ${others.length} more for the boat route written to ${path.relative(process.cwd(), out)}`,
  );
}

main();
