import fs from "fs";
import path from "path";

/**
 * The shallow lagoon reefs of data/sources/imagery-reefs.json, which the Allen Coral Atlas maps as slope, plateau or not at
 * all, less what it does map as a reef top or sand shallow: each its outer ring, then any pools, in the map tiles'
 * encoding (decodeRing in lib/atlas-overlays.ts); `fringe` marks the edge of a reef the Atlas maps for the rest. Read as
 * reef tops by scripts/shoals.ts and scripts/rim-reefs.ts. No file means none.
 */
export type ImageryReef = { rings: number[][]; fringe?: true };

export function readImageryReefs(root: string = process.cwd()): ImageryReef[] {
  const file = path.join(root, "data", "sources", "imagery-reefs.json");
  if (!fs.existsSync(file)) return [];
  return (JSON.parse(fs.readFileSync(file, "utf8")) as { reefs: ImageryReef[] }).reefs;
}

/**
 * The shallows left where data/sources/imagery-islands.json drops an OpenStreetMap island, in no reef or shoal list otherwise:
 * reef, sand and washed-away islands under water, some of it several metres down. Only for the boat route, which keeps off them. No file or list means none.
 */
export function readImageryShallows(root: string = process.cwd()): number[][][] {
  const file = path.join(root, "data", "sources", "imagery-reefs.json");
  if (!fs.existsSync(file)) return [];
  return (JSON.parse(fs.readFileSync(file, "utf8")) as { shallows?: number[][][] }).shallows ?? [];
}
