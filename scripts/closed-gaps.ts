import fs from "fs";
import path from "path";

/** A box on an outline in which every Atlas zone counts as reef top, not only reef crest and flats. */
export type ZoneBox = { name: string; wayId: string; south: number; west: number; north: number; east: number };

/**
 * data/sources/closed-gaps.json, read by scripts/rim-reefs.ts and scripts/outline-gaps.ts. No file means none.
 * `closed`: where the zones close the rim though no crest or reef flat is mapped across, so no gap has its middle there.
 * `reefs`: rim reefs mapped only or mostly as the other zones, with real gaps beside them.
 */
export function readClosedGaps(root: string = process.cwd()): { closed: ZoneBox[]; reefs: ZoneBox[] } {
  const file = path.join(root, "data", "sources", "closed-gaps.json");
  if (!fs.existsSync(file)) return { closed: [], reefs: [] };
  const { closed = [], reefs = [] } = JSON.parse(fs.readFileSync(file, "utf8")) as { closed?: ZoneBox[]; reefs?: ZoneBox[] };
  return { closed, reefs };
}
