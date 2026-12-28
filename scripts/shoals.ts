import fs from "fs";
import path from "path";
import { ATLAS_OVERLAYS, decodeRing, ringAreaM2 } from "../lib/atlas-overlays";
import { allRims, pointInRing, rimEdgeKm, ringBox, type RimRing } from "../lib/rim";
import type { ShoalKind } from "../lib/shoals";
import { readImageryReefs } from "./imagery-reefs";

/**
 * Builds data/shoals.json for the sea state: the shallow reef tops and sand shallows inside each atoll's lagoon, from
 * the Allen Coral Atlas reef zones already built for the map (public/overlays/reef-zones; npm run atlas-overlays).
 *
 *   npm run shoals
 *
 * Reef Crest and Outer and Inner Reef Flat are reef tops, awash or a metre or two down at low tide ("reef"); Shallow
 * Lagoon is sand a few metres down ("shallow"). Only shoals inside an outline are kept, and not the rim's own reef:
 * a shoal within RIM_TOUCH_KM of the outline, and every shoal that touches one of those in turn, is part of the rim,
 * whose reef the ray tracer already counts where a ray crosses the outline. The shallow reefs the Atlas maps as something
 * else or not at all (data/sources/imagery-reefs.json) are added as reef tops, the same way. Rerun after the overlays,
 * that file or rims change.
 */

const KINDS: Record<string, ShoalKind> = {
  "Reef Crest": "reef",
  "Outer Reef Flat": "reef",
  "Inner Reef Flat": "reef",
  "Shallow Lagoon": "shallow",
};
/** A shoal this close to its atoll's outline is the rim's own reef. */
const RIM_TOUCH_KM = 0.1;
/** Two shoals whose outlines come this close are one reef. */
const JOIN_KM = 0.03;
/** Pools in a shoal from this size are kept, for the boat route: one cell of its grid. */
const POOL_MIN_M2 = 2500;

/** partOfRim: the shoal is the rim's own reef (near the outline, or joined to a shoal that is). */
type Candidate = { kind: ShoalKind; ring: RimRing; pools: RimRing[]; wayId: string; partOfRim: boolean; imagery: boolean };

function main(): void {
  const overlay = ATLAS_OVERLAYS.reefZones;
  const dir = path.join(process.cwd(), "public", overlay.path);
  const rims = [...allRims()];
  const candidates: Candidate[] = [];
  const add = (kind: ShoalKind, outer: readonly number[], holes: readonly number[][], imagery = false) => {
    const ring = decodeRing(outer);
    if (ring.length < 4) return;
    const owner = rims.find(([, rim]) => ring.every(([lat, lon]) => pointInRing(lat, lon, rim)));
    if (!owner) return;
    const partOfRim = ring.some(([lat, lon]) => rimEdgeKm({ lat, lon }, owner[1]) <= RIM_TOUCH_KM);
    const pools = holes.map(decodeRing).filter((pool) => pool.length >= 4 && ringAreaM2(pool) >= POOL_MIN_M2);
    candidates.push({ kind, ring, pools, wayId: owner[0], partOfRim, imagery });
  };
  for (const file of fs.readdirSync(dir)) {
    if (file === "index.json") continue;
    const tile = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as [number, ...number[][]][];
    for (const [classIndex, outer, ...holes] of tile) {
      const kind = KINDS[overlay.classes[classIndex].name];
      if (kind) add(kind, outer, holes);
    }
  }
  // A fringe is the edge of a reef the Atlas maps already, which cuts the swell on its own: a second shoal would cut it twice.
  for (const { rings: [outer, ...holes], fringe } of readImageryReefs()) if (!fringe) add("reef", outer, holes, true);

  // Spread "rim" to every shoal joined to one: the rim's flats run on into its reef crest, back reef and sand.
  const bucketDeg = 0.002;
  const buckets = new Map<string, number[]>();
  const key = (lat: number, lon: number) => `${Math.floor(lat / bucketDeg)},${Math.floor(lon / bucketDeg)}`;
  candidates.forEach(({ ring }, index) => {
    for (const [lat, lon] of ring) {
      const at = key(lat, lon);
      const list = buckets.get(at);
      if (!list) buckets.set(at, [index]);
      else if (list[list.length - 1] !== index) list.push(index);
    }
  });
  const queue = candidates.flatMap((candidate, index) => (candidate.partOfRim ? [index] : []));
  while (queue.length > 0) {
    const from = candidates[queue.pop() as number];
    // An imagery reef beside the rim is no bridge: the Atlas's own lagoon reefs beyond it stay shoals.
    if (from.imagery) continue;
    for (const [lat, lon] of from.ring) {
      const row = Math.floor(lat / bucketDeg);
      const column = Math.floor(lon / bucketDeg);
      for (let dRow = -1; dRow <= 1; dRow += 1) {
        for (let dColumn = -1; dColumn <= 1; dColumn += 1) {
          for (const index of buckets.get(`${row + dRow},${column + dColumn}`) ?? []) {
            const next = candidates[index];
            if (next.partOfRim || !touches(from.ring, next.ring)) continue;
            next.partOfRim = true;
            queue.push(index);
          }
        }
      }
    }
  }

  const kept = candidates.filter((candidate) => !candidate.partOfRim);
  // An imagery reef and the reef tops it touches or that stand in its pool are one reef, though each stays a shoal of
  // its own for the boat route: `joined` tells the ray tracer to cut the swell once where they line up.
  const joinedTo = kept.map((own, index) => {
    if (!own.imagery) return [];
    return kept.flatMap((other, at) => {
      if (at === index || other.kind !== "reef" || (other.imagery && at > index)) return [];
      if (!boxesMeet(own.ring, other.ring)) return [];
      return pointInRing(...other.ring[0], own.ring) || pointInRing(...own.ring[0], other.ring) || touches(own.ring, other.ring) ? [at] : [];
    });
  });
  const rounded = (ring: RimRing) => ring.map(([lat, lon]) => [round(lat), round(lon)]);
  const shoals = kept.map(({ kind, ring, pools }, index) => ({
    kind,
    ring: rounded(ring),
    ...(pools.length > 0 ? { pools: pools.map(rounded) } : {}),
    ...(joinedTo[index].length > 0 ? { joined: joinedTo[index] } : {}),
  }));
  const out = path.join(process.cwd(), "data", "shoals.json");
  fs.writeFileSync(out, `${JSON.stringify({ source: "Allen Coral Atlas geomorphic zones, CC BY 4.0; plus shallow reefs traced from Sentinel-2 imagery (contains modified Copernicus Sentinel data; data/sources/imagery-reefs.json)", shoals })}\n`);
  const perAtoll = new Map<string, number>();
  for (const { wayId } of kept) perAtoll.set(wayId, (perAtoll.get(wayId) ?? 0) + 1);
  console.log(
    `${candidates.length} shoals inside outlines, ${candidates.length - kept.length} part of a rim; ` +
      `${kept.length} (${kept.filter((item) => item.kind === "reef").length} reef, ` +
      `${kept.filter((item) => item.kind === "shallow").length} shallow) in ${perAtoll.size} lagoons written to ` +
      path.relative(process.cwd(), out),
  );
}

/** Whether some point of either outline comes within JOIN_KM of the other outline. */
function touches(a: RimRing, b: RimRing): boolean {
  return a.some(([lat, lon]) => rimEdgeKm({ lat, lon }, b) <= JOIN_KM) || b.some(([lat, lon]) => rimEdgeKm({ lat, lon }, a) <= JOIN_KM);
}

/** Whether the boxes round two outlines come within about JOIN_KM of each other. */
function boxesMeet(a: RimRing, b: RimRing): boolean {
  const slack = 0.0004;
  const [boxA, boxB] = [ringBox(a), ringBox(b)];
  return boxA.south < boxB.north + slack && boxB.south < boxA.north + slack && boxA.west < boxB.east + slack && boxB.west < boxA.east + slack;
}

function round(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}

main();
