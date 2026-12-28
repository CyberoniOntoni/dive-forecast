import fs from "fs";
import path from "path";
import { ATLAS_OVERLAYS, decodeRing, encodeRing, ringAreaM2, simplifyRing } from "../lib/atlas-overlays";
import { parseRimReefs } from "../lib/rim-reefs";
import { flowLayerRims, padBox, KM_PER_DEG_LAT, KM_PER_DEG_LON, pointInRing, rimEdgeKm, ringBox, type RimRing } from "../lib/rim";
import { readShoals } from "../lib/shoals";
import { clipRing } from "../lib/ring-clip";
import { readCatalog } from "../lib/store";
import { readClosedGaps } from "./closed-gaps";
import { readImageryReefs, readImageryShallows } from "./imagery-reefs";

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
 * Reef tops farther inside an outline go under `lagoon`, by outline: the flow layer's water goes round them too. The gap
 * walks do not read them, and the boat route has them from data/shoals.json or `others`.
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
/** The grid the reefs in a lagoon are drawn on, km, and the smallest kept there: half a 200 m cell of the flow layer. */
const LAGOON_CELL_KM = 0.05;
/** A lagoon reef this close behind RIM_KM is a bank of the rim, km: the map's cells are 0.2 km, and its reef fringe round islands is one cell. */
const BANK_KM = 0.3;
/** Grid cells taken off a bank all round (100 m): the flow layer marks every 200 m cell a reef top's edge touches, half a cell too many. */
const BANK_TRIM_CELLS = 2;
/** Slope taken off a lagoon reef's outside, grid cells (100 m): the water runs there, and divers dive it. */
const SLOPE_CELLS = 2;
/** Half the diagonal of a 200 m cell and a little, km (lagoonReefs). */
const PIN_KM = 0.15;
const NEAR = 1;
const FAR = 2;
const LAGOON_MIN_AREA_M2 = 20000;
/** Reef tops smaller than this (about 70 m across) are left out: a 200 m cell would not show them. */
const MIN_AREA_M2 = 5000;
/** A ring as data/shoals.json writes it, to tell a reef top already there. */
const shoalKey = (ring: readonly (readonly number[])[]) => `${ring.length} ${ring[0].map((value) => value.toFixed(5)).join(" ")}`;
/** The same for the boat route's own list: about 22 m, and nothing under about 30 m across. */
const ROUTE_TOLERANCE_DEG = 0.0002;
const ROUTE_MIN_AREA_M2 = 1000;
/** Pools inside a reef top are kept from this size (half a 200 m cell), so the flow layer leaves them water. */
const MIN_HOLE_M2 = 20000;

/** One Atlas zone: its outer ring, then its holes, and whether it is a reef top (KINDS). */
type Zone = { rings: [number, number][][]; top: boolean };

function main(): void {
  const overlay = ATLAS_OVERLAYS.reefZones;
  const dir = path.join(process.cwd(), "public", overlay.path);
  const rims = [...flowLayerRims()].map(([wayId, ring]) => ({ wayId, ring, box: padBox(ringBox(ring), RIM_KM / 100) }));
  const byWay = new Map<string, number[][][]>();
  const others: number[][][] = [];
  const shoals = new Set(readShoals().map((shoal) => shoalKey(shoal.ring)));
  let points = 0;
  // In the boxes of data/sources/closed-gaps.json every zone counts as reef top, cut to the box.
  const { closed: closedBoxes, reefs: reefBoxes } = readClosedGaps();
  const closed = [...closedBoxes, ...reefBoxes];
  const addClosed = (outer: number[], holes: number[][], isReefTop: boolean) => {
    if (isReefTop) return;
    const ring = decodeRing(outer);
    for (const box of closed) {
      const flip = (part: [number, number][]) => part.map(([lat, lon]) => [lon, lat] as [number, number]);
      const pools = holes
        .flatMap((flat) => clipRing(decodeRing(flat), box))
        .map(flip)
        .filter((hole) => hole.length >= 4 && ringAreaM2(hole) >= MIN_HOLE_M2);
      const rim = rims.find(({ wayId }) => wayId === box.wayId);
      for (const part of clipRing(ring, box)) {
        const cut = flip(part);
        if (cut.length < 4 || ringAreaM2(cut) < ROUTE_MIN_AREA_M2) continue;
        const own = pools.filter((hole) => hole.some(([lon, lat]) => pointInRing(lat, lon, part)));
        points += cut.length + own.reduce((sum, hole) => sum + hole.length, 0);
        const shape = [encodeRing(cut), ...own.map(encodeRing)];
        // A box over RIM_KM inside its outline is no wall of the flow layer, but the boat route keeps off it.
        if (rim && cut.some(([lon, lat]) => rimEdgeKm({ lat, lon }, rim.ring) <= RIM_KM)) byWay.set(rim.wayId, [...(byWay.get(rim.wayId) ?? []), shape]);
        else others.push(shape);
      }
    }
  };
  // Every zone's shape, for the reefs in the lagoons (lagoonReefs).
  const zones: Zone[] = [];
  for (const file of fs.readdirSync(dir)) {
    if (file === "index.json") continue;
    const tile = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as [number, ...number[][]][];
    for (const [classIndex, outer, ...holes] of tile) {
      addClosed(outer, holes, KINDS.has(overlay.classes[classIndex].name));
      zones.push({ rings: [outer, ...holes].map((flat) => decodeRing(flat)), top: KINDS.has(overlay.classes[classIndex].name) });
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
      const pools = poolsOf(holes, forFlow ? TOLERANCE_DEG : ROUTE_TOLERANCE_DEG);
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
    const shape = [encodeRing(ring.map(([lat, lon]) => [lon, lat]))];
    points += ring.length;
    if (near.length === 0) {
      // As an Atlas reef top that far in: no wall of the flow layer, but the boat route keeps off it.
      console.log(`Hand-traced reef ${name} is near no outline: for the boat route only`);
      others.push(shape);
    }
    for (const rim of near) byWay.set(rim.wayId, [...(byWay.get(rim.wayId) ?? []), shape]);
  }
  // Shallow lagoon reefs the Atlas maps as something else: for the lagoon's reefs, and for the boat route where data/shoals.json
  // lacks them (part of the rim's reef). Never rim walls: the gap walks go by the Atlas and the hand-traced reefs.
  for (const { rings: [outer, ...holes] } of readImageryReefs()) {
    const ring = decodeRing(outer);
    zones.push({ rings: [ring, ...holes.map((flat) => decodeRing(flat))], top: true });
    if (!shoals.has(shoalKey(ring))) others.push([outer, ...holes]);
  }
  others.push(...readImageryShallows());
  const pins = readCatalog().sites;
  const lagoon = new Map<string, number[][][]>();
  const banks = new Map<string, number[][][]>();
  for (const rim of rims) {
    const found = lagoonReefs(rim.ring, zones, pins);
    for (const [map, rings] of [[lagoon, found.reefs], [banks, found.banks]] as const) {
      points += rings.reduce((sum, ring) => sum + ring.length, 0);
      if (rings.length > 0) map.set(rim.wayId, rings.map((ring) => [encodeRing(ring)]));
    }
  }
  const sorted = (map: Map<string, number[][][]>) => Object.fromEntries([...map].sort(([a], [b]) => a.localeCompare(b)));
  const reefs = sorted(byWay);
  const out = path.join(process.cwd(), "data", "rim-reefs.json");
  const text = `${JSON.stringify({ source: "Allen Coral Atlas geomorphic zones (reef crest and reef flats), CC BY 4.0; plus reefs traced by hand from satellite imagery where the Atlas has a hole (data/sources/hand-traced-reefs.json)", reefs, lagoon: sorted(lagoon), banks: sorted(banks), others })}\n`;
  // As the app reads it, so an unclosed hand-traced ring stops here and not on the map.
  parseRimReefs(text);
  fs.writeFileSync(out, text);
  console.log(
    `${[...byWay.values()].reduce((sum, list) => sum + list.length, 0)} rim reef tops, ${points} points, on ` +
      `${byWay.size} outlines, ${[...lagoon.values()].reduce((sum, list) => sum + list.length, 0)} in the lagoons, ${[...banks.values()].reduce((sum, list) => sum + list.length, 0)} behind the rim and ${others.length} more for the boat route written to ${path.relative(process.cwd(), out)}`,
  );
}

/** A reef top's pools big enough to keep, simplified, as [lon, lat] rings. */
function poolsOf(holes: readonly number[][], tolerance: number): [number, number][][] {
  return holes.flatMap((flat) => {
    const hole = decodeRing(flat).map(([lat, lon]) => [lon, lat] as [number, number]);
    if (hole.length < 4 || ringAreaM2(hole) < MIN_HOLE_M2) return [];
    const kept = simplifyRing(hole, tolerance) as [number, number][];
    return kept.length < 4 ? [] : [kept];
  });
}

/**
 * The patch and ring reefs more than RIM_KM inside an outline, as [lon, lat] rings: every Atlas zone together, since
 * crest and flats alone leave a ring reef in pieces, drawn on a LAGOON_CELL_KM grid and each piece's outer edge walked. A ring
 * reef's own pool is no way through, so it is filled. The slope round its outside is left to the water, and so are the dive sites at its edge. `banks`
 * are the pieces reaching within BANK_KM of that line, most of them the inner part of a rim reef over RIM_KM thick: a gap's passage has to cut those as it cuts the rim.
 */
function lagoonReefs(outline: RimRing, zones: readonly Zone[], pins: readonly { lat: number; lon: number }[]): { reefs: [number, number][][]; banks: [number, number][][] } {
  const box = ringBox(outline);
  const stepLat = LAGOON_CELL_KM / KM_PER_DEG_LAT;
  const stepLon = LAGOON_CELL_KM / (KM_PER_DEG_LON * Math.cos((((box.south + box.north) / 2) * Math.PI) / 180));
  // An empty cell all round, so every walk stays on the grid.
  const south = box.south - 2 * stepLat;
  const west = box.west - 2 * stepLon;
  const rows = Math.ceil((box.north - south) / stepLat) + 2;
  const columns = Math.ceil((box.east - west) / stepLon) + 2;
  const mask = new Uint8Array(rows * columns);
  // Which of its cells are reef crest or flat, not slope or lagoon.
  const tops = new Uint8Array(rows * columns);
  for (const { rings: shape, top } of zones) {
    const [outer] = shape;
    if (!outer.some(([lat, lon]) => lat >= box.south && lat <= box.north && lon >= box.west && lon <= box.east)) continue;
    let [low, high] = [Infinity, -Infinity];
    for (const [lat] of outer) [low, high] = [Math.min(low, lat), Math.max(high, lat)];
    for (let row = Math.max(1, Math.floor((low - south) / stepLat)); row <= Math.min(rows - 2, Math.floor((high - south) / stepLat)); row += 1) {
      const lat = south + (row + 0.5) * stepLat;
      const cross: number[] = [];
      for (const ring of shape) {
        for (let index = 1; index < ring.length; index += 1) {
          const [[aLat, aLon], [bLat, bLon]] = [ring[index - 1], ring[index]];
          if (aLat > lat !== bLat > lat) cross.push(aLon + ((bLon - aLon) * (lat - aLat)) / (bLat - aLat));
        }
      }
      cross.sort((a, b) => a - b);
      for (let pair = 0; pair + 1 < cross.length; pair += 2) {
        const from = Math.max(1, Math.ceil((cross[pair] - west) / stepLon - 0.5));
        const to = Math.min(columns - 2, Math.ceil((cross[pair + 1] - west) / stepLon - 0.5) - 1);
        for (let column = from; column <= to; column += 1) {
          mask[row * columns + column] = 1;
          if (top) tops[row * columns + column] = 1;
        }
      }
    }
  }
  // Before the rim's part goes, so a bank is trimmed where the water is and not along the line it was cut at.
  const whole = mask.slice();
  for (let cell = 0; cell < mask.length; cell += 1) {
    if (!mask[cell]) continue;
    const at = { lat: south + (Math.floor(cell / columns) + 0.5) * stepLat, lon: west + ((cell % columns) + 0.5) * stepLon };
    const km = pointInRing(at.lat, at.lon, outline) ? rimEdgeKm(at, outline) : 0;
    mask[cell] = km <= RIM_KM ? 0 : km <= RIM_KM + BANK_KM ? NEAR : FAR;
  }
  // The pools: water no way out of but over reef (corner to corner counts as a way). Filled before the banks are trimmed,
  // or a ring reef's thin side would open and let the water into its pool.
  const open = new Uint8Array(mask.length);
  open[0] = 1;
  for (const queue = [0]; queue.length > 0; ) {
    const cell = queue.pop()!;
    const [row, column] = [Math.floor(cell / columns), cell % columns];
    for (let dr = -1; dr <= 1; dr += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        const next = (row + dr) * columns + column + dc;
        if (row + dr < 0 || row + dr >= rows || column + dc < 0 || column + dc >= columns || mask[next] || open[next]) continue;
        open[next] = 1;
        queue.push(next);
      }
    }
  }
  for (let cell = 0; cell < mask.length; cell += 1) if (!mask[cell] && !open[cell]) mask[cell] = whole[cell] = FAR;
  /** The connected cells round `start` in a grid, marked in `seen`. */
  const pieceAt = (grid: Uint8Array, seen: Uint8Array, start: number): number[] => {
    const piece = [start];
    seen[start] = 1;
    for (let index = 0; index < piece.length; index += 1) {
      for (const next of [piece[index] - 1, piece[index] + 1, piece[index] - columns, piece[index] + columns]) {
        if (!grid[next] || seen[next]) continue;
        seen[next] = 1;
        piece.push(next);
      }
    }
    return piece;
  };
  // Split the mask: `far` the reefs drawn as they are, `near` the banks less BANK_TRIM_CELLS all round, and `thin` the
  // parts of the banks too thin to trim, as they are.
  const far = new Uint8Array(mask.length);
  const near = new Uint8Array(mask.length);
  const thin = new Uint8Array(mask.length);
  const sorted = new Uint8Array(mask.length);
  /** Takes the slope off a lagoon reef: up to SLOPE_CELLS in from the water, as far as no crest or flat is mapped. */
  const peel = (piece: number[]) => {
    for (let round = 0; round < SLOPE_CELLS; round += 1) {
      const edge = piece.filter((cell) => far[cell] && !tops[cell] && [1, -1, columns, -columns].some((step) => !far[cell + step]));
      for (const cell of edge) far[cell] = 0;
    }
  };
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || sorted[start]) continue;
    const piece = pieceAt(mask, sorted, start);
    if (!piece.some((cell) => mask[cell] === NEAR)) {
      // Too small to keep, before its slope goes.
      if (piece.length * LAGOON_CELL_KM * LAGOON_CELL_KM * 1e6 < LAGOON_MIN_AREA_M2) continue;
      for (const cell of piece) far[cell] = 1;
      peel(piece);
      continue;
    }
    const square: number[] = [];
    for (let dr = -BANK_TRIM_CELLS; dr <= BANK_TRIM_CELLS; dr += 1) {
      for (let dc = -BANK_TRIM_CELLS; dc <= BANK_TRIM_CELLS; dc += 1) square.push(dr * columns + dc);
    }
    for (const cell of piece) if (square.every((step) => whole[cell + step])) near[cell] = 1;
    for (const cell of piece) if (!square.some((step) => near[cell + step])) thin[cell] = 1;
  }
  // A dive site at a reef's edge is water: no wall within PIN_KM of its pin, nor of a bank within twice that (the flow
  // layer walls every cell a bank's edge touches). A reef that would lose over half of its walls so keeps them all
  // (Banana Reef): the water round it is near enough. Counted over the whole reef, since the parts a bank falls into are
  // slivers of it. Deep inside a wide reef (Fihal Faru) the hole is a pool, and filled.
  const pinKm = new Float64Array(mask.length).fill(Infinity);
  for (const pin of pins) {
    const [y, x] = [(pin.lat - south) / stepLat - 0.5, (pin.lon - west) / stepLon - 0.5];
    const reach = Math.ceil((2 * PIN_KM) / LAGOON_CELL_KM);
    for (let row = Math.max(0, Math.round(y) - reach); row <= Math.min(rows - 1, Math.round(y) + reach); row += 1) {
      for (let column = Math.max(0, Math.round(x) - reach); column <= Math.min(columns - 1, Math.round(x) + reach); column += 1) {
        const cell = row * columns + column;
        pinKm[cell] = Math.min(pinKm[cell], Math.hypot(row - y, column - x) * LAGOON_CELL_KM);
      }
    }
  }
  const opened = new Uint8Array(mask.length);
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || opened[start] || pinKm[start] > 2 * PIN_KM) continue;
    const walls = pieceAt(mask, opened, start).filter((cell) => far[cell] || near[cell] || thin[cell]);
    const lost = walls.filter((cell) => pinKm[cell] <= (far[cell] ? PIN_KM : 2 * PIN_KM));
    if (lost.length <= walls.length / 2) for (const cell of lost) far[cell] = near[cell] = thin[cell] = 0;
  }
  /** The outer edge of each piece of `minAreaM2` or more as a ring. */
  const trace = (grid: Uint8Array, minAreaM2: number): [number, number][][] => {
    const found: [number, number][][] = [];
    const seen = new Uint8Array(grid.length);
    for (let start = 0; start < grid.length; start += 1) {
      if (!grid[start] || seen[start]) continue;
      pieceAt(grid, seen, start);
      // Along the piece's outer edge with the reef on the left, from the bottom left corner of its first cell (the
      // lowest row's westmost, so that corner is on the outer edge), taking the leftmost way at each corner.
      const reef = (row: number, column: number) => grid[row * columns + column] !== 0;
      const [row0, column0] = [Math.floor(start / columns), start % columns];
      let [row, column, east, north] = [row0, column0, 1, 0];
      const edge: [number, number][] = [[column, row]];
      do {
        [row, column] = [row + north, column + east];
        edge.push([column, row]);
        // The two cells ahead of this corner: left and right of the way it was walked.
        const left = reef(row + (north - 1 + east) / 2, column + (east - 1 - north) / 2);
        const right = reef(row + (north - 1 - east) / 2, column + (east - 1 + north) / 2);
        if (!left) [east, north] = [-north, east];
        else if (right) [east, north] = [north, -east];
      } while (row !== row0 || column !== column0);
      const ring = edge.map(([x, y]) => [west + x * stepLon, south + y * stepLat] as [number, number]);
      if (ringAreaM2(ring) < minAreaM2) continue;
      const simple = simplifyRing(ring, TOLERANCE_DEG) as [number, number][];
      found.push(simple.length >= 4 ? simple : ring);
    }
    return found;
  };
  // A trimmed bank is smaller than its reef, so all of what is left of it is kept.
  return { reefs: trace(far, MIN_AREA_M2), banks: [...trace(near, 0), ...trace(thin, LAGOON_MIN_AREA_M2)] };
}

main();
