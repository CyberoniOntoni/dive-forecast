import fs from "fs";
import path from "path";

/** A stretch of rim the Atlas' zones close though it maps no crest or reef flat across it. */
export type ClosedGap = { name: string; wayId: string; south: number; west: number; north: number; east: number };

/** data/sources/closed-gaps.json, read by scripts/rim-reefs.ts and scripts/outline-gaps.ts. No file means none. */
export function readClosedGaps(root: string = process.cwd()): ClosedGap[] {
  const file = path.join(root, "data", "sources", "closed-gaps.json");
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as { closed: ClosedGap[] }).closed : [];
}
