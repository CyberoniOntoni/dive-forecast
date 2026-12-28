import fs from "fs";
import path from "path";

/**
 * The shallow lagoon reefs of data/sources/imagery-reefs.json, which the Allen Coral Atlas maps as slope, plateau or not at
 * all: each its outer ring, then any pools, in the map tiles' encoding (decodeRing in lib/atlas-overlays.ts). Read as
 * reef tops by scripts/shoals.ts and scripts/rim-reefs.ts. No file means none.
 */
export function readImageryReefs(root: string = process.cwd()): number[][][] {
  const file = path.join(root, "data", "sources", "imagery-reefs.json");
  if (!fs.existsSync(file)) return [];
  return (JSON.parse(fs.readFileSync(file, "utf8")) as { reefs: { rings: number[][] }[] }).reefs.map(({ rings }) => rings);
}
