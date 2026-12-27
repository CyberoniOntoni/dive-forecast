import { readDataFileIfPresent } from "./data-files";

/** A shorter break between crest is a map crack, not a channel. */
export const OPENING_MIN_M = 100;

/** Crest shorter than this does not split two openings. It is a sliver, not a wall. */
export const SHOULDER_MIN_M = 100;

/** A crest point closer than this to a gap end is that shoulder. */
export const SHOULDER_MATCH_M = 150;

/** A longer bare arc is open coast, not one channel. */
export const OPENING_MAX_M = 3000;

/** Coverage of reef crest along one atoll rim, in metres from the start of the outline. */
export type CrestArc = { startM: number; endM: number };

export type CrestGap = {
  kind: "opening" | "open-coast";
  /** Along-rim position where the previous crest ends. */
  startM: number;
  /** Along-rim position where the next crest begins. */
  endM: number;
  /** Along-rim separation. The stored width is the straight mouth, measured from the crest points. */
  alongM: number;
  wrapped: boolean;
};

/**
 * Breaks between reef-crest coverage on a closed rim.
 * Arcs may wrap (endM < startM). Arcs, and gaps between them, shorter than SHOULDER_MIN_M are joined.
 * Crest on only one stretch still leaves the bare rest of the rim. That rest is open coast when it is
 * longer than OPENING_MAX_M.
 */
export function openingsFromCrestArcs(arcs: readonly CrestArc[], perimeterM: number): CrestGap[] {
  if (perimeterM <= 0) return [];
  const walls = mergeWalls(arcs, perimeterM).filter((wall) => wall.end - wall.start >= SHOULDER_MIN_M);
  if (walls.length === 0) {
    return [{ kind: "open-coast", startM: 0, endM: perimeterM, alongM: perimeterM, wrapped: false }];
  }

  const gaps: CrestGap[] = [];
  for (let index = 0; index < walls.length; index += 1) {
    const wall = walls[index];
    const next = walls[(index + 1) % walls.length];
    // The last wall meets the first one a lap on, and may itself run past the start of the walk.
    const alongM = next.start + (index === walls.length - 1 ? perimeterM : 0) - wall.end;
    if (alongM < OPENING_MIN_M) continue;
    gaps.push({
      kind: alongM > OPENING_MAX_M ? "open-coast" : "opening",
      startM: normalize(wall.end, perimeterM),
      endM: next.start,
      alongM,
      wrapped: normalize(wall.end, perimeterM) > next.start,
    });
  }
  return gaps;
}

type Interval = { start: number; end: number };

function mergeWalls(arcs: readonly CrestArc[], perimeterM: number): Interval[] {
  const pieces: Interval[] = [];
  for (const arc of arcs) {
    const start = normalize(arc.startM, perimeterM);
    const end = normalize(arc.endM, perimeterM);
    const length = end >= start ? end - start : perimeterM - start + end;
    if (length < SHOULDER_MIN_M) continue;
    if (end < start) {
      pieces.push({ start, end: perimeterM });
      if (end > 0) pieces.push({ start: 0, end });
    } else {
      pieces.push({ start, end });
    }
  }
  pieces.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Interval[] = [];
  for (const piece of pieces) {
    const last = merged[merged.length - 1];
    if (!last || piece.start - last.end >= SHOULDER_MIN_M) merged.push({ ...piece });
    else last.end = Math.max(last.end, piece.end);
  }
  if (merged.length >= 2) {
    const first = merged[0];
    const last = merged[merged.length - 1];
    if (first.start + perimeterM - last.end < SHOULDER_MIN_M) {
      // One wall over the start of the walk: it begins where the last piece does and ends past the full lap.
      last.end = perimeterM + first.end;
      merged.shift();
    }
  }
  return merged;
}

/** Whether an arc starts or ends within SHOULDER_MATCH_M of `atM`, measured round the rim, so over its start too. */
export function arcTouches(arc: CrestArc, atM: number, perimeterM: number): boolean {
  return [arc.startM, arc.endM].some((edge) => {
    const apart = normalize(edge - atM, perimeterM);
    return Math.min(apart, perimeterM - apart) < SHOULDER_MATCH_M;
  });
}

/** True when the straight width is inside the planform window. */
export function isCountedMouth(mouth: { widthM: number }): boolean {
  return mouth.widthM >= OPENING_MIN_M && mouth.widthM <= OPENING_MAX_M;
}

function normalize(distanceM: number, perimeterM: number): number {
  const mod = distanceM % perimeterM;
  return mod < 0 ? mod + perimeterM : mod;
}

/** A reef-crest gap in one atoll's outline (data/openings.json), keyed to that outline by its OSM way id. */
export type ReefOpening = {
  lat: number;
  lon: number;
  widthM: number;
  wayId: string;
  atollIds: string[];
  reefFlatBridges?: boolean;
  /**
   * Where the gap meets its outline, when its middle lies too far inside for its width to reach it: for a hand-traced
   * cut the outline's point nearest its middle, for a walked gap the clear water on the outline in front of it (rimMouth,
   * lib/outline-gaps.ts). The sea state, which tests where a ray crosses the outline, and the boat route read the mouth here.
   */
  rimLat?: number;
  rimLon?: number;
  /** How wide the clear water is there, never more than the gap: on every walked gap met at the outline, never on a hand-traced cut. */
  rimWidthM?: number;
  /**
   * A hand-traced channel's own axis toward the lagoon, degrees, where the outline crosses its mouth at another angle
   * (Fiyoaree, 31°). Absent: the outline's inward normal.
   */
  inwardDeg?: number;
  /** The middle of a hand-traced cut, [lat, lon] from the open sea to the lagoon, which the boat route follows. */
  line?: [number, number][];
};

let loadedOpenings: ReefOpening[] | null = null;
let loadedSeaOpenings: ReefOpening[] | null = null;

/**
 * The reef-crest mouths in data/openings.json, as the sea state's shelter reads them. A missing file means no mouths:
 * every rim crossing is reef. Any other read or parse error, or a mouth of the wrong shape, throws and is read again
 * on the next call, as readRims does, so a corrupt file never passes for an atoll with no gaps.
 */
export function readOpenings(): ReefOpening[] {
  if (loadedOpenings) return loadedOpenings;
  const text = readDataFileIfPresent("openings.json");
  if (text === null) {
    loadedOpenings = [];
    return loadedOpenings;
  }
  loadedOpenings = parseOpenings(text);
  return loadedOpenings;
}

/**
 * The mouths as the sea state reads them: readOpenings, and the reef-flat sills a hand-traced cut runs through (kept in
 * the file under sillsReplaced, `cutThrough`). The cut is the channel, but swell still comes over the sill either side.
 */
export function readSeaOpenings(): ReefOpening[] {
  if (loadedSeaOpenings) return loadedSeaOpenings;
  const text = readDataFileIfPresent("openings.json");
  loadedSeaOpenings = text === null ? [] : [...parseOpenings(text), ...parseCutSills(text)];
  return loadedSeaOpenings;
}

/** The reef-flat sills of an openings file's text that a hand-traced cut runs through. */
export function parseCutSills(text: string): ReefOpening[] {
  const { sillsReplaced } = JSON.parse(text) as { sillsReplaced?: unknown };
  if (sillsReplaced === undefined) return [];
  if (!Array.isArray(sillsReplaced)) throw new Error("openings.json: sillsReplaced is not a list");
  return parseOpenings(JSON.stringify({ openings: sillsReplaced.filter((row) => isRecord(row) && row.cutThrough === true) }));
}

/** The mouths in an openings file's text. Each needs a finite position, a positive width, its outline's way id and atolls. */
export function parseOpenings(text: string): ReefOpening[] {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("openings.json: not an object");
  if (!Array.isArray(parsed.openings)) throw new Error("openings.json: openings is not a list");
  return parsed.openings.map((item: unknown, index: number) => {
    const problem = openingProblem(item);
    if (problem) throw new Error(`openings.json: opening ${index} ${problem}`);
    const opening = item as Record<string, unknown>;
    return {
      lat: opening.lat as number,
      lon: opening.lon as number,
      widthM: opening.widthM as number,
      wayId: opening.wayId as string,
      atollIds: [...(opening.atollIds as string[])],
      reefFlatBridges: opening.reefFlatBridges === true,
      ...(opening.rimLat != null ? { rimLat: opening.rimLat as number, rimLon: opening.rimLon as number } : {}),
      ...(opening.rimWidthM != null ? { rimWidthM: opening.rimWidthM as number } : {}),
      ...(opening.inwardDeg != null ? { inwardDeg: opening.inwardDeg as number } : {}),
      ...(opening.line != null ? { line: opening.line as [number, number][] } : {}),
    };
  });
}

function openingProblem(item: unknown): string | null {
  if (!isRecord(item)) return "is not an object";
  const { lat, lon, widthM, wayId, atollIds, reefFlatBridges, rimLat, rimLon, rimWidthM, inwardDeg, line } = item;
  if (typeof lat !== "number" || !Number.isFinite(lat) || Math.abs(lat) > 90) return "has no valid lat";
  if (typeof lon !== "number" || !Number.isFinite(lon) || Math.abs(lon) > 180) return "has no valid lon";
  if (typeof widthM !== "number" || !Number.isFinite(widthM) || widthM <= 0) return "has no positive widthM";
  if (typeof wayId !== "string" || wayId.length === 0) return "has no wayId";
  if (!Array.isArray(atollIds) || atollIds.length === 0 || !atollIds.every((id) => typeof id === "string" && id.length > 0)) {
    return "has no atollIds";
  }
  if (reefFlatBridges !== undefined && typeof reefFlatBridges !== "boolean") return "has a reefFlatBridges that is not true or false";
  if ((rimLat !== undefined || rimLon !== undefined) && !(Number.isFinite(rimLat) && Number.isFinite(rimLon))) return "has no valid rimLat and rimLon";
  if (rimWidthM !== undefined && !(typeof rimWidthM === "number" && rimWidthM > 0 && rimWidthM <= widthM && rimLat !== undefined)) return "has no valid rimWidthM";
  if (inwardDeg !== undefined && !(typeof inwardDeg === "number" && inwardDeg >= 0 && inwardDeg < 360)) return "has no valid inwardDeg";
  if (line !== undefined && !(Array.isArray(line) && line.length >= 2 && line.every((point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)))) {
    return "has no valid line";
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
