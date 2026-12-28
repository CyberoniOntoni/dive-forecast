import { ringProblem, type RimRing } from "./rim";
import { readDataFileIfPresent } from "./data-files";

/**
 * Islands (data/islands.json, from OpenStreetMap land polygons; npm run islands). Land stops swell outright, and an
 * island with trees also takes the wind off the water behind it.
 */
export type Island = { areaHa: number; ring: RimRing; handTraced?: true; wooded?: true };

/**
 * Islands at least this big are taken to carry trees and so to shelter the water behind them from the wind. OSM's
 * land polygons say nothing of cover; the smallest islands are mostly bare sand. A first guess. Traced land
 * (`handTraced`) is mostly fresh reclaimed sand or a bare sandbank, so it counts only where the imagery shows it green
 * (`wooded`, set by data/sources/imagery-islands.json).
 */
export const WOODED_MIN_HA = 1;

/** Whether an island carries trees: OSM land of WOODED_MIN_HA or more, and traced land that size marked wooded. */
export function isWooded(island: Island): boolean {
  return (!island.handTraced || island.wooded === true) && island.areaHa >= WOODED_MIN_HA;
}

let loadedIslands: Island[] | null = null;
let loadedPiers: RimRing[] | null = null;

/**
 * The islands in data/islands.json. A missing file means no islands. Any other read or parse error, or an island of
 * the wrong shape, throws and is read again on the next call, as readRims and readOpenings do.
 */
export function readIslands(): Island[] {
  if (loadedIslands) return loadedIslands;
  const text = readDataFileIfPresent("islands.json");
  if (text === null) {
    loadedIslands = [];
    return loadedIslands;
  }
  loadedIslands = parseIslands(text);
  return loadedIslands;
}

/**
 * The bridge piers in data/islands.json (`piers`): water and swell pass between them, so they are no islands, but a boat
 * must not be sent into one. Only the boat route reads them. Errors as readIslands; a file without the list has none.
 */
export function readPiers(): RimRing[] {
  if (loadedPiers) return loadedPiers;
  const text = readDataFileIfPresent("islands.json");
  loadedPiers = text === null ? [] : parsePiers(text);
  return loadedPiers;
}

/** The bridge piers in an islands file's text, each a closed ring as an island's. */
export function parsePiers(text: string): RimRing[] {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("islands.json: not an object");
  const { piers = [] } = parsed;
  if (!Array.isArray(piers)) throw new Error("islands.json: piers is not a list");
  return piers.map((ring: unknown, index: number) => {
    const problem = ringProblem(ring);
    if (problem) throw new Error(`islands.json: pier ${index} ring ${problem}`);
    return ring as RimRing;
  });
}

/** The islands in an islands file's text. Each needs a non-negative area and a closed ring of finite [lat, lon] pairs. */
export function parseIslands(text: string): Island[] {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("islands.json: not an object");
  if (!Array.isArray(parsed.islands)) throw new Error("islands.json: islands is not a list");
  return parsed.islands.map((item: unknown, index: number) => {
    const problem = islandProblem(item);
    if (problem) throw new Error(`islands.json: island ${index} ${problem}`);
    const island = item as { areaHa: number; ring: RimRing; handTraced?: unknown; wooded?: unknown };
    return island.handTraced === true
      ? { areaHa: island.areaHa, ring: island.ring, handTraced: true, ...(island.wooded === true ? { wooded: true as const } : {}) }
      : { areaHa: island.areaHa, ring: island.ring };
  });
}

function islandProblem(item: unknown): string | null {
  if (!isRecord(item)) return "is not an object";
  const { areaHa, ring } = item;
  if (typeof areaHa !== "number" || !Number.isFinite(areaHa) || areaHa < 0) return "has no valid areaHa";
  const problem = ringProblem(ring);
  return problem && `ring ${problem}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
