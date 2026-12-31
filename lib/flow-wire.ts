/**
 * How the map's current-flow layer gets its field from the server, and the speed scale both sides use. Shared by
 * lib/flow-field.ts (server) and lib/flow-layer.ts (browser), so it holds no server code.
 */
import { parseWall } from "./forecast";
import type { Strength } from "./types";

/** One atoll's ingredients for the flow animation at one hour. Speeds are knots, as east and north components. */
export type FlowAtoll = {
  /** The outline's OSM way id: the key getFlowShapes takes for the outline, islands and reef tops. */
  wayId: string;
  atollId: string;
  /** The outline's box, so the map builds only atolls near the view. Absent in fields saved before it was added. */
  box?: { south: number; north: number; west: number; east: number };
  /**
   * The lagoon model's flow (lib/lagoon-flow.ts) on a grid over the outline's box, row 0 at the south, column 0 at
   * the west, cell centres half a step in. Defined on both sides of the outline; the map uses it inside only. Null
   * when fewer than half the rim's openings have this hour.
   */
  lagoon: {
    south: number;
    west: number;
    stepLat: number;
    stepLon: number;
    rows: number;
    columns: number;
    /** Each cell's east and north speed, one signed byte each in FLOW_QUANTUM_KN steps, base64 (encodeVectors). */
    vectors: string;
  } | null;
  /** The ocean model's surface current at the ring sample points, 3 km off the outline. */
  ocean: { lat: number; lon: number; east: number; north: number }[];
  /**
   * Catalog sites whose water crosses the rim (passes, channel thilas, corners): the only gates in the reef. Each with
   * its width in metres (the published section's, else the Allen Coral Atlas measure), or null when neither is known.
   */
  channels: { id: string; widthM: number | null }[];
  /**
   * Catalog sites whose current runs along the reef (outer walls, strait walls). Near each one's pin the map turns the
   * water along the reef to that site's own forecast, blended with the along-reef model at the ring points (`reef`).
   */
  walls: string[];
  /** Every reef gap of the outline with its flow this hour (lib/flow-gaps.ts). Absent in fields saved before it. */
  gaps?: FlowGap[];
  /** The current along the outer reef at the ring points this hour (lib/flow-gaps.ts). Absent in old fields. */
  reef?: FlowReef[];
  /** The outline's open stretches, where its lagoon was solved as one body of water (lib/basin.ts); absent where not. */
  rim?: FlowRim[];
};

/**
 * A reef gap's flow: its middle, width, where the water heads (inward normal for a flood, outward for an ebb) and how
 * fast, knots. `siteIds` are the catalog channel sites in it, and pins added in the app
 * where a report teaches it (withReportedPins in lib/flow-field.ts), whose own forecast the map shows there instead.
 */
export type FlowGap = {
  lat: number;
  lon: number;
  widthM: number;
  headingDeg: number;
  knots: number;
  siteIds: string[];
  /** Only on a gap slowed for its width (wideGapShare in lib/flow-gaps.ts): its speed before that, knots. */
  bandKnots?: number;
  /**
   * The size of its section, m², where its lagoon was solved as one body of water (lib/basin.ts), and the section's mean
   * speed, knots: the two give the water it carries, and the map makes the flow round it add up. `knots` stays the
   * band's speed there too, since app builds up to 1.0.12 read nothing else.
   */
  areaM2?: number;
  meanKnots?: number;
  /** With areaM2: whether the water runs in. */
  inward?: boolean;
};

/** A stretch of open rim, no reef or channel on it: its middle, length, the depth it was taken at and its speed, knots, positive in. */
export type FlowRim = { lat: number; lon: number; lengthM: number; depthM: number; knots: number };

/**
 * The current along the outer reef at a point on the outline, knots: positive runs with the outline's inward normal
 * turned 90° clockwise (the along-reef model's "incoming"), negative the other way. That way round is the same all
 * round an outline, so the map can blend neighbouring points across a corner.
 */
export type FlowReef = {
  lat: number;
  lon: number;
  knots: number;
  /**
   * The water crossing the outline here, knots, positive inward: the channel model (forecastHours) on this point's own
   * series along its inward normal, at its band speed, as a gap there would run. The map uses it across open rim, where
   * no reef stops the exchange. Absent in fields saved before it was added.
   */
  across?: number;
};

/**
 * One hour's flow. `missing` counts the outlines left out (series not cached yet, or a failure), so a partial field
 * is kept only briefly and asked for again; absent in fields saved before it was added.
 */
export type FlowFieldView = {
  time: string;
  atolls: FlowAtoll[];
  missing?: number;
  /**
   * Islands outside every outline, and those of an outline left out this hour (`missing`), as boxes, for the open sea
   * between the atolls (water stops there). An outline left out is not boxed. Absent in fields saved before it was added.
   */
  land?: { south: number; north: number; west: number; east: number }[];
  /** The ocean model's surface current over the whole chain (lib/ocean-grid.ts). Absent while it is not fetched yet, and in older fields. */
  sea?: FlowSea;
};

/**
 * The ocean model's current on an even grid, row 0 at the south, column 0 at the west, cell centres half a step in.
 * `vectors` as in FlowAtoll.lagoon, times `scale`: the open sea runs past the 3.2 knots its bytes reach.
 */
export type FlowSea = {
  south: number;
  west: number;
  stepLat: number;
  stepLon: number;
  rows: number;
  columns: number;
  scale: number;
  vectors: string;
};

/**
 * This visitor had many hours' flow made from scratch in the last minute: no more until some of them are a minute old.
 * Thrown by the server's build and, for its 429, by the web map's load, which asks again by itself after the wait.
 */
export class FlowLimited extends Error {
  override readonly name = "FlowLimited";
}

/** How long to wait before asking for the hour again. */
export const FLOW_LIMITED_RETRY_MS = 15_000;

/** By name, not instanceof: a bundle can hold the class twice. */
export const isFlowLimited = (error: unknown): boolean => error instanceof Error && error.name === "FlowLimited";

/**
 * The map's speed for each forecast band, knots: the boat route's (lib/route-current.ts), with slack barely moving and
 * very strong inside its own class of the map (FLOW_CLASSES).
 */
export const FLOW_KNOTS: Record<Strength, number> = { slack: 0.1, mild: 1.2, strong: 3, too_strong: 5 };

/** Metres per second to knots. */
export const KNOTS_PER_MS = 1.943844;

/** The wall string for parseWall's milliseconds (its inverse). */
const wallAtMs = (ms: number) => new Date(ms).toISOString().slice(0, 16);

/** The Maldives wall hour nearest a wall time ("2026-11-26T14:40" is "2026-11-26T15:00"). Null for a malformed time. */
export function nearestWallHour(wall: string): string | null {
  const ms = parseWall(wall);
  if (!Number.isFinite(ms)) return null;
  // Half past keeps the earlier hour, as the map's nowcast does (nearestForecastHour).
  const minutes = Math.round(ms / 60_000) % 60;
  const hour = Math.floor(ms / 3_600_000) + (minutes > 30 ? 1 : 0);
  return wallAtMs(hour * 3_600_000).slice(0, 13) + ":00";
}

/** One step of a lagoon cell's speed on the wire, knots: a signed byte then reaches ±3.2 knots, past the map's top band. */
export const FLOW_QUANTUM_KN = 0.025;

/** East and north speeds (knots) as signed bytes in FLOW_QUANTUM_KN steps, interleaved, base64. */
export function encodeVectors(east: readonly number[], north: readonly number[]): string {
  const bytes = new Int8Array(east.length * 2);
  const quantize = (value: number) => Math.max(-127, Math.min(127, Math.round(value / FLOW_QUANTUM_KN)));
  for (let index = 0; index < east.length; index += 1) {
    bytes[2 * index] = quantize(east[index]);
    bytes[2 * index + 1] = quantize(north[index] ?? 0);
  }
  let text = "";
  const raw = new Uint8Array(bytes.buffer);
  for (let index = 0; index < raw.length; index += 1) text += String.fromCharCode(raw[index]);
  return btoa(text);
}

/** encodeVectors read back: east and north knots per cell. */
export function decodeVectors(text: string): { east: Float32Array; north: Float32Array } {
  const binary = atob(text);
  const count = Math.floor(binary.length / 2);
  const east = new Float32Array(count);
  const north = new Float32Array(count);
  const signed = (code: number) => (code > 127 ? code - 256 : code) * FLOW_QUANTUM_KN;
  for (let index = 0; index < count; index += 1) {
    east[index] = signed(binary.charCodeAt(2 * index));
    north[index] = signed(binary.charCodeAt(2 * index + 1));
  }
  return { east, north };
}
