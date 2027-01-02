/**
 * The current-flow animation's field, built in the browser for one atoll at one hour, and the particles that drift
 * through it. Pure code (no DOM, no Leaflet), so tests can drive it.
 *
 * The field is a raster of about 200 m cells over the atoll and a few km of sea round it. Each cell holds a velocity in
 * knots and what is there: open sea, lagoon or land (an island, or a reef top along the rim: the Atlas reef crest and
 * reef flats, FlowShapes.reefs). It keeps to three physical rules: water does not cross the reef, only the open water
 * between reefs and the channels through them; what a channel carries is drawn in from a wide fan on its upstream
 * side and leaves as a jet that widens and slows downstream (momentum kept, as in a plane jet); and the lagoon's own
 * currents are as slow as the channels' flow spread over the lagoon makes them (continuity). Made of, in order:
 *  - inside the outline, the lagoon model's flow pattern (FlowAtoll.lagoon), scaled so that just inside each running
 *    channel it matches the speed that channel's water has once spread over a half circle (lagoonScale); a solved lagoon
 *    (FlowAtoll.rim) starts still, and balanceFlow leads the openings' water through it;
 *  - outside, the ocean model's surface current on its grid (FlowFieldView.sea), or, in a field without it, blended from
 *    the ring points of this atoll and its neighbours; a neighbouring atoll in the raster's sea margin is a wall that
 *    lets water through only at its own openings (FlowBeside), so a strait has both its sides;
 *  - on both sides of the outline where reef or an island backs it, the part running at it taken away close to it, so
 *    the water slides along; outside, within WALL_BAND_KM, turned to the along-reef model's current at the ring
 *    points (FlowAtoll.reef). Across open water between reefs the water goes on through, the part crossing the
 *    outline turned to the open rim's own exchange (acrossAt: the channel model at the ring points and the gaps);
 *  - at each channel (every reef gap, and catalog channel sites in no gap), a sink fan upstream (speed falling as 1/r)
 *    and a jet downstream along its heading, both as wide as the gap, its gate kept open through the reef tops;
 *  - last, near any island or reef top, the part running into it taken away, so water slides round land (slideAroundLand).
 * The open sea between the atolls is one more, coarser raster (buildSeaRaster); particles pass between it and the
 * atolls' rasters.
 */
import { balanceFlow, LAGOON_DEPTH_M, openShare, SEA_DEPTH_M, SECTION_TO_CORE, showCores } from "./flow-balance";
import { decodeRing } from "./atlas-overlays";
import { decodeVectors, type FlowAtoll, type FlowReef, type FlowRim, type FlowSea } from "./flow-wire";
import type { RimRing } from "./rim";

export const KIND_SEA = 0;
export const KIND_LAGOON = 1;
export const KIND_LAND = 2;

const KM_PER_DEG_LAT = 110.57;
const KM_PER_DEG_LON = 111.32;
/** Sea drawn round the outline. */
export const SEA_MARGIN_KM = 6;
const CELL_KM = 0.2;
/** A raster never has more cells than this; a big atoll gets coarser cells. */
const MAX_CELLS = 160_000;
/** Within this of the reef, outside, the ocean current is turned to run along it. */
export const WALL_BAND_KM = 2.5;
/** Inside, the flow at the reef is turned along it over this distance: the rim is closed except at the channels. */
const LAGOON_EDGE_KM = 0.8;
/** With no along-reef samples (old saved fields), the ocean's along-reef part is sped up by this much near the reef. */
const WALL_GAIN = 1.4;
/**
 * An outline piece within this of a wall site's pin, km, counts as walled even with no reef top mapped there: the pin
 * is a dive wall, so there is reef, and the water outside turns along it.
 */
const WALL_PIN_KM = 1;
/** Wall pins this far beyond a raster add nothing to it, km. */
const WALL_PIN_NEAR_KM = 10;
/**
 * With no along-reef samples, the ocean's along-reef part counts everywhere as if from a ring point this far off, km,
 * so a wall pin steers the water near it and not the whole outline.
 */
const WALL_PIN_BACKGROUND_KM = 8;
/** And a pin steers nothing past this, km. */
const WALL_PIN_REACH_KM = 8;
/** Nor, from this far inward of the reef on and all gone at twice it, km, the reef across the lagoon. */
const WALL_PIN_SIDE_KM = 2;
/** The open-sea raster's cells, km, and its most cells. The ring points are a few km apart round each atoll and tens of
 * km apart between them, so finer cells would show nothing more. */
const SEA_CELL_KM = 2;
const MAX_SEA_CELLS = 200_000;
/** A channel's width when the catalog has none, and the range a width is held to, km. */
export const DEFAULT_CHANNEL_KM = 0.4;
const CHANNEL_KM_RANGE: readonly [number, number] = [0.1, 2];
/** The upstream fan reaches this far, km. */
const FAN_KM = 2;
/** The downstream jet: how far it is drawn (km), and its half-width's growth per km (a plane jet's is about 0.1). */
const JET_DOWN_KM = 4;
/** How far past its gap a solved channel's jet runs at the channel's own speed, km (jetShare). */
const JET_FULL_KM = 0.4;
const JET_SPREAD = 0.11;
/** Lagoon speeds are sampled this far inside each channel to scale the lagoon flow (km). */
const SCALE_AT_KM = 2;
/** The lagoon scale when no channel is running to set it, and the range it is held to. */
const DEFAULT_LAGOON_SCALE = 0.3;
const LAGOON_SCALE_RANGE: readonly [number, number] = [0.05, 1];
/** Channels slower than this feed no particles of their own: slack water has no stream to show. */
const FEED_MIN_KNOTS = 0.3;
/** The share of new particles fed into a channel's stream when one is in view, shared by width (wider, more water). */
export const FEED_SHARE = 0.25;
/**
 * Channels slower than this leave the lagoon's scale alone: slack and barely running gaps would pull the median down
 * and slow the whole lagoon. Read on the band's speed (bandOf): a wide gap slowed for its width still runs, and its
 * lower speed is the water it is drawn to carry.
 */
const SCALE_MIN_KNOTS = 0.4;
/** A fed particle starts at most this far out in the channel's upstream fan, km. */
const FEED_KM = 0.6;
/**
 * Particles move on screen at knots^SCREEN_EXPONENT: the lagoon's few hundredths of a knot would otherwise stand still
 * beside a channel's two knots. Faster water still moves faster; the legend's colours give the band.
 */
export const SCREEN_EXPONENT = 0.6;
/** A particle fades in over this long after it appears, and out over FADE_OUT_S before it goes, seconds. */
const FADE_IN_S = 0.5;
const FADE_OUT_S = 0.7;
/** How long a particle lives, seconds: at least the first, at most both added. With FlowParticlesOptions.even they live longer, so a full trail is the rule. */
const LIFE_S: readonly [number, number] = [2, 5];
const EVEN_LIFE_S: readonly [number, number] = [6, 5];
/** Water points looked at for an evenly placed particle: the one with the fewest particles round it is taken. */
const EVEN_TRIES = 10;
/** An evenly placed particle is not fed to a channel where this many are already in the same square. */
const FEED_CROWD = 2;

/** A site's forecast arrow on the map: where it is, where the water heads, and how fast (knots). */
export type FlowVector = { lat: number; lon: number; headingDeg: number; knots: number };
/** A channel's arrow and its width (km), from the catalog's measured width or DEFAULT_CHANNEL_KM. */
export type FlowChannel = FlowVector & {
  widthKm: number;
  /** A gap slowed for its width: its speed before that, knots (FlowGap.bandKnots), which says whether it runs at all. */
  bandKnots?: number;
  /** Its section, m², and whether it runs in, where its lagoon was solved (FlowGap.areaM2): `knots` is then the section's mean. */
  areaM2?: number;
  inward?: boolean;
  /** In a solved lagoon: how fast its core is drawn, where that is not SECTION_TO_CORE times its mean (a report moved its forecast). */
  coreKnots?: number;
};
/** A wall site's forecast this hour: where its arrow points, as a unit vector, and its band speed. */
type FlowWall = { lat: number; lon: number; east: number; north: number; knots: number };
/**
 * An atoll's outline, its islands, and the reef tops along its rim (rings in the map tiles' encoding,
 * lib/rim-reefs.ts: each shape its outer ring, then the pools in it). With `reefs`, the reef tops and islands are the walls and water crosses the outline anywhere
 * else; without (shapes from before they were sent), the whole outline is a wall but for the channels' gates.
 */
export type FlowShapes = {
  outline: RimRing;
  islands: readonly RimRing[];
  reefs?: readonly (readonly (readonly number[])[])[];
  /** The outlines of the other atolls that reach into the raster's sea margin. */
  neighbours?: readonly { wayId: string; outline: RimRing }[];
};
/**
 * What is outside an atoll this hour: the ocean's current, the outlines beside it of the atolls in this hour's field
 * (walls; one left out has no raster to draw its water, so the sea runs over it), and those atolls' openings.
 */
export type FlowBeside = { sea?: FlowSea | null; outlines?: readonly RimRing[]; channels?: readonly FlowChannel[]; rim?: readonly FlowRim[] };

export type FlowRaster = {
  wayId: string;
  /** The open sea between the atolls (buildSeaRaster): a particle on it moves to an atoll's raster where one covers it. */
  regional?: boolean;
  south: number;
  west: number;
  north: number;
  east: number;
  stepLat: number;
  stepLon: number;
  rows: number;
  columns: number;
  /** Knots, row-major from the south-west cell. */
  vEast: Float32Array;
  vNorth: Float32Array;
  kind: Uint8Array;
  gate: Uint8Array;
  /** 1 where a cell is land because a neighbouring atoll is there (FlowBeside.outlines): that atoll's raster draws it. */
  neighbour?: Uint8Array;
  /** 1 in the cells either side of the balanced water's crossings of this atoll's outline. */
  mouth?: Uint8Array;
  /** 1 at and round the neighbours' openings, where the balanced water runs in and out of them. */
  neighbourPass?: Uint8Array;
  /**
   * Water crosses the outline anywhere that is not land: the reef tops were drawn in as land (but for the channels'
   * gates), so the outline itself is no wall.
   */
  openRim?: boolean;
  /**
   * Where islands or reef tops cover part of a cell that is not land: its 4 × 4 sub-cells (~50 m) they cover, and those
   * they cut off from the cell's water (drawWalls), bit (sub-row × 4 + sub-column) counted from the south-west. Water
   * stops there (landAt) and passes between cells only where neither side is covered (balanceFlow). Absent on the open-sea raster, whose islands are boxes.
   */
  shore?: Uint16Array;
  /** Those of `shore` that no island covers: reef, and water it cuts off. Absent where no reef tops were drawn. */
  reefShore?: Uint16Array;
  /** The channels running at FEED_MIN_KNOTS or faster this hour (a mild reef-flat gap included, slack left out): where particles are fed in, so each channel shows its stream. */
  jets: { lat: number; lon: number; east: number; north: number; widthKm: number }[];
  /**
   * Each cell's distance to the atoll's own outline in tenths of a km, out to WALL_BAND_KM; EDGE_FAR beyond. Where two
   * atolls' sea margins overlap, the one whose reef is nearer draws the water. Absent on the open-sea raster.
   */
  edge?: Uint8Array;
};

/** FlowRaster.edge beyond WALL_BAND_KM of the outline. */
export const EDGE_FAR = 255;

type Frame = { refLat: number; kmLon: number };

/** The ocean model's surface current at ring sample points (FlowAtoll.ocean), knots: the open sea is blended from them. */
export type OceanPoint = FlowAtoll["ocean"][number];
/** Open-sea points farther than this from an atoll's box add nothing to its raster, km. */
const OCEAN_NEAR_KM = 80;
/**
 * Softening of the inverse-distance weights, km²: a point's pull falls as 1/(d² + this), so close to the reef each ring
 * point's own current shows and between the atolls the points on both sides blend smoothly.
 */
const OCEAN_SOFT_KM2 = 25;

type LagoonGrid = Omit<NonNullable<FlowAtoll["lagoon"]>, "vectors">;

function bilinear(grid: LagoonGrid, values: Float32Array, lat: number, lon: number): number {
  const y = (lat - grid.south) / grid.stepLat - 0.5;
  const x = (lon - grid.west) / grid.stepLon - 0.5;
  const row = Math.max(0, Math.min(grid.rows - 2, Math.floor(y)));
  const column = Math.max(0, Math.min(grid.columns - 2, Math.floor(x)));
  const fy = Math.max(0, Math.min(1, y - row));
  const fx = Math.max(0, Math.min(1, x - column));
  const at = (r: number, c: number) => values[r * grid.columns + c] ?? 0;
  const low = at(row, column) * (1 - fx) + at(row, column + 1) * fx;
  const high = at(row + 1, column) * (1 - fx) + at(row + 1, column + 1) * fx;
  return low * (1 - fy) + high * fy;
}

/** Marks the cells whose centres a ring encloses, row by row (even-odd crossings). */
function fillRing(raster: FlowRaster, ring: RimRing, value: number): void {
  fillRings(raster, [ring], value);
}

/** Marks the cells whose centres a shape encloses: even-odd over all its rings, so its holes stay unmarked. */
function fillRings(raster: FlowRaster, rings: readonly RimRing[], value: number): void {
  const { south, west, stepLat, stepLon, rows, columns, kind } = raster;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const ring of rings) {
    for (const [lat] of ring) {
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
    }
  }
  const firstRow = Math.max(0, Math.floor((minLat - south) / stepLat - 0.5));
  const lastRow = Math.min(rows - 1, Math.ceil((maxLat - south) / stepLat - 0.5));
  const crossings: number[] = [];
  for (let row = firstRow; row <= lastRow; row += 1) {
    const lat = south + (row + 0.5) * stepLat;
    crossings.length = 0;
    for (const ring of rings) {
      for (let index = 0; index + 1 < ring.length; index += 1) {
        const [lat1, lon1] = ring[index];
        const [lat2, lon2] = ring[index + 1];
        if (lat1 > lat !== lat2 > lat) crossings.push(lon1 + ((lon2 - lon1) * (lat - lat1)) / (lat2 - lat1));
      }
    }
    crossings.sort((a, b) => a - b);
    for (let pair = 0; pair + 1 < crossings.length; pair += 2) {
      const from = Math.max(0, Math.ceil((crossings[pair] - west) / stepLon - 0.5));
      const to = Math.min(columns - 1, Math.floor((crossings[pair + 1] - west) / stepLon - 0.5));
      for (let column = from; column <= to; column += 1) kind[row * columns + column] = value;
    }
  }
}

/** Sub-cells a side of a cell in FlowRaster.shore. */
const SHORE_SPLIT = 4;

/**
 * FlowRaster.shore: for each cell that is not land, the sub-cells whose centres an island covers (row by row, even-odd
 * crossings, as fillRings on a grid SHORE_SPLIT times finer).
 */
function shoreBits(raster: FlowRaster, islands: readonly RimRing[]): Uint16Array {
  const { south, west, stepLat, stepLon, rows, columns, kind } = raster;
  const bits = new Uint16Array(rows * columns);
  const subLat = stepLat / SHORE_SPLIT;
  const subLon = stepLon / SHORE_SPLIT;
  const subRows = rows * SHORE_SPLIT;
  const subColumns = columns * SHORE_SPLIT;
  const crossings: number[] = [];
  for (const ring of islands) {
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const [lat] of ring) {
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
    }
    const firstRow = Math.max(0, Math.floor((minLat - south) / subLat - 0.5));
    const lastRow = Math.min(subRows - 1, Math.ceil((maxLat - south) / subLat - 0.5));
    for (let subRow = firstRow; subRow <= lastRow; subRow += 1) {
      const lat = south + (subRow + 0.5) * subLat;
      crossings.length = 0;
      for (let index = 0; index + 1 < ring.length; index += 1) {
        const [lat1, lon1] = ring[index];
        const [lat2, lon2] = ring[index + 1];
        if (lat1 > lat !== lat2 > lat) crossings.push(lon1 + ((lon2 - lon1) * (lat - lat1)) / (lat2 - lat1));
      }
      crossings.sort((a, b) => a - b);
      const row = Math.floor(subRow / SHORE_SPLIT);
      const bitRow = (subRow % SHORE_SPLIT) * SHORE_SPLIT;
      for (let pair = 0; pair + 1 < crossings.length; pair += 2) {
        const from = Math.max(0, Math.ceil((crossings[pair] - west) / subLon - 0.5));
        const to = Math.min(subColumns - 1, Math.floor((crossings[pair + 1] - west) / subLon - 0.5));
        for (let subColumn = from; subColumn <= to; subColumn += 1) {
          const cell = row * columns + Math.floor(subColumn / SHORE_SPLIT);
          if (kind[cell] !== KIND_LAND) bits[cell] |= 1 << (bitRow + (subColumn % SHORE_SPLIT));
        }
      }
    }
  }
  return bits;
}

/**
 * Whether a point of the raster is land: a land cell, or an island's sub-cell in FlowRaster.shore. Particles stop
 * and new ones are not placed there, so no water is drawn over an island's shore or an islet smaller than a cell.
 */
export function landAt(raster: FlowRaster, lat: number, lon: number): boolean {
  const y = (lat - raster.south) / raster.stepLat;
  const x = (lon - raster.west) / raster.stepLon;
  const row = Math.floor(y);
  const column = Math.floor(x);
  if (row < 0 || row >= raster.rows || column < 0 || column >= raster.columns) return false;
  const cell = row * raster.columns + column;
  if (raster.kind[cell] === KIND_LAND) return true;
  const bits = raster.shore ? raster.shore[cell] : 0;
  if (bits === 0) return false;
  const subRow = Math.min(SHORE_SPLIT - 1, Math.floor((y - row) * SHORE_SPLIT));
  const subColumn = Math.min(SHORE_SPLIT - 1, Math.floor((x - column) * SHORE_SPLIT));
  return (bits & (1 << (subRow * SHORE_SPLIT + subColumn))) !== 0;
}

/**
 * Whether an island's sub-cell lies on the straight step from one point to another (landAt every half sub-cell along
 * it, the end included): at low zoom a step spans several sub-cells, and an islet smaller than a cell must not be
 * stepped over. With `ownOnly`, a neighbour's cells are not land.
 */
export function shoreBetween(raster: FlowRaster, lat1: number, lon1: number, lat2: number, lon2: number, ownOnly = false): boolean {
  const span = Math.max(Math.abs(lat2 - lat1) / raster.stepLat, Math.abs(lon2 - lon1) / raster.stepLon) * SHORE_SPLIT;
  const steps = Math.max(1, Math.ceil(2 * span));
  for (let step = 1; step <= steps; step += 1) {
    const t = step / steps;
    const lat = lat1 + (lat2 - lat1) * t;
    const lon = lon1 + (lon2 - lon1) * t;
    if (landAt(raster, lat, lon) && !(ownOnly && raster.neighbour?.[cellAt(raster, lat, lon)] === 1)) return true;
  }
  return false;
}

/** The outline is judged walled or open in pieces this long, km. */
const PIECE_KM = 0.25;

/**
 * Distance (km) from each cell within `bandKm` of the ring to its nearest segment, and that segment's direction as a
 * unit east/north vector. Cells farther away keep Infinity. With `walled`, the ring is cut in PIECE_KM pieces and only
 * walled pieces count for those; `open` is then the distance to the nearest open piece and `openEast`/`openNorth`
 * that piece's direction (Infinity and nothing without `walled`).
 */
function reefBand(
  raster: FlowRaster,
  ring: RimRing,
  bandKm: number,
  frame: Frame,
  walled: ((lat: number, lon: number) => boolean) | null = null,
) {
  const { south, west, stepLat, stepLon, rows, columns } = raster;
  const size = rows * columns;
  const distance = new Float32Array(size).fill(Infinity);
  const tangentEast = new Float32Array(size);
  const tangentNorth = new Float32Array(size);
  const open = new Float32Array(size).fill(Infinity);
  const openEast = new Float32Array(size);
  const openNorth = new Float32Array(size);
  const padLat = bandKm / KM_PER_DEG_LAT;
  const padLon = bandKm / frame.kmLon;
  for (let index = 0; index + 1 < ring.length; index += 1) {
    const [startLat, startLon] = ring[index];
    const [endLat, endLon] = ring[index + 1];
    const segmentKm = Math.hypot((endLat - startLat) * KM_PER_DEG_LAT, (endLon - startLon) * frame.kmLon);
    if (!(segmentKm > 0)) continue;
    // In pieces of at most PIECE_KM, each walled or not on its own: one long outline segment can span reef and gap.
    const pieces = walled ? Math.max(1, Math.ceil(segmentKm / PIECE_KM)) : 1;
    for (let piece = 0; piece < pieces; piece += 1) {
      const lat1 = startLat + ((endLat - startLat) * piece) / pieces;
      const lon1 = startLon + ((endLon - startLon) * piece) / pieces;
      const lat2 = startLat + ((endLat - startLat) * (piece + 1)) / pieces;
      const lon2 = startLon + ((endLon - startLon) * (piece + 1)) / pieces;
      const isOpen = walled != null && !walled((lat1 + lat2) / 2, (lon1 + lon2) / 2);
      const ax = (lon2 - lon1) * frame.kmLon;
      const ay = (lat2 - lat1) * KM_PER_DEG_LAT;
      const length2 = ax * ax + ay * ay;
      const length = Math.sqrt(length2);
      const rowFrom = Math.max(0, Math.floor((Math.min(lat1, lat2) - padLat - south) / stepLat));
      const rowTo = Math.min(rows - 1, Math.ceil((Math.max(lat1, lat2) + padLat - south) / stepLat));
      const columnFrom = Math.max(0, Math.floor((Math.min(lon1, lon2) - padLon - west) / stepLon));
      const columnTo = Math.min(columns - 1, Math.ceil((Math.max(lon1, lon2) + padLon - west) / stepLon));
      for (let row = rowFrom; row <= rowTo; row += 1) {
        const py = (south + (row + 0.5) * stepLat - lat1) * KM_PER_DEG_LAT;
        for (let column = columnFrom; column <= columnTo; column += 1) {
          const px = (west + (column + 0.5) * stepLon - lon1) * frame.kmLon;
          const share = Math.max(0, Math.min(1, (px * ax + py * ay) / length2));
          const d = Math.hypot(px - share * ax, py - share * ay);
          const cell = row * columns + column;
          if (isOpen) {
            if (d < open[cell]) {
              open[cell] = d;
              openEast[cell] = ax / length;
              openNorth[cell] = ay / length;
            }
            continue;
          }
          if (d >= distance[cell] || d > bandKm) continue;
          distance[cell] = d;
          tangentEast[cell] = ax / length;
          tangentNorth[cell] = ay / length;
        }
      }
    }
  }
  return { distance, tangentEast, tangentNorth, open, openEast, openNorth };
}

const smooth = (t: number) => {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
};

/** The ocean current at a point: inverse-distance-squared blend of the ring points. */
/**
 * Points' values blended by inverse distance, weight 1/(d² + soft) with d in km, into `out`: `value(point, k)` is a
 * point's k-th value, for k below out.length. False with no points.
 */
function blendNear<T extends { lat: number; lon: number }>(
  points: readonly T[],
  lat: number,
  lon: number,
  frame: Frame,
  soft: number,
  value: (point: T, k: number) => number,
  out: number[],
): boolean {
  out.fill(0);
  let total = 0;
  for (const point of points) {
    const dx = (lon - point.lon) * frame.kmLon;
    const dy = (lat - point.lat) * KM_PER_DEG_LAT;
    const weight = 1 / (dx * dx + dy * dy + soft);
    for (let k = 0; k < out.length; k += 1) out[k] += value(point, k) * weight;
    total += weight;
  }
  if (total <= 0) return false;
  for (let index = 0; index < out.length; index += 1) out[index] /= total;
  return true;
}

/** The sea's current at a place, knots, from the ocean model's grid, or from the ring points without one. */
function seaCurrent(sea: FlowSea | null | undefined, points: readonly OceanPoint[], frame: Frame): (lat: number, lon: number) => [number, number] {
  if (!sea) return (lat, lon) => oceanAt(points, lat, lon, frame);
  const { east, north } = decodeVectors(sea.vectors);
  return (lat, lon) => [bilinear(sea, east, lat, lon) * sea.scale, bilinear(sea, north, lat, lon) * sea.scale];
}

const oceanPart = (point: OceanPoint, k: number) => (k === 0 ? point.east : point.north);

function oceanAt(points: readonly OceanPoint[], lat: number, lon: number, frame: Frame): [number, number] {
  const out = [0, 0];
  return blendNear(points, lat, lon, frame, OCEAN_SOFT_KM2, oceanPart, out) ? [out[0], out[1]] : [0, 0];
}

/** The wall pins within WALL_PIN_NEAR_KM of a raster, each its arrow as a unit vector. */
function nearWalls(walls: readonly FlowVector[], raster: FlowRaster, frame: Frame): FlowWall[] {
  const padLat = WALL_PIN_NEAR_KM / KM_PER_DEG_LAT;
  const padLon = WALL_PIN_NEAR_KM / frame.kmLon;
  return walls
    .filter((wall) => wall.lat >= raster.south - padLat && wall.lat <= raster.north + padLat && wall.lon >= raster.west - padLon && wall.lon <= raster.east + padLon)
    .map((wall) => ({
      lat: wall.lat,
      lon: wall.lon,
      east: Math.sin((wall.headingDeg * Math.PI) / 180),
      north: Math.cos((wall.headingDeg * Math.PI) / 180),
      knots: wall.knots,
    }));
}

/** Whether a wall pin is within WALL_PIN_KM of a point. */
function nearPin(walls: readonly FlowWall[], lat: number, lon: number, frame: Frame): boolean {
  for (const wall of walls) {
    const dx = (lon - wall.lon) * frame.kmLon;
    const dy = (lat - wall.lat) * KM_PER_DEG_LAT;
    if (dx * dx + dy * dy < WALL_PIN_KM * WALL_PIN_KM) return true;
  }
  return false;
}

/**
 * The current along the reef at a point near it, knots along the tangent (te, tn) there: the ring points' along-reef
 * model (FlowReef, signed, so times the outline's `turn`) and the wall sites' own forecasts (each its arrow's part
 * along the tangent) blended by inverse distance squared, so near a wall's pin its own forecast shows. With no ring
 * point values the `fallback` (the ocean's own along-reef part) is blended in too, as if WALL_PIN_BACKGROUND_KM off
 * everywhere, so the pin's reach stays local. Null with neither.
 */
function reefAlong(
  reef: readonly NonNullable<FlowAtoll["reef"]>[number][],
  walls: readonly FlowWall[],
  lat: number,
  lon: number,
  te: number,
  tn: number,
  turn: number,
  offKm: number,
  frame: Frame,
  fallback: number,
): number | null {
  if (reef.length === 0 && walls.length === 0) return null;
  const background = reef.length === 0 ? 1 / (WALL_PIN_BACKGROUND_KM * WALL_PIN_BACKGROUND_KM + 1) : 0;
  let sum = fallback * background;
  let total = background;
  const add = (point: { lat: number; lon: number }, value: number, share = 1) => {
    const dx = (lon - point.lon) * frame.kmLon;
    const dy = (lat - point.lat) * KM_PER_DEG_LAT;
    const weight = share / (dx * dx + dy * dy + 1);
    sum += value * weight;
    total += weight;
  };
  for (const point of reef) add(point, point.knots * turn);
  for (const wall of walls) {
    // Without ring points a pin's word fades out by WALL_PIN_REACH_KM, or several pins together would steer the far side.
    const dx = (lon - wall.lon) * frame.kmLon;
    const dy = (lat - wall.lat) * KM_PER_DEG_LAT;
    // Nor does one across the lagoon: this far inward of the reef here it stands on another side.
    const inwardKm = (dx * tn - dy * te) * turn - offKm;
    const share =
      reef.length === 0
        ? (1 - smooth(Math.sqrt(dx * dx + dy * dy) / WALL_PIN_REACH_KM)) * (1 - smooth(inwardKm / WALL_PIN_SIDE_KM - 1))
        : 1;
    if (share > 0) add(wall, wall.knots * (wall.east * te + wall.north * tn), share);
  }
  return total > 0 ? sum / total : null;
}

/**
 * +1 when the ring runs anticlockwise on the map (interior on the left of each segment), -1 clockwise. A segment's
 * direction times this is the outline's inward normal turned 90° clockwise: the way a positive FlowReef value runs.
 */
function ringTurn(ring: RimRing, frame: Frame): number {
  let area = 0;
  for (let index = 0; index + 1 < ring.length; index += 1) {
    const [lat1, lon1] = ring[index];
    const [lat2, lon2] = ring[index + 1];
    area += lon1 * frame.kmLon * lat2 * KM_PER_DEG_LAT - lon2 * frame.kmLon * lat1 * KM_PER_DEG_LAT;
  }
  return area >= 0 ? 1 : -1;
}

/** Adds weighted vectors into running sums over a box of cells round a point. */
function forCellsNear(
  raster: FlowRaster,
  lat: number,
  lon: number,
  reachKm: number,
  frame: Frame,
  visit: (cell: number, dxKm: number, dyKm: number) => void,
): void {
  const { south, west, stepLat, stepLon, rows, columns } = raster;
  const rowFrom = Math.max(0, Math.floor((lat - reachKm / KM_PER_DEG_LAT - south) / stepLat));
  const rowTo = Math.min(rows - 1, Math.ceil((lat + reachKm / KM_PER_DEG_LAT - south) / stepLat));
  const columnFrom = Math.max(0, Math.floor((lon - reachKm / frame.kmLon - west) / stepLon));
  const columnTo = Math.min(columns - 1, Math.ceil((lon + reachKm / frame.kmLon - west) / stepLon));
  for (let row = rowFrom; row <= rowTo; row += 1) {
    const dy = (south + (row + 0.5) * stepLat - lat) * KM_PER_DEG_LAT;
    for (let column = columnFrom; column <= columnTo; column += 1) {
      visit(row * columns + column, (west + (column + 0.5) * stepLon - lon) * frame.kmLon, dy);
    }
  }
}

type Box = { south: number; north: number; west: number; east: number };

const frameAt = (refLat: number): Frame => ({ refLat, kmLon: KM_PER_DEG_LON * Math.cos((refLat * Math.PI) / 180) });

/** A box grown by `km` on every side. */
const padded = (box: Box, km: number, frame: Frame): Box => ({
  south: box.south - km / KM_PER_DEG_LAT,
  north: box.north + km / KM_PER_DEG_LAT,
  west: box.west - km / frame.kmLon,
  east: box.east + km / frame.kmLon,
});

/** An all-sea, still raster over a box: cells of `cellKm`, or coarser so there are at most `maxCells`. */
function emptyRaster(wayId: string, box: Box, frame: Frame, cellKm: number, maxCells: number): FlowRaster {
  const areaKm2 = (box.north - box.south) * KM_PER_DEG_LAT * (box.east - box.west) * frame.kmLon;
  const sizeKm = Math.max(cellKm, Math.sqrt(areaKm2 / maxCells));
  const stepLat = sizeKm / KM_PER_DEG_LAT;
  const stepLon = sizeKm / frame.kmLon;
  const rows = Math.max(1, Math.ceil((box.north - box.south) / stepLat));
  const columns = Math.max(1, Math.ceil((box.east - box.west) / stepLon));
  const size = rows * columns;
  return {
    wayId,
    south: box.south,
    west: box.west,
    north: box.south + rows * stepLat,
    east: box.west + columns * stepLon,
    stepLat,
    stepLon,
    rows,
    columns,
    vEast: new Float32Array(size),
    vNorth: new Float32Array(size),
    kind: new Uint8Array(size),
    gate: new Uint8Array(size),
    jets: [],
  };
}

const bandOf = (channel: FlowChannel) => channel.bandKnots ?? channel.knots;
/** As fast as a channel is drawn: a solved one's knots are its section's mean (SECTION_TO_CORE). */
const coreKnots = (channel: FlowChannel) => channel.coreKnots ?? bandOf(channel) * (channel.areaM2 != null ? SECTION_TO_CORE : 1);
const widthOf = (channel: FlowChannel) =>
  Math.max(CHANNEL_KM_RANGE[0], Math.min(CHANNEL_KM_RANGE[1], channel.widthKm > 0 ? channel.widthKm : DEFAULT_CHANNEL_KM));

/**
 * Builds one atoll's raster for one hour. `channels` are the gates this hour: every reef gap and the catalog channel
 * sites in none, each with its heading, speed and width. `ocean` is every atoll's ring points (the field's), so the sea
 * round this atoll blends into its neighbours'; the atoll's own when not given.
 */
export function buildFlowRaster(...input: Parameters<typeof flowRasterSteps>): FlowRaster {
  const steps = flowRasterSteps(...input);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * buildFlowRaster in steps: a big atoll takes over half a second on a laptop and longer on a phone, so the map runs a
 * few steps at a time (lib/flow-layer.ts). The raster is whole only once it is returned.
 */
export function* flowRasterSteps(
  atoll: FlowAtoll,
  shapes: FlowShapes,
  channels: readonly FlowChannel[],
  ocean: readonly OceanPoint[] = atoll.ocean,
  walls: readonly FlowVector[] = [],
  beside: FlowBeside = {},
): Generator<void, FlowRaster> {
  const outline = shapes.outline;
  const { raster, frame } = rasterFor(atoll.wayId, outline);
  raster.jets = channels
    .filter((site) => coreKnots(site) >= FEED_MIN_KNOTS)
    .map((site) => ({
      lat: site.lat,
      lon: site.lon,
      east: Math.sin((site.headingDeg * Math.PI) / 180),
      north: Math.cos((site.headingDeg * Math.PI) / 180),
      widthKm: widthOf(site),
    }));
  const { rows, columns, stepLat, stepLon, south, west, north, east } = raster;
  fillRing(raster, outline, KIND_LAGOON);
  for (const island of shapes.islands) fillRing(raster, island, KIND_LAND);
  const reefTops =
    shapes.reefs && shapes.reefs.length > 0
      ? yield* drawWalls(raster, shapes.reefs.map((shape) => shape.map((flat) => decodeRing(flat))), outline, shapes.islands, channels, frame)
      : null;
  if (beside.outlines && beside.outlines.length > 0) wallOffNeighbours(raster, beside.outlines);
  if (reefTops) {
    // The neighbour's side of the sea is land here: nothing of this atoll's is left to mark in it.
    for (let cell = 0; cell < rows * columns; cell += 1) if (raster.kind[cell] === KIND_LAND) raster.shore![cell] = 0;
  } else raster.shore = shoreBits(raster, shapes.islands);
  yield;
  const wallPins = nearWalls(walls, raster, frame);
  // Only where reef or an island backs the outline does the water there turn along it: across open water it goes on.
  // A wall site's pin says there is reef too, mapped or not.
  const walled = reefTops
    ? (lat: number, lon: number) => wallNear(raster, reefTops, lat, lon, WALLED_KM, frame) || nearPin(wallPins, lat, lon, frame)
    : null;
  const band = reefBand(raster, outline, WALL_BAND_KM, frame, walled);
  yield;
  raster.edge = new Uint8Array(rows * columns);
  for (let cell = 0; cell < rows * columns; cell += 1) {
    const km = Math.min(band.distance[cell], band.open[cell]);
    raster.edge[cell] = km <= WALL_BAND_KM ? Math.round(km * 10) : EDGE_FAR;
  }
  const reef = atoll.reef ?? [];
  const hasAcross = reef.some((point) => point.across != null);
  // An hour the lagoon's solution leaves out has `rim` too, but nothing in it to balance.
  const solved = atoll.rim != null && (atoll.rim.length > 0 || channels.some((channel) => channel.areaM2 != null));
  const turn = ringTurn(outline, frame);
  // A solved lagoon starts still: the balance leads each opening's water through it, round the reefs, as the lagoon
  // sites' own forecast has it (lib/lagoon-paths.ts). The plain pattern knows no reefs, and what the balance cannot undo
  // of it, its spin where it meets them, rolled up into closed circles.
  const lagoon = atoll.lagoon && !solved ? { grid: atoll.lagoon, ...decodeVectors(atoll.lagoon.vectors) } : null;
  // An outline with its openings solved has its flow in real knots already.
  const scale = atoll.rim ? 1 : lagoon ? lagoonScale(raster, lagoon, channels, frame) : DEFAULT_LAGOON_SCALE;
  const nearLat = OCEAN_NEAR_KM / KM_PER_DEG_LAT;
  const nearLon = OCEAN_NEAR_KM / frame.kmLon;
  const seaPoints = ocean.filter(
    (point) => point.lat >= south - nearLat && point.lat <= north + nearLat && point.lon >= west - nearLon && point.lon <= east + nearLon,
  );

  const seaAt = seaCurrent(beside.sea, seaPoints, frame);

  for (let row = 0; row < rows; row += 1) {
    const lat = south + (row + 0.5) * stepLat;
    for (let column = 0; column < columns; column += 1) {
      const cell = row * columns + column;
      const lon = west + (column + 0.5) * stepLon;
      const kind = raster.kind[cell];
      if (kind === KIND_LAND) continue;
      let ve = 0;
      let vn = 0;
      if (kind === KIND_LAGOON) {
        if (lagoon) {
          ve = bilinear(lagoon.grid, lagoon.east, lat, lon) * scale;
          vn = bilinear(lagoon.grid, lagoon.north, lat, lon) * scale;
        }
      } else {
        [ve, vn] = seaAt(lat, lon);
      }
      const d = band.distance[cell];
      const reach = kind === KIND_LAGOON ? LAGOON_EDGE_KM : WALL_BAND_KM;
      if (d <= reach) {
        // A balanced atoll's reef takes only the wall sites' forecasts: the ring points' carried along every bend ran against
        // the sea beside them, and the balance keeps that shear, which rolls up into closed circles.
        // The reef stops the part running at it: close to it the water slides along it (outside, faster: the wall).
        const te = band.tangentEast[cell];
        const tn = band.tangentNorth[cell];
        const plain = (ve * te + vn * tn) * (kind === KIND_LAGOON ? 1 : WALL_GAIN);
        const modelled = kind === KIND_LAGOON ? null : reefAlong(solved ? [] : reef, wallPins, lat, lon, te, tn, turn, d, frame, plain);
        const along = modelled != null ? modelled : plain;
        // Where an open stretch of the outline is nearer than the reef, the water there goes straight on: the turn
        // hands over across about one piece where reef gives way to open water.
        const share = (1 - smooth(d / reach)) * smooth(0.5 + (band.open[cell] - d) / (2 * PIECE_KM));
        ve = ve * (1 - share) + along * te * share;
        vn = vn * (1 - share) + along * tn * share;
      }
      const o = band.open[cell];
      const openReach = kind === KIND_LAGOON ? LAGOON_EDGE_KM : OPEN_REACH_KM;
      if (o <= openReach && hasAcross) {
        // Across open rim the water crossing the outline is the tide's exchange and the push, as in the gaps beside it:
        // the part across the outline is the open rim's own (acrossAt); the part along it stays.
        const share = (1 - smooth(o / openReach)) * smooth(0.5 + (d - o) / (2 * PIECE_KM));
        if (share > 0) {
          const te = band.openEast[cell];
          const tn = band.openNorth[cell];
          // The inward normal: the piece's direction turned a quarter toward the inside (left on an anticlockwise ring).
          const ne = -tn * turn;
          const nn = te * turn;
          const across = acrossAt(reef, channels, lat, lon, ne, nn, frame);
          if (across != null) {
            const now = ve * ne + vn * nn;
            const change = (across - now) * share;
            ve += change * ne;
            vn += change * nn;
          }
        }
      }
      raster.vEast[cell] = ve;
      raster.vNorth[cell] = vn;
    }
  }

  yield;
  // Channels: the fan that feeds them, added to whatever runs past, then the jet they make.
  // Where the lagoon is solved the balance below gathers a channel's water into its mouth by itself, and it keeps
  // whatever spin it is given, which rolls up into closed circles: only a channel it does not carry gets a fan.
  addFans(raster, channels, frame);
  applyBlend(raster, jetBlend(raster, channels, frame));
  yield;
  if (solved && atoll.rim) yield* balanceFlow(raster, channels, atoll.rim, beside);
  yield;
  // After the balance, not before: turned off the land first, the water would carry the spin of that turn into it. The
  // balance does not turn the water at the raster's edge.
  slideAroundLand(raster, frame);
  if (solved) showCores(raster, channels);
  return raster;
}

/** A still raster over an outline and the sea round it, and its scale. */
function rasterFor(wayId: string, outline: RimRing): { raster: FlowRaster; frame: Frame } {
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (const [lat, lon] of outline) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  const frame = frameAt((south + north) / 2);
  const raster = emptyRaster(wayId, padded({ south, north, west, east }, SEA_MARGIN_KM, frame), frame, CELL_KM, MAX_CELLS);
  return { raster, frame };
}

/**
 * An outline's raster with its islands, reefs and passages drawn and no water moving in it yet: what
 * scripts/lagoon-paths.ts lets each opening's water spread through. `channels` only open their passages.
 */
export function stillRaster(wayId: string, shapes: FlowShapes & { reefs: NonNullable<FlowShapes["reefs"]> }, channels: readonly FlowChannel[]): FlowRaster {
  const { raster, frame } = rasterFor(wayId, shapes.outline);
  fillRing(raster, shapes.outline, KIND_LAGOON);
  const walls = drawWalls(raster, shapes.reefs.map((shape) => shape.map((flat) => decodeRing(flat))), shapes.outline, shapes.islands, channels, frame);
  while (!walls.next().done);
  return raster;
}

/** Makes land of the sea inside other atolls' outlines, and marks it as theirs. */
function wallOffNeighbours(raster: FlowRaster, outlines: readonly RimRing[]): void {
  const own = raster.kind.slice();
  for (const outline of outlines) fillRing(raster, outline, KIND_LAND);
  const neighbour = new Uint8Array(own.length);
  for (let cell = 0; cell < own.length; cell += 1) {
    if (own[cell] !== KIND_SEA) raster.kind[cell] = own[cell];
    else if (raster.kind[cell] === KIND_LAND) neighbour[cell] = 1;
  }
  raster.neighbour = neighbour;
}

/** Within this of an island or a reef top, the part of the water running into it is taken away, km. */
const SLIDE_KM = 0.6;
/** The same where the balance has already led the water round it: farther off it would only take water away. */
const SLIDE_BALANCED_KM = 0.3;

/**
 * Water does not run into land: within SLIDE_KM (SLIDE_BALANCED_KM once balanced) of the nearest island or reef-top cell, the part of each cell's flow
 * heading at it is taken away, all of it next to the land and less farther off, so a jet or a current meeting an
 * island slides round it instead of stopping dead against it (Ukulhas, North Ari, 10 Dec 2026). The part along the
 * shore stays; nothing is added.
 */
function slideAroundLand(raster: FlowRaster, frame: Frame): void {
  const { rows, columns, stepLat, stepLon, kind } = raster;
  const cellLatKm = stepLat * KM_PER_DEG_LAT;
  const cellLonKm = stepLon * frame.kmLon;
  const near = nearestLand(raster, cellLatKm, cellLonKm);
  const { neighbour, neighbourPass } = raster;
  const reach = raster.mouth ? SLIDE_BALANCED_KM : SLIDE_KM;
  const half = Math.min(cellLatKm, cellLonKm) / 2;
  for (let cell = 0; cell < rows * columns; cell += 1) {
    if (kind[cell] === KIND_LAND) continue;
    // A gate's own cells keep their stream past the land nearby (the reef beside a passage is its bank, not something
    // it runs into), but not into an island in the cell itself, where particles would stop.
    // Nor is the water at a neighbour's opening turned off that neighbour's own outline beside it.
    const inPass = neighbourPass?.[cell] === 1 && near.dr[cell] !== NO_LAND && neighbour?.[cell + near.dr[cell] * columns + near.dc[cell]] === 1;
    if (!raster.gate[cell] && !raster.mouth?.[cell] && !inPass && near.dr[cell] !== NO_LAND) {
      const toEast = near.dc[cell] * cellLonKm;
      const toNorth = near.dr[cell] * cellLatKm;
      const d = Math.sqrt(toEast * toEast + toNorth * toNorth);
      // Measured to the land cell's centre: the shore is half a cell nearer.
      const shore = Math.max(0, d - half);
      if (d > 0 && shore < reach) takeInto(raster, cell, toEast / d, toNorth / d, 1 - smooth(shore / reach));
    }
    // An island in the cell itself, however small: none of the flow runs on into its covered sub-cells.
    const bits = shoreMet(raster, cell);
    if (bits === 0) continue;
    // The balance has led the water through the open part of the cell's sides already: what still runs at the cell's own
    // shore is turned off it, the less the smaller the corner it covers. In an opening what stands at the cell's sides
    // is its banks, islands too (a 40 m cut between two would lose its stream): only an islet clear of them counts.
    if (raster.mouth && (raster.gate[cell] || raster.mouth[cell]) && (bits & SIDE_BITS) !== 0) continue;
    slideOffShore(raster, cell, bits, cellLatKm, cellLonKm, raster.mouth ? Math.min(1, bitCount(bits) / SHORE_FULL_BITS) : undefined);
  }
}

/**
 * Takes away the part of a cell's flow heading toward the covered sub-cells of its island: toward their middle, or,
 * where they lie on opposite sides so their middle is about the cell's own (two corners, a band across), toward each
 * in turn.
 */
function slideOffShore(raster: FlowRaster, cell: number, bits: number, cellLatKm: number, cellLonKm: number, balancedShare?: number): void {
  let subEast = 0;
  let subNorth = 0;
  let count = 0;
  for (let bit = 0; bit < SHORE_SPLIT * SHORE_SPLIT; bit += 1) {
    if ((bits & (1 << bit)) === 0) continue;
    subEast += ((bit % SHORE_SPLIT) + 0.5) / SHORE_SPLIT - 0.5;
    subNorth += (Math.floor(bit / SHORE_SPLIT) + 0.5) / SHORE_SPLIT - 0.5;
    count += 1;
  }
  const toEast = (subEast / count) * cellLonKm;
  const toNorth = (subNorth / count) * cellLatKm;
  const d = Math.sqrt(toEast * toEast + toNorth * toNorth);
  if (d >= SHORE_SPREAD_KM_SHARE * Math.min(cellLatKm, cellLonKm)) {
    takeInto(raster, cell, toEast / d, toNorth / d, balancedShare ?? 1);
    return;
  }
  // Banks on both sides: the balanced water runs between them. An islet in the middle touches no side, so the balance
  // has not seen it, and it stops the water as it does unbalanced.
  if (balancedShare != null && (bits & SIDE_BITS) !== 0) return;
  for (let bit = 0; bit < SHORE_SPLIT * SHORE_SPLIT; bit += 1) {
    if ((bits & (1 << bit)) === 0) continue;
    const east = (((bit % SHORE_SPLIT) + 0.5) / SHORE_SPLIT - 0.5) * cellLonKm;
    const north = ((Math.floor(bit / SHORE_SPLIT) + 0.5) / SHORE_SPLIT - 0.5) * cellLatKm;
    const length = Math.sqrt(east * east + north * north);
    takeInto(raster, cell, east / length, north / length, 1);
  }
}

/** The sub-cells along a cell's four sides. */
const SIDE_BITS = 0xf99f;
/** Covered sub-cells whose middle lies within this share of a cell of its centre are taken as spread round it. */
const SHORE_SPREAD_KM_SHARE = 1 / 16;

/** Takes away this share of the part of a cell's flow running along the unit vector (east, north), if any. */
function takeInto(raster: FlowRaster, cell: number, east: number, north: number, share: number): void {
  const into = raster.vEast[cell] * east + raster.vNorth[cell] * north;
  if (!(into > 0)) return;
  raster.vEast[cell] -= into * share * east;
  raster.vNorth[cell] -= into * share * north;
}

/** A cell with at least this many of its 16 shore sub-cells on an island is land the water slides round. */
const SHORE_SEED_BITS = 4;
/** From this many covered sub-cells on, balanced water is turned off a cell's own shore in full. */
const SHORE_FULL_BITS = 4;

/** The covered sub-cells a cell's water runs into. In a gate the reef is its passage's bank, so only an island counts. */
function shoreMet(raster: FlowRaster, cell: number): number {
  const covered = raster.shore ? raster.shore[cell] : 0;
  return raster.gate[cell] && raster.reefShore ? covered & ~raster.reefShore[cell] : covered;
}

function bitCount(bits: number): number {
  let count = 0;
  for (let rest = bits; rest !== 0; rest &= rest - 1) count += 1;
  return count;
}

/** No land found: a cell offset no raster reaches. */
const NO_LAND = 32767;

/**
 * Each cell's offset (rows, columns) to its nearest land cell, by two sweeps that pass each neighbour's nearest on
 * (a vector distance transform: one pass over the raster each way, near enough exact on ~200 m cells). NO_LAND where
 * the raster has none.
 */
function nearestLand(raster: FlowRaster, cellLatKm: number, cellLonKm: number): { dr: Int16Array; dc: Int16Array } {
  const { rows, columns, kind } = raster;
  const dr = new Int16Array(rows * columns).fill(NO_LAND);
  const dc = new Int16Array(rows * columns).fill(NO_LAND);
  for (let cell = 0; cell < rows * columns; cell += 1) {
    if (raster.neighbourPass?.[cell] && raster.neighbour?.[cell]) continue;
    // An island covering a quarter of a cell or more counts too, so water slides round islets smaller than a cell.
    // Not in a balanced raster, whose water already goes by the open part of such a cell.
    if (kind[cell] === KIND_LAND || (raster.shore != null && !raster.mouth && bitCount(shoreMet(raster, cell)) >= SHORE_SEED_BITS)) {
      dr[cell] = 0;
      dc[cell] = 0;
    }
  }
  const length2 = (r: number, c: number) => r * cellLatKm * (r * cellLatKm) + c * cellLonKm * (c * cellLonKm);
  const offer = (cell: number, row: number, column: number, stepRow: number, stepColumn: number) => {
    const fromRow = row + stepRow;
    const fromColumn = column + stepColumn;
    if (fromRow < 0 || fromRow >= rows || fromColumn < 0 || fromColumn >= columns) return;
    const from = fromRow * columns + fromColumn;
    if (dr[from] === NO_LAND) return;
    const r = dr[from] + stepRow;
    const c = dc[from] + stepColumn;
    if (dr[cell] === NO_LAND || length2(r, c) < length2(dr[cell], dc[cell])) {
      dr[cell] = r;
      dc[cell] = c;
    }
  };
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const cell = row * columns + column;
      offer(cell, row, column, -1, -1);
      offer(cell, row, column, -1, 0);
      offer(cell, row, column, -1, 1);
      offer(cell, row, column, 0, -1);
    }
    for (let column = columns - 1; column >= 0; column -= 1) offer(row * columns + column, row, column, 0, 1);
  }
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let column = columns - 1; column >= 0; column -= 1) {
      const cell = row * columns + column;
      offer(cell, row, column, 1, 1);
      offer(cell, row, column, 1, 0);
      offer(cell, row, column, 1, -1);
      offer(cell, row, column, 0, 1);
    }
    for (let column = 0; column < columns; column += 1) offer(row * columns + column, row, column, 0, -1);
  }
  return { dr, dc };
}

/** An outline stretch with reef or an island this close is walled, km. */
const WALLED_KM = 0.4;

/** Outside, within this of an open stretch of the outline, the water crossing it is the open rim's own exchange, km. */
const OPEN_REACH_KM = 1.5;
/**
 * Across open rim the exchange runs at this share of the channel model's band speed: the bands are a pass's speeds,
 * and wide open water between reefs carries the same exchange spread wider, so slower.
 */
export const OPEN_RIM_SHARE = 0.5;

/** Gates farther than this from a point on open rim leave its exchange alone, km: on another stretch of rim, along
 * this normal, a gate's flood would read as an ebb here. */
const ACROSS_GATE_KM = 5;
/** Within this of a gate's edge, km, the open rim's exchange hands over to the gate's own fan, which carries it there. */
const ACROSS_HANDOVER_KM = 1;

/**
 * The speed across the outline at a point on open rim, knots, positive inward (along `ne`/`nn`): the channel model at
 * the ring points (FlowReef.across) and at the gates within ACROSS_GATE_KM (each one's speed along this normal),
 * blended by inverse distance squared, so a gap beside an open stretch sets its way there, times OPEN_RIM_SHARE. Next
 * to a gate it fades to nothing over ACROSS_HANDOVER_KM from the gate's edge: the gate's fan (addFans) already draws the
 * water in there, and both would count it twice. Null with neither.
 */
function acrossAt(
  reef: readonly FlowReef[],
  channels: readonly FlowChannel[],
  lat: number,
  lon: number,
  ne: number,
  nn: number,
  frame: Frame,
): number | null {
  let sum = 0;
  let total = 0;
  const add = (point: { lat: number; lon: number }, value: number) => {
    const dx = (lon - point.lon) * frame.kmLon;
    const dy = (lat - point.lat) * KM_PER_DEG_LAT;
    const weight = 1 / (dx * dx + dy * dy + 1);
    sum += value * weight;
    total += weight;
  };
  for (const point of reef) if (point.across != null) add(point, point.across);
  let edgeKm = Infinity;
  for (const gate of channels) {
    const dx = (lon - gate.lon) * frame.kmLon;
    const dy = (lat - gate.lat) * KM_PER_DEG_LAT;
    const km = Math.sqrt(dx * dx + dy * dy);
    if (km > ACROSS_GATE_KM) continue;
    edgeKm = Math.min(edgeKm, km - widthOf(gate) / 2);
    const radians = (gate.headingDeg * Math.PI) / 180;
    // The band's speed, not a wide gap's own: OPEN_RIM_SHARE below must not halve it twice.
    add(gate, bandOf(gate) * (Math.sin(radians) * ne + Math.cos(radians) * nn));
  }
  return total > 0 ? (sum / total) * OPEN_RIM_SHARE * smooth(edgeKm / ACROSS_HANDOVER_KM) : null;
}

/**
 * The sub-cells the reef tops cover (`raster` is the finer one, `finer`): every one whose centre a shape encloses (not its pools) and every one its outer
 * edge passes through, so a thin crest stays unbroken; then a gap one sub-cell (~50 m) wide with reef on both sides is closed (the Atlas
 * leaves slivers between its shapes; a real gap that narrow is a listed channel, whose gate opens it again), but never
 * a pool's cell: a pool shows wherever it holds a cell's centre.
 */
function reefMask(raster: FlowRaster, shapes: readonly (readonly RimRing[])[], frame: Frame): Uint8Array {
  const { south, west, stepLat, stepLon, rows, columns } = raster;
  const mask = new Uint8Array(rows * columns);
  const scratch: FlowRaster = { ...raster, kind: mask };
  // Cells inside a shape's outer ring: with the mask, which of them are its pools (left open by the closing below).
  const outer = new Uint8Array(rows * columns);
  const outerScratch: FlowRaster = { ...raster, kind: outer };
  for (const shape of shapes) {
    // The pools inside a reef top stay water; only the outer edge is walked, so a thin crest stays unbroken.
    fillRings(scratch, shape, 1);
    if (shape.length > 1) fillRings(outerScratch, [shape[0]], 1);
    const ring = shape[0];
    for (let index = 0; index + 1 < ring.length; index += 1) {
      const [lat1, lon1] = ring[index];
      const [lat2, lon2] = ring[index + 1];
      const km = Math.hypot((lat2 - lat1) * KM_PER_DEG_LAT, (lon2 - lon1) * frame.kmLon);
      const steps = Math.max(1, Math.ceil(km / ((stepLat * KM_PER_DEG_LAT) / 2)));
      for (let step = 0; step <= steps; step += 1) {
        const t = step / steps;
        const row = Math.floor((lat1 + (lat2 - lat1) * t - south) / stepLat);
        const column = Math.floor((lon1 + (lon2 - lon1) * t - west) / stepLon);
        if (row >= 0 && row < rows && column >= 0 && column < columns) mask[row * columns + column] = 1;
      }
    }
  }
  const closed = mask.slice();
  for (let row = 1; row + 1 < rows; row += 1) {
    for (let cell = row * columns + 1; cell < (row + 1) * columns - 1; cell += 1) {
      if (mask[cell] || outer[cell]) continue;
      const below = cell - columns;
      const above = cell + columns;
      if (mask[below] + mask[above] === 2 || mask[cell - 1] + mask[cell + 1] === 2 || mask[below - 1] + mask[above + 1] === 2 || mask[below + 1] + mask[above - 1] === 2) closed[cell] = 1;
    }
  }
  return closed;
}

/** Islands on the rim this close to the outline get a reef flat round them (km). */
const FRINGE_REACH_KM = 1;

/**
 * A reef flat one sub-cell wide round every island near the outline: a rim island always has one, and where the Atlas
 * has not mapped the rim (parts of the north) the islands are all there is to go on.
 */
function fringeIslands(raster: FlowRaster, fine: FlowRaster, reefTops: Uint8Array, outline: RimRing, frame: Frame): void {
  const { rows, columns, kind } = fine;
  const band = reefBand(raster, outline, FRINGE_REACH_KM, frame);
  const add: number[] = [];
  for (let row = 1; row + 1 < rows; row += 1) {
    const first = Math.floor(row / SHORE_SPLIT) * raster.columns;
    for (let column = 1; column + 1 < columns; column += 1) {
      const cell = row * columns + column;
      if (kind[cell] === KIND_LAND || reefTops[cell]) continue;
      if (kind[cell - 1] !== KIND_LAND && kind[cell + 1] !== KIND_LAND && kind[cell - columns] !== KIND_LAND && kind[cell + columns] !== KIND_LAND) continue;
      if (band.distance[first + Math.floor(column / SHORE_SPLIT)] <= FRINGE_REACH_KM) add.push(cell);
    }
  }
  for (const cell of add) reefTops[cell] = 1;
}

/** The raster's box on sub-cells, SHORE_SPLIT a side of each cell: sea and lagoon, nothing drawn in it yet. */
function finer(raster: FlowRaster): FlowRaster {
  const size = raster.rows * raster.columns * SHORE_SPLIT * SHORE_SPLIT;
  const none = new Float32Array(0);
  return {
    ...raster,
    stepLat: raster.stepLat / SHORE_SPLIT,
    stepLon: raster.stepLon / SHORE_SPLIT,
    rows: raster.rows * SHORE_SPLIT,
    columns: raster.columns * SHORE_SPLIT,
    vEast: none,
    vNorth: none,
    kind: new Uint8Array(size),
    gate: new Uint8Array(size),
  };
}

/** A cell with fewer open sub-cells joined together than this, and no passage in it, is land. */
const WATER_MIN_BITS = 4;

/**
 * Draws the reef tops and islands on ~50 m sub-cells and takes each ~200 m cell's water from them (FlowRaster.kind and
 * .shore). A wall as coarse as a cell shut real channels some 300 m wide between two lagoon reefs (Furanafushi and Kandu
 * Oiy Giri, Girifushi and Thanburudhoo, Jan 2027) and left square blanks beside every reef. A cell holds one velocity,
 * so it is the water of one side: of its open sub-cells, the largest patch joined side by side (the one with a
 * channel's passage first), and what a crest cuts off in the same cell is covered too, or water would leak through the
 * crest within the cell. Returns which cells have reef in them.
 */
function* drawWalls(
  raster: FlowRaster,
  reefs: readonly (readonly RimRing[])[],
  outline: RimRing,
  islands: readonly RimRing[],
  channels: readonly FlowChannel[],
  frame: Frame,
): Generator<void, Uint8Array> {
  const fine = finer(raster);
  fillRing(fine, outline, KIND_LAGOON);
  const lagoon = fine.kind.slice();
  for (const island of islands) fillRing(fine, island, KIND_LAND);
  yield;
  const reefTops = reefMask(fine, reefs, frame);
  yield;
  fringeIslands(raster, fine, reefTops, outline, frame);
  yield;
  const passage = cutPassages(fine, reefTops, channels, frame);
  yield;
  const { rows, columns } = raster;
  // An uncovered cell goes by its centre, whatever island was filled over it.
  const lagoonCells = new Uint8Array(rows * columns);
  fillRing({ ...raster, kind: lagoonCells }, outline, KIND_LAGOON);
  const bits = new Uint16Array(rows * columns);
  const reefBits = new Uint16Array(rows * columns);
  const hasReef = new Uint8Array(rows * columns);
  const patch = new Int8Array(SHORE_SPLIT * SHORE_SPLIT);
  const queue = new Int8Array(SHORE_SPLIT * SHORE_SPLIT);
  /** Each sub-cell's place on the finer grid from its cell's south-west one. */
  const subs = Int32Array.from(patch, (_, bit) => Math.floor(bit / SHORE_SPLIT) * fine.columns + (bit % SHORE_SPLIT));
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const cell = row * columns + column;
      const corner = row * SHORE_SPLIT * fine.columns + column * SHORE_SPLIT;
      let covered = 0;
      let inPassage = false;
      for (let bit = 0; bit < patch.length; bit += 1) {
        const sub = corner + subs[bit];
        if (passage[sub]) inPassage = true;
        if (reefTops[sub]) hasReef[cell] = 1;
        const wall = fine.kind[sub] === KIND_LAND || (reefTops[sub] === 1 && passage[sub] === 0);
        patch[bit] = wall ? 0 : -1;
        if (wall) covered += 1;
      }
      if (covered === 0) {
        raster.kind[cell] = lagoonCells[cell];
        if (inPassage) raster.gate[cell] = 1;
        continue;
      }
      // The patches of open sub-cells, numbered from 1.
      let best = 0;
      let bestSize = 0;
      let bestPasses = false;
      let id = 0;
      for (let start = 0; start < patch.length; start += 1) {
        if (patch[start] !== -1) continue;
        id += 1;
        let size = 0;
        let passes = false;
        queue[size] = start;
        size += 1;
        patch[start] = id;
        for (let next = 0; next < size; next += 1) {
          const bit = queue[next];
          if (passage[corner + subs[bit]]) passes = true;
          const visit = (other: number) => {
            if (patch[other] !== -1) return;
            patch[other] = id;
            queue[size] = other;
            size += 1;
          };
          if (bit % SHORE_SPLIT > 0) visit(bit - 1);
          if (bit % SHORE_SPLIT < SHORE_SPLIT - 1) visit(bit + 1);
          if (bit >= SHORE_SPLIT) visit(bit - SHORE_SPLIT);
          if (bit < patch.length - SHORE_SPLIT) visit(bit + SHORE_SPLIT);
        }
        if (passes === bestPasses ? size > bestSize : passes) {
          best = id;
          bestSize = size;
          bestPasses = passes;
        }
      }
      if (bestSize < WATER_MIN_BITS && !bestPasses) {
        raster.kind[cell] = KIND_LAND;
        continue;
      }
      let inside = 0;
      for (let bit = 0; bit < patch.length; bit += 1) {
        if (patch[bit] === best) inside += lagoon[corner + subs[bit]] === KIND_LAGOON ? 1 : 0;
        else {
          bits[cell] |= 1 << bit;
          if (fine.kind[corner + subs[bit]] !== KIND_LAND) reefBits[cell] |= 1 << bit;
        }
      }
      raster.kind[cell] = 2 * inside > bestSize ? KIND_LAGOON : KIND_SEA;
      if (bestPasses) raster.gate[cell] = 1;
    }
  }
  raster.shore = bits;
  raster.reefShore = reefBits;
  raster.openRim = true;
  outsideReef(raster);
  return hasReef;
}

/** Water inside the outline but outside its reef lies within this many cells of the sea. */
const OUTSIDE_CELLS = 3;

/**
 * Makes sea of the water between the outline and the reef behind it, where the outline runs a little outside the reef:
 * water joined to the lagoon only through a channel's passage, no cell of it farther than OUTSIDE_CELLS from the sea. Taken as
 * lagoon it rose with the tide, and a narrow passage's water went to fill it instead of running in (Thiladhunmathi's
 * 40 m cut at 5.345° N, 2 Jan 2027). The channel's mouth is then where its passage starts.
 */
function outsideReef(raster: FlowRaster): void {
  const { rows, columns, kind, gate } = raster;
  const size = rows * columns;
  const seen = new Uint8Array(size);
  const queue = new Int32Array(size);
  const nearSea = (cell: number) => {
    const row = Math.floor(cell / columns);
    const column = cell % columns;
    for (let r = Math.max(0, row - OUTSIDE_CELLS); r <= Math.min(rows - 1, row + OUTSIDE_CELLS); r += 1) {
      for (let c = Math.max(0, column - OUTSIDE_CELLS); c <= Math.min(columns - 1, column + OUTSIDE_CELLS); c += 1) {
        if (kind[r * columns + c] === KIND_SEA) return true;
      }
    }
    return false;
  };
  const strips: number[][] = [];
  let largest = 0;
  for (let start = 0; start < size; start += 1) {
    if (kind[start] !== KIND_LAGOON || gate[start] || seen[start]) continue;
    let count = 0;
    let atSea = false;
    let atGate = false;
    let strip = true;
    const visit = (cell: number, side: number, northward: boolean) => {
      if (kind[cell] === KIND_LAND || (kind[cell] === KIND_LAGOON && seen[cell]) || openShare(raster, side, northward) === 0) return;
      if (kind[cell] === KIND_LAGOON && gate[cell]) {
        atGate = true;
        return;
      }
      if (kind[cell] === KIND_SEA) {
        atSea = true;
        return;
      }
      seen[cell] = 1;
      queue[count] = cell;
      count += 1;
    };
    seen[start] = 1;
    queue[0] = start;
    count = 1;
    for (let next = 0; next < count; next += 1) {
      const cell = queue[next];
      if (strip && !nearSea(cell)) strip = false;
      if (cell + columns < size) visit(cell + columns, cell, true);
      if (cell >= columns) visit(cell - columns, cell - columns, true);
      if ((cell + 1) % columns !== 0) visit(cell + 1, cell, false);
      if (cell % columns !== 0) visit(cell - 1, cell - 1, false);
    }
    largest = Math.max(largest, count);
    if (strip && atSea && atGate) strips.push(Array.from(queue.subarray(0, count)));
  }
  // A small atoll's whole lagoon may lie that near the sea: the largest water inside the outline is the lagoon.
  for (const cells of strips) if (cells.length < largest) for (const cell of cells) kind[cell] = KIND_SEA;
}

/** Whether reef or an island lies within `km` of a point. */
function wallNear(raster: FlowRaster, reefTops: Uint8Array, lat: number, lon: number, km: number, frame: Frame): boolean {
  const { south, west, stepLat, stepLon, rows, columns } = raster;
  const rowFrom = Math.max(0, Math.floor((lat - km / KM_PER_DEG_LAT - south) / stepLat));
  const rowTo = Math.min(rows - 1, Math.floor((lat + km / KM_PER_DEG_LAT - south) / stepLat));
  const columnFrom = Math.max(0, Math.floor((lon - km / frame.kmLon - west) / stepLon));
  const columnTo = Math.min(columns - 1, Math.floor((lon + km / frame.kmLon - west) / stepLon));
  for (let row = rowFrom; row <= rowTo; row += 1) {
    for (let column = columnFrom; column <= columnTo; column += 1) {
      const cell = row * columns + column;
      if (reefTops[cell] || raster.kind[cell] === KIND_LAND || (raster.shore != null && raster.shore[cell] !== 0)) return true;
    }
  }
  return false;
}

/**
 * A gap's passage starts within this far of its point along its axis, or half its width if more (open water before
 * the reef is skipped), km: no farther, so a gap already open does not cut an unrelated reef inside the lagoon.
 */
const PASSAGE_START_KM = 0.4;
/** And runs through at most this much reef, km: the widest bridged gaps cross reef flats 2 to 3 km across. */
const PASSAGE_MAX_KM = 3;
/** A passage is at least this wide each side of its axis, km: three sub-cells across, so it stays joined on a slant. */
const PASSAGE_HALF_KM = 0.075;
/** A pool in a reef flat (open water with reef again beyond it) up to this long along the axis does not end the passage, km. */
const PASSAGE_POOL_KM = 0.4;

/**
 * Opens each channel's passage through the reef tops: lines along its axis, both ways from its point and spaced half a
 * sub-cell across its width (at least PASSAGE_HALF_KM either side). Each line skips up to
 * PASSAGE_START_KM (or half the gap's width) of open water, then opens every reef cell until it is through to open
 * water again (a pool of up to PASSAGE_POOL_KM with reef beyond does not end it) or meets an island, at most
 * PASSAGE_MAX_KM of reef. Both ways, so a gap is as open on the ebb as on the flood, and a reef flat bridging
 * it, however thick, does not shut it. Only where reef shuts the middle line, though: a gap whose middle is open
 * water both ways is open, and the reef its other lines meet is its banks, left standing (a gap measured wider than
 * its water would otherwise bore through the reef beside it). Returns the sub-cells opened; the cells they are in
 * become gates (drawWalls). `raster` is the finer one, its land the islands.
 */
function cutPassages(raster: FlowRaster, reefTops: Uint8Array, channels: readonly FlowChannel[], frame: Frame): Uint8Array {
  const passage = new Uint8Array(raster.rows * raster.columns);
  const stepKm = CELL_KM / SHORE_SPLIT / 2;
  for (const site of channels) {
    if (!inRaster(raster, site)) continue;
    const half = Math.max(widthOf(site) / 2, PASSAGE_HALF_KM);
    const radians = (site.headingDeg * Math.PI) / 180;
    const he = Math.sin(radians);
    const hn = Math.cos(radians);
    const lanes = Math.ceil(half / stepKm);
    const startKm = Math.max(PASSAGE_START_KM, half);
    /** The reef cells one line opens, one way: none when it runs on open water past startKm. */
    const laneCells = (across: number, way: number): number[] => {
      const cells: number[] = [];
      let inReef = false;
      let reefKm = 0;
      let waterKm = 0;
      for (let along = 0; along <= startKm + PASSAGE_MAX_KM; along += stepKm) {
        const east = way * along * he + across * hn;
        const north = way * along * hn - across * he;
        const cell = cellAt(raster, site.lat + north / KM_PER_DEG_LAT, site.lon + east / frame.kmLon);
        if (cell < 0 || raster.kind[cell] === KIND_LAND) break;
        if (reefTops[cell]) {
          inReef = true;
          waterKm = 0;
          cells.push(cell);
          reefKm += stepKm;
          if (reefKm > PASSAGE_MAX_KM) break;
        } else if (inReef) {
          // Through to open water, unless it is a pool with more reef beyond.
          waterKm += stepKm;
          if (waterKm > PASSAGE_POOL_KM) break;
        } else if (along > startKm) {
          break;
        }
      }
      return cells;
    };
    if (laneCells(0, 1).length === 0 && laneCells(0, -1).length === 0) continue;
    for (let lane = -lanes; lane <= lanes; lane += 1) {
      const across = Math.max(-half, Math.min(half, lane * stepKm));
      for (const way of [1, -1]) {
        for (const cell of laneCells(across, way)) {
          passage[cell] = 1;
        }
      }
    }
  }
  return passage;
}

/**
 * How much to scale the lagoon model's flow, which has no physical unit, so it agrees with the channels: the water a
 * running channel carries (speed × width) spread over a half circle inside it runs at speed × width / (π r), and the
 * lagoon model's own flow SCALE_AT_KM inside the channel (before the fans and jets go on top) is set to that. The
 * median over the channels, held to LAGOON_SCALE_RANGE; DEFAULT_LAGOON_SCALE when none runs.
 */
function lagoonScale(
  raster: FlowRaster,
  lagoon: { grid: LagoonGrid; east: Float32Array; north: Float32Array },
  channels: readonly FlowChannel[],
  frame: Frame,
): number {
  const ratios: number[] = [];
  for (const channel of channels) {
    if (bandOf(channel) < SCALE_MIN_KNOTS) continue;
    const radians = (channel.headingDeg * Math.PI) / 180;
    // Inside is downstream on the flood and upstream on the ebb: of the two points SCALE_AT_KM along the channel's
    // heading, use the one in the lagoon. A channel with both or neither there (an island, off the raster) is skipped.
    const inside = [1, -1]
      .map((sign) => ({
        lat: channel.lat + (sign * SCALE_AT_KM * Math.cos(radians)) / KM_PER_DEG_LAT,
        lon: channel.lon + (sign * SCALE_AT_KM * Math.sin(radians)) / frame.kmLon,
      }))
      .filter((point) => {
        const cell = cellAt(raster, point.lat, point.lon);
        return cell >= 0 && raster.kind[cell] === KIND_LAGOON;
      });
    if (inside.length !== 1) continue;
    const [{ lat, lon }] = inside;
    const model = Math.hypot(bilinear(lagoon.grid, lagoon.east, lat, lon), bilinear(lagoon.grid, lagoon.north, lat, lon));
    if (!(model > 0.02)) continue;
    ratios.push((channel.knots * widthOf(channel)) / (Math.PI * SCALE_AT_KM) / model);
  }
  if (ratios.length === 0) return DEFAULT_LAGOON_SCALE;
  ratios.sort((a, b) => a - b);
  const median = ratios[Math.floor(ratios.length / 2)];
  return Math.max(LAGOON_SCALE_RANGE[0], Math.min(LAGOON_SCALE_RANGE[1], median));
}

type Blend = { weight: Float32Array; east: Float32Array; north: Float32Array };

function newBlend(raster: FlowRaster): Blend {
  const size = raster.rows * raster.columns;
  return { weight: new Float32Array(size), east: new Float32Array(size), north: new Float32Array(size), };
}

const inRaster = (raster: FlowRaster, site: { lat: number; lon: number }) =>
  site.lat >= raster.south && site.lat <= raster.north && site.lon >= raster.west && site.lon <= raster.east;

/**
 * The upstream fan: the water a channel carries comes from all round its mouth on the upstream side, so toward the
 * mouth at speed × (width / 2) / r, the channel's own speed at its edge and less with distance, fading out at FAN_KM.
 * Added to the flow already there: a current running past the mouth is bent toward it, more the closer it passes.
 * Cells within the channel's width of the mouth are gates. A channel with a solved section gets the gates only.
 */
function addFans(raster: FlowRaster, channels: readonly FlowChannel[], frame: Frame): void {
  for (const site of channels) {
    if (!inRaster(raster, site)) continue;
    const half = widthOf(site) / 2;
    const radians = (site.headingDeg * Math.PI) / 180;
    const he = Math.sin(radians);
    const hn = Math.cos(radians);
    forCellsNear(raster, site.lat, site.lon, FAN_KM, frame, (cell, dx, dy) => {
      if (raster.kind[cell] === KIND_LAND) return;
      const r = Math.hypot(dx, dy);
      if (r <= Math.max(half, 0.15)) raster.gate[cell] = 1;
      const along = dx * he + dy * hn;
      if (site.areaM2 != null || along > 0 || r > FAN_KM) return;
      const speed = (site.knots * half) / Math.max(r, half);
      // Toward the mouth, turning to the channel's own heading as it gets there.
      const toward = r > 0 ? [-dx / r, -dy / r] : [he, hn];
      const settle = smooth(1 - r / (2 * half));
      const fade = 1 - smooth(r / FAN_KM);
      const de = toward[0] * (1 - settle) + he * settle;
      const dn = toward[1] * (1 - settle) + hn * settle;
      raster.vEast[cell] += speed * de * fade;
      raster.vNorth[cell] += speed * dn * fade;
    });
  }
}

/**
 * The downstream jet: a plane jet from the mouth along the heading, its half-width growing by JET_SPREAD per km and its
 * speed falling so momentum (speed² × width) is kept. Blended over what is there, so it hands over to the lagoon or the
 * sea as it slows. Cells close behind the mouth, where the jet is still the channel's own width, are gates.
 */
function jetBlend(raster: FlowRaster, channels: readonly FlowChannel[], frame: Frame): Blend {
  const blend = newBlend(raster);
  for (const site of channels) {
    if (!inRaster(raster, site)) continue;
    const half0 = widthOf(site) / 2;
    const radians = (site.headingDeg * Math.PI) / 180;
    const he = Math.sin(radians);
    const hn = Math.cos(radians);
    forCellsNear(raster, site.lat, site.lon, JET_DOWN_KM, frame, (cell, dx, dy) => {
      if (raster.kind[cell] === KIND_LAND) return;
      const along = dx * he + dy * hn;
      if (along < -half0 || along > JET_DOWN_KM) return;
      const across = -dx * hn + dy * he;
      const s = Math.max(0, along);
      const half = half0 + JET_SPREAD * s;
      const weight = Math.exp(-((across / half) ** 2)) * (1 - smooth(s / JET_DOWN_KM)) * jetShare(site, raster.kind[cell], s);
      if (weight < 0.01) return;
      const speed = site.knots * Math.sqrt(half0 / half);
      if (s < half0 && Math.abs(across) < half0) raster.gate[cell] = 1;
      blend.weight[cell] += weight;
      blend.east[cell] += weight * speed * he;
      blend.north[cell] += weight * speed * hn;
    });
  }
  return blend;
}

/**
 * How much of a solved channel's jet is laid over water deeper than its own, the rest staying as it runs there: the balance takes the lagoon and the
 * sea to be LAGOON_DEPTH_M and SEA_DEPTH_M deep, and at full speed a shallow channel's jet would carry more water there
 * than comes through it, which could only run back in a circle beside it. Within JET_FULL_KM of the gap,
 * where the channel shows its own strength, it keeps all of it.
 */
function jetShare(channel: FlowChannel, kind: number, alongKm: number): number {
  if (channel.areaM2 == null || alongKm <= JET_FULL_KM) return 1;
  return Math.min(1, channel.areaM2 / (widthOf(channel) * 1000) / (kind === KIND_LAGOON ? LAGOON_DEPTH_M : SEA_DEPTH_M));
}

function applyBlend(raster: FlowRaster, blend: Blend): void {
  for (let cell = 0; cell < blend.weight.length; cell += 1) {
    const total = blend.weight[cell];
    if (total <= 0) continue;
    const share = Math.min(1, total);
    raster.vEast[cell] = raster.vEast[cell] * (1 - share) + (blend.east[cell] / total) * share;
    raster.vNorth[cell] = raster.vNorth[cell] * (1 - share) + (blend.north[cell] / total) * share;
  }
}

/** The open-sea raster reaches this far past the outermost ring points, km. */
const SEA_REACH_KM = 30;

/**
 * The open sea between the atolls: the ocean model's current (`sea`), or without it the ring points' (every atoll's,
 * `points`) blended, on cells of about SEA_CELL_KM, no gates. `land` is what water cannot cross out there, as boxes: islands outside every outline, and
 * the outlines' own boxes, so a particle stops at an atoll whose own raster is not built (one that is built covers
 * a margin round its box and takes the particle over first). Particles drift through it and pass to an atoll's
 * raster where one covers them (FlowParticles.step), so the ocean current shows between the atolls and carries on
 * along their reefs and into their channels. Null with no points.
 */
export function buildSeaRaster(points: readonly OceanPoint[], land: readonly Box[] = [], sea: FlowSea | null = null): FlowRaster | null {
  if (points.length === 0) return null;
  const box: Box = { south: Infinity, north: -Infinity, west: Infinity, east: -Infinity };
  for (const point of points) {
    box.south = Math.min(box.south, point.lat);
    box.north = Math.max(box.north, point.lat);
    box.west = Math.min(box.west, point.lon);
    box.east = Math.max(box.east, point.lon);
  }
  const frame = frameAt((box.south + box.north) / 2);
  const raster = emptyRaster("sea", padded(box, SEA_REACH_KM, frame), frame, SEA_CELL_KM, MAX_SEA_CELLS);
  raster.regional = true;
  const seaAt = seaCurrent(sea, points, frame);
  const { south, west, stepLat, stepLon, rows, columns } = raster;
  for (const item of land) {
    // Every cell the box touches: a 2 km cell holds land when any of it is land.
    const rowFrom = Math.max(0, Math.floor((item.south - south) / stepLat));
    const rowTo = Math.min(rows - 1, Math.floor((item.north - south) / stepLat));
    const columnFrom = Math.max(0, Math.floor((item.west - west) / stepLon));
    const columnTo = Math.min(columns - 1, Math.floor((item.east - west) / stepLon));
    for (let row = rowFrom; row <= rowTo; row += 1) {
      for (let column = columnFrom; column <= columnTo; column += 1) raster.kind[row * columns + column] = KIND_LAND;
    }
  }
  for (let row = 0; row < rows; row += 1) {
    const lat = south + (row + 0.5) * stepLat;
    for (let column = 0; column < columns; column += 1) {
      const cell = row * columns + column;
      if (raster.kind[cell] === KIND_LAND) continue;
      const [ve, vn] = seaAt(lat, west + (column + 0.5) * stepLon);
      raster.vEast[cell] = ve;
      raster.vNorth[cell] = vn;
    }
  }
  return raster;
}

/** Whether an atoll's raster (not the open sea's) covers a point. */
function coveredByAtoll(rasters: readonly FlowRaster[], lat: number, lon: number): boolean {
  return rasters.some((raster) => !raster.regional && cellAt(raster, lat, lon) >= 0);
}

/**
 * Whether another atoll's raster than `at` has its reef side there: lagoon or land. Neighbouring atolls' rasters
 * overlap in their sea margins, and each knows only its own outline and islands, so a particle on one must not drift
 * across the other's reef where that one says there is no open sea.
 */
function otherAtollSaysNotSea(rasters: readonly FlowRaster[], at: number, lat: number, lon: number): boolean {
  for (let other = 0; other < rasters.length; other += 1) {
    if (other === at || rasters[other].regional) continue;
    const cell = cellAt(rasters[other], lat, lon);
    // What it only has as its neighbour's is that one's to say.
    if (cell < 0 || rasters[other].neighbour?.[cell] === 1) continue;
    if (rasters[other].kind[cell] !== KIND_SEA || landAt(rasters[other], lat, lon)) return true;
  }
  return false;
}

/** How far a point is inside a raster's box, km: each atoll's raster is its outline's box grown by SEA_MARGIN_KM. */
function depthIn(raster: FlowRaster, lat: number, lon: number): number {
  const kmLon = KM_PER_DEG_LON * Math.cos((lat * Math.PI) / 180);
  return Math.min((lat - raster.south) * KM_PER_DEG_LAT, (raster.north - lat) * KM_PER_DEG_LAT, (lon - raster.west) * kmLon, (raster.east - lon) * kmLon);
}

/** A particle on one atoll's sea moves to a neighbour's only once the neighbour's outline is this much nearer, km. */
export const HAND_OVER_KM = 0.5;

/** A raster's distance to its own outline at a point, km, or null beyond WALL_BAND_KM (or with no edge). */
function edgeKmAt(raster: FlowRaster, lat: number, lon: number): number | null {
  const cell = cellAt(raster, lat, lon);
  if (cell < 0 || !raster.edge || raster.edge[cell] === EDGE_FAR) return null;
  return raster.edge[cell] / 10;
}

/**
 * Another atoll's raster than `at` with open sea at the point and its own outline nearer by more than `byKm`, or -1.
 * Where two atolls' sea margins overlap, the nearer atoll draws the water: its walls and channels are there, the other
 * knows only its own. Within WALL_BAND_KM of a reef the distance to each outline decides (one with its reef that near
 * beats one without); farther out, where neither is, the raster the point is deepest inside (its outline's box grown by
 * the same margin).
 */
function nearerAtollSea(rasters: readonly FlowRaster[], at: number, lat: number, lon: number, byKm: number): number {
  const ownEdge = edgeKmAt(rasters[at], lat, lon);
  let best = -1;
  let bestEdge = ownEdge == null ? Infinity : ownEdge - byKm;
  let bestDepth = ownEdge == null ? depthIn(rasters[at], lat, lon) + byKm : Infinity;
  for (let other = 0; other < rasters.length; other += 1) {
    if (other === at || rasters[other].regional) continue;
    const cell = cellAt(rasters[other], lat, lon);
    if (cell < 0 || rasters[other].kind[cell] !== KIND_SEA || landAt(rasters[other], lat, lon)) continue;
    const edge = edgeKmAt(rasters[other], lat, lon);
    if (edge != null) {
      if (edge < bestEdge) {
        best = other;
        bestEdge = edge;
        bestDepth = Infinity;
      }
    } else if (bestEdge === Infinity) {
      const depth = depthIn(rasters[other], lat, lon);
      if (depth > bestDepth) {
        best = other;
        bestDepth = depth;
      }
    }
  }
  return best;
}

/**
 * Another atoll's raster than `at` with its lagoon at the point behind an open rim (reef tops drawn, so its outline is
 * no wall there): water running in from this raster's sea goes on into that lagoon on that raster. -1 when none.
 */
function openLagoonOf(
  rasters: readonly FlowRaster[],
  at: number,
  from: { lat: number; lon: number },
  lat: number,
  lon: number,
): number {
  for (let other = 0; other < rasters.length; other += 1) {
    const raster = rasters[other];
    if (other === at || raster.regional || !raster.openRim) continue;
    const cell = cellAt(raster, lat, lon);
    if (cell < 0 || raster.kind[cell] !== KIND_LAGOON) continue;
    // Not over that atoll's own reef top on the way in.
    if (!stopsBetween(raster, cellAt(raster, from.lat, from.lon), cell)) return other;
  }
  return -1;
}

/** The cell index at a point, or -1 off the raster. */
export function cellAt(raster: FlowRaster, lat: number, lon: number): number {
  const row = Math.floor((lat - raster.south) / raster.stepLat);
  const column = Math.floor((lon - raster.west) / raster.stepLon);
  if (row < 0 || row >= raster.rows || column < 0 || column >= raster.columns) return -1;
  return row * raster.columns + column;
}

/** On screen, speed goes as knots^SCREEN_EXPONENT: the factor to scale a velocity of `speed` knots by. */
export const screenFactor = (speed: number) => (speed > 1e-6 ? speed ** (SCREEN_EXPONENT - 1) : 0);

/**
 * Whether water moving from cell `from` to cell `to` must stop: off the raster, on land (an island or a reef top), or,
 * on a raster with no reef tops (openRim unset), across the outline anywhere but a channel's gate; on one with them, over
 * land anywhere on the way (a long step at low zoom). Particles and the reduced-motion streamlines share it.
 */
export function stopsBetween(raster: FlowRaster, from: number, to: number): boolean {
  return (
    to < 0 ||
    raster.kind[to] === KIND_LAND ||
    (!raster.openRim && from >= 0 && raster.kind[from] !== raster.kind[to] && !raster.gate[from] && !raster.gate[to]) ||
    (raster.openRim === true && from >= 0 && landBetween(raster, from, to))
  );
}

/**
 * Whether the atoll's own land, or its outline where that is the wall (openRim unset), lies between a cell and one that is
 * its neighbour's: a long step at low zoom can span the reef and the whole strait.
 */
function ownWallBetween(raster: FlowRaster, from: number, to: number): boolean {
  if (from < 0) return false;
  return (!raster.openRim && raster.kind[from] === KIND_LAGOON && !raster.gate[from]) || landBetween(raster, from, to, true);
}

/**
 * Whether land lies on the straight line from cell `from` to cell `to`: at low zoom a step spans several cells, and a
 * reef top one or two cells thick must not be stepped over. With `ownOnly`, a neighbour's cells are not land.
 */
function landBetween(raster: FlowRaster, from: number, to: number, ownOnly = false): boolean {
  const { columns, kind, neighbour } = raster;
  const isLand = (cell: number) => kind[cell] === KIND_LAND && !(ownOnly && neighbour?.[cell] === 1);
  const row1 = Math.floor(from / columns);
  const column1 = from - row1 * columns;
  const row2 = Math.floor(to / columns);
  const column2 = to - row2 * columns;
  const steps = 2 * Math.max(Math.abs(row2 - row1), Math.abs(column2 - column1));
  let lastRow = row1;
  let lastColumn = column1;
  for (let step = 1; step <= steps; step += 1) {
    const t = step / steps;
    const row = Math.round(row1 + (row2 - row1) * t);
    const column = Math.round(column1 + (column2 - column1) * t);
    if (isLand(row * columns + column)) return true;
    // A diagonal move passes between two corner cells: land on either is a wall (a reef line drawn corner to corner).
    if (row !== lastRow && column !== lastColumn) {
      if (isLand(lastRow * columns + column) || isLand(row * columns + lastColumn)) return true;
    }
    lastRow = row;
    lastColumn = column;
  }
  return false;
}

/** Whether two water cells meet at a side with no open part: a cell and the one north (or east) of it. */
function shutSide(raster: FlowRaster, cell: number, northward: boolean): boolean {
  const other = cell + (northward ? raster.columns : 1);
  return raster.kind[cell] !== KIND_LAND && raster.kind[other] !== KIND_LAND && openShare(raster, cell, northward) === 0;
}

/**
 * Bilinear velocity (knots) at a point into `out` [east, north]; false off the raster. Water behind a reef or an island on
 * the cells' own shore (no open side to it) has no say: it runs its own way on the other side.
 */
export function velocityAt(raster: FlowRaster, lat: number, lon: number, out: Float64Array | number[]): boolean {
  const y = (lat - raster.south) / raster.stepLat - 0.5;
  const x = (lon - raster.west) / raster.stepLon - 0.5;
  if (y < -0.5 || x < -0.5 || y > raster.rows - 0.5 || x > raster.columns - 0.5) return false;
  const row = Math.max(0, Math.min(raster.rows - 2, Math.floor(y)));
  const column = Math.max(0, Math.min(raster.columns - 2, Math.floor(x)));
  const fy = Math.max(0, Math.min(1, y - row));
  const fx = Math.max(0, Math.min(1, x - column));
  const c00 = row * raster.columns + column;
  const c01 = c00 + 1;
  const c10 = c00 + raster.columns;
  const c11 = c10 + 1;
  const { shore } = raster;
  if (shore && (shore[c00] || shore[c01] || shore[c10] || shore[c11])) {
    const north = fy >= 0.5;
    const east = fx >= 0.5;
    const own = north ? (east ? c11 : c10) : east ? c01 : c00;
    const beside = north ? (east ? c10 : c11) : east ? c00 : c01;
    const along = north ? (east ? c01 : c00) : east ? c11 : c10;
    const corner = north ? (east ? c00 : c01) : east ? c10 : c11;
    const row0 = north ? c10 : c00;
    const row1 = north ? c00 : c10;
    const column0 = east ? c01 : c00;
    const column1 = east ? c00 : c01;
    const toBeside = !shutSide(raster, row0, false);
    const toAlong = !shutSide(raster, column0, true);
    // Round a land cell there is no way.
    const toCorner =
      (toBeside && raster.kind[beside] !== KIND_LAND && !shutSide(raster, column1, true)) ||
      (toAlong && raster.kind[along] !== KIND_LAND && !shutSide(raster, row1, false));
    if (!toBeside || !toAlong || !toCorner) {
      const away = east ? 1 - fx : fx;
      const up = north ? 1 - fy : fy;
      const wOwn = (1 - away) * (1 - up);
      const wBeside = toBeside ? away * (1 - up) : 0;
      const wAlong = toAlong ? (1 - away) * up : 0;
      const wCorner = toCorner ? away * up : 0;
      const sum = wOwn + wBeside + wAlong + wCorner;
      const mixOpen = (values: Float32Array) => (values[own] * wOwn + values[beside] * wBeside + values[along] * wAlong + values[corner] * wCorner) / sum;
      out[0] = mixOpen(raster.vEast);
      out[1] = mixOpen(raster.vNorth);
      return true;
    }
  }
  const mix = (values: Float32Array) =>
    (values[c00] * (1 - fx) + values[c01] * fx) * (1 - fy) + (values[c10] * (1 - fx) + values[c11] * fx) * fy;
  out[0] = mix(raster.vEast);
  out[1] = mix(raster.vNorth);
  return true;
}

/**
 * The eddies water carries: a few slow waves of swirl, each with its direction (radians), its length and its turn in
 * time (radians a second). Lengths are in knot-seconds, the way a knot of flow goes on screen in a second, so they look
 * the same at every zoom. What they add never piles water up or thins it out (each wave's push is square to it), and
 * averages to nothing, so the water still heads where the forecast says.
 */
const EDDIES: readonly { east: number; north: number; size: number; turn: number; phase: number; share: number }[] = [
  { angle: 0.4, length: 8.2, turn: 0.55, phase: 0.3, share: 0.34 },
  { angle: 1.9, length: 6.1, turn: -0.7, phase: 2.1, share: 0.28 },
  { angle: 3.3, length: 4.7, turn: 0.9, phase: 4.4, share: 0.22 },
  { angle: 5.2, length: 3.3, turn: -1.2, phase: 1.2, share: 0.16 },
].map(({ angle, length, ...rest }) => {
  const east = (Math.cos(angle) * 2 * Math.PI) / length;
  const north = (Math.sin(angle) * 2 * Math.PI) / length;
  return { ...rest, east, north, size: Math.hypot(east, north) };
});
/** The most the eddies turn the water aside, as a share of its own speed: mild water wanders, a strong jet holds its line. */
const EDDY_SHARE = 0.75;
const EDDY_CALM_KNOTS = 2.5;
/** What eddyAt's push is multiplied by where the water runs at `speed` knots, for the pace things go on screen. */
export const eddyStrength = (speed: number) => (speed * screenFactor(speed) * EDDY_SHARE) / (1 + speed / EDDY_CALM_KNOTS);

/** The eddies' push at a point (in knot-seconds) and time, east and north, each within about -1 to 1. */
export function eddyAt(x: number, y: number, seconds: number, out: Float64Array | number[]): void {
  let east = 0;
  let north = 0;
  for (const wave of EDDIES) {
    const push = (wave.share * Math.cos(wave.east * x + wave.north * y + wave.turn * seconds + wave.phase)) / wave.size;
    east -= push * wave.north;
    north += push * wave.east;
  }
  out[0] = east;
  out[1] = north;
}

/** The raster that draws the water at a point, by its place in the list; -1 on land and where there is none. */
export function rasterAt(rasters: readonly FlowRaster[], lat: number, lon: number): number {
  for (let at = 0; at < rasters.length; at += 1) {
    const cell = cellAt(rasters[at], lat, lon);
    if (cell < 0 || landAt(rasters[at], lat, lon)) continue;
    // The open sea only where no atoll's raster is: over an atoll that one decides (an island there is land).
    if (rasters[at].regional && coveredByAtoll(rasters, lat, lon)) return -1;
    // Over a neighbour's reef, lagoon or island, that neighbour's raster decides.
    if (!rasters[at].regional && otherAtollSaysNotSea(rasters, at, lat, lon)) continue;
    // On the sea where two atolls' margins overlap, the nearer atoll's raster.
    const nearer = !rasters[at].regional && rasters[at].kind[cell] === KIND_SEA ? nearerAtollSea(rasters, at, lat, lon, 0) : -1;
    return nearer >= 0 ? nearer : at;
  }
  return -1;
}

export type FlowParticlesOptions = {
  /**
   * The web map's drawing: new particles go where the view has the fewest, so the trails lie evenly, and one stopped by
   * a reef keeps its colour while its trail runs up to it. Off, particles are placed at random (the Android app's port
   * and the golden file they share).
   */
  even?: boolean;
  /** Eddies on top of the field (eddyAt), so the water wanders and curls the way water does. */
  eddies?: boolean;
};

/**
 * Particles drifting through a set of rasters. Positions are lat/lon; each keeps a short trail of past positions.
 * A particle is reborn somewhere new when it runs out of life, leaves every raster, lands on an island, or would cross
 * the reef anywhere but a channel's gate.
 */
export class FlowParticles {
  readonly count: number;
  readonly trail: number;
  readonly lat: Float64Array;
  readonly lon: Float64Array;
  readonly speed: Float32Array;
  readonly age: Float32Array;
  readonly life: Float32Array;
  /** Trail ring buffers: trail positions per particle, newest at `head`. `filled` is how many are set. */
  readonly trailLat: Float64Array;
  readonly trailLon: Float64Array;
  readonly head: Uint16Array;
  readonly filled: Uint16Array;
  private readonly rasterOf: Int16Array;
  private readonly velocity = new Float64Array(2);
  /** The water's speed at each trail point, knots, so a trail can be coloured by the water it lies on. */
  readonly trailSpeed: Float32Array;
  /** The water's speed where each particle last moved, knots; -1 until its first step. Unlike `speed` it stays when a reef stops it. */
  readonly water: Float32Array;
  private readonly even: boolean;
  private readonly eddies: boolean;
  private readonly push = new Float64Array(2);
  /** Seconds this flock has run, for the eddies' slow turn. */
  private clock = 0;
  /** Particles per square of the view, about one each if they lay evenly; kept only with `even`. */
  private crowd = new Uint16Array(0);
  private crowdRows = 0;
  private crowdColumns = 0;

  constructor(count: number, trail: number, private readonly random: () => number = Math.random, options: FlowParticlesOptions = {}) {
    this.even = options.even === true;
    this.eddies = options.eddies === true;
    this.trailSpeed = new Float32Array(count * trail);
    this.water = new Float32Array(count);
    this.count = count;
    this.trail = trail;
    this.lat = new Float64Array(count);
    this.lon = new Float64Array(count);
    this.speed = new Float32Array(count);
    this.age = new Float32Array(count);
    this.life = new Float32Array(count);
    this.trailLat = new Float64Array(count * trail);
    this.trailLon = new Float64Array(count * trail);
    this.head = new Uint16Array(count);
    this.filled = new Uint16Array(count);
    this.rasterOf = new Int16Array(count).fill(-1);
  }

  /**
   * Places particle `index` at a random water point of the view on some raster: up to a few tries, after which it
   * waits (no raster) and tries again next step.
   */
  spawn(index: number, rasters: readonly FlowRaster[], view: { south: number; west: number; north: number; east: number }): void {
    this.filled[index] = 0;
    this.age[index] = 0;
    const [least, more] = this.even ? EVEN_LIFE_S : LIFE_S;
    this.life[index] = least + this.random() * more;
    this.rasterOf[index] = -1;
    this.water[index] = -1;
    if (this.random() < FEED_SHARE && this.feed(index, rasters, view)) return;
    let fewest = Infinity;
    for (let attempt = 0; attempt < (this.even ? EVEN_TRIES : 6); attempt += 1) {
      const lat = view.south + this.random() * (view.north - view.south);
      const lon = view.west + this.random() * (view.east - view.west);
      const at = rasterAt(rasters, lat, lon);
      if (at < 0) continue;
      const square = this.even ? this.squareOf(lat, lon, view) : -1;
      const crowd = square >= 0 ? this.crowd[square] : 0;
      if (crowd >= fewest) continue;
      fewest = crowd;
      this.lat[index] = lat;
      this.lon[index] = lon;
      this.rasterOf[index] = at;
      if (fewest === 0) break;
    }
    if (this.rasterOf[index] < 0) return;
    this.pushTrail(index);
    if (this.even) this.addToCrowd(this.lat[index], this.lon[index], view);
  }

  /** The square of the view a point is in, -1 outside it. */
  private squareOf(lat: number, lon: number, view: { south: number; west: number; north: number; east: number }): number {
    const row = Math.floor(((lat - view.south) / (view.north - view.south)) * this.crowdRows);
    const column = Math.floor(((lon - view.west) / (view.east - view.west)) * this.crowdColumns);
    return row >= 0 && row < this.crowdRows && column >= 0 && column < this.crowdColumns ? row * this.crowdColumns + column : -1;
  }

  private addToCrowd(lat: number, lon: number, view: { south: number; west: number; north: number; east: number }): void {
    const square = this.squareOf(lat, lon, view);
    if (square >= 0) this.crowd[square] += 1;
  }

  /** Counts the particles in each square of the view. */
  private countCrowd(view: { south: number; west: number; north: number; east: number }, lonScale: number): void {
    const wide = Math.max(1e-9, (view.east - view.west) / lonScale);
    const high = Math.max(1e-9, view.north - view.south);
    const side = Math.sqrt((wide * high) / Math.max(1, this.count));
    this.crowdRows = Math.max(1, Math.round(high / side));
    this.crowdColumns = Math.max(1, Math.round(wide / side));
    const squares = this.crowdRows * this.crowdColumns;
    if (this.crowd.length !== squares) this.crowd = new Uint16Array(squares);
    else this.crowd.fill(0);
    for (let index = 0; index < this.count; index += 1) if (this.rasterOf[index] >= 0) this.addToCrowd(this.lat[index], this.lon[index], view);
  }

  /** Places particle `index` upstream of a random channel in view; false when no channel is. */
  private feed(index: number, rasters: readonly FlowRaster[], view: { south: number; west: number; north: number; east: number }): boolean {
    const inView = (jet: { lat: number; lon: number }) =>
      jet.lat >= view.south && jet.lat <= view.north && jet.lon >= view.west && jet.lon <= view.east;
    let total = 0;
    for (const raster of rasters) for (const jet of raster.jets) if (inView(jet)) total += jet.widthKm;
    if (!(total > 0)) return false;
    // A gap is picked by its width, whatever named it: a pinned channel gets no more than a gap of its size.
    let pick = this.random() * total;
    for (let at = 0; at < rasters.length; at += 1) {
      for (const jet of rasters[at].jets) {
        if (!inView(jet)) continue;
        pick -= jet.widthKm;
        if (pick > 0) continue;
        // In the upstream fan: within 60° either side of straight upstream, from the mouth's edge out to FEED_KM.
        const angle = Math.PI + (this.random() - 0.5) * ((2 * Math.PI) / 3);
        const distance = jet.widthKm / 2 + this.random() * FEED_KM;
        const along = distance * Math.cos(angle);
        const across = distance * Math.sin(angle);
        const kmLon = KM_PER_DEG_LON * Math.cos((jet.lat * Math.PI) / 180);
        const lat = jet.lat + (along * jet.north + across * jet.east) / KM_PER_DEG_LAT;
        const lon = jet.lon + (along * jet.east - across * jet.north) / kmLon;
        const cell = cellAt(rasters[at], lat, lon);
        if (cell < 0 || landAt(rasters[at], lat, lon)) return false;
        if (this.even && this.crowd[this.squareOf(lat, lon, view)] >= FEED_CROWD) return false;
        this.lat[index] = lat;
        this.lon[index] = lon;
        this.rasterOf[index] = at;
        this.pushTrail(index);
        if (this.even) this.addToCrowd(lat, lon, view);
        return true;
      }
    }
    return false;
  }

  /**
   * The raster a particle on raster `at` moves onto at a point, always onto open sea: from the open sea, an atoll's
   * raster; from an atoll's raster (leaving its edge), a neighbouring atoll's whose margin reaches there, else the open
   * sea's. -1 when there is none.
   */
  private handOff(rasters: readonly FlowRaster[], at: number, lat: number, lon: number): number {
    const fromRegional = rasters[at].regional === true;
    let sea = -1;
    for (let other = 0; other < rasters.length; other += 1) {
      if (other === at) continue;
      const regional = rasters[other].regional === true;
      if (regional && fromRegional) continue;
      const cell = cellAt(rasters[other], lat, lon);
      if (cell < 0 || rasters[other].kind[cell] !== KIND_SEA) continue;
      if (!regional) return other;
      sea = other;
    }
    return sea;
  }

  private pushTrail(index: number): void {
    const head = (this.head[index] + 1) % this.trail;
    this.head[index] = head;
    this.trailLat[index * this.trail + head] = this.lat[index];
    this.trailLon[index * this.trail + head] = this.lon[index];
    this.trailSpeed[index * this.trail + head] = this.water[index];
    if (this.filled[index] < this.trail) this.filled[index] += 1;
  }

  /** How visible particle `index` is now, 0 to 1: fading in after it appears and out before it goes. */
  opacity(index: number): number {
    const age = this.age[index];
    return Math.max(0, Math.min(1, age / FADE_IN_S, (this.life[index] - age) / FADE_OUT_S));
  }

  /** Which raster particle `index` is on (-1 none). For tests. */
  rasterOf_(index: number): number {
    return this.rasterOf[index];
  }

  /** Forgets every particle's raster, so each is placed again (after the rasters change). */
  reset(): void {
    this.rasterOf.fill(-1);
    this.filled.fill(0);
  }

  /** The rasters' new places in the list when it changes, `places[old]` (-1 gone): particles go on where they are. */
  rebase(places: readonly number[]): void {
    for (let index = 0; index < this.count; index += 1) {
      const at = this.rasterOf[index];
      if (at >= 0) this.rasterOf[index] = places[at] ?? -1;
    }
  }

  /** Lets about this share of the particles fade out now, to be placed again where water has come into view. */
  retire(share: number): void {
    for (let index = 0; index < this.count; index += 1) {
      if (this.random() < share) this.life[index] = Math.min(this.life[index], this.age[index] + FADE_OUT_S);
    }
  }

  /**
   * Moves every particle `seconds` on: `degPerKnotSecond` turns knots into degrees of latitude per second on screen
   * (the animation runs much faster than the water), longitude scaled for the latitude. `record` adds the new position
   * to the trail.
   */
  step(
    seconds: number,
    rasters: readonly FlowRaster[],
    view: { south: number; west: number; north: number; east: number },
    degPerKnotSecond: number,
    record: boolean,
  ): void {
    const lonScale = 1 / Math.cos((((view.south + view.north) / 2) * Math.PI) / 180);
    if (this.even) this.countCrowd(view, lonScale);
    this.clock += seconds;
    for (let index = 0; index < this.count; index += 1) {
      const at = this.rasterOf[index];
      this.age[index] += seconds;
      if (at < 0 || at >= rasters.length || this.age[index] > this.life[index]) {
        this.spawn(index, rasters, view);
        continue;
      }
      const raster = rasters[at];
      const lat = this.lat[index];
      const lon = this.lon[index];
      if (!velocityAt(raster, lat, lon, this.velocity)) {
        this.spawn(index, rasters, view);
        continue;
      }
      const speed = Math.hypot(this.velocity[0], this.velocity[1]);
      this.speed[index] = speed;
      // The point it was placed on gets its speed now that it is known.
      if (this.water[index] < 0) this.trailSpeed[index * this.trail + this.head[index]] = speed;
      this.water[index] = speed;
      // The slow lagoon still creeps visibly, the order is kept.
      const screen = screenFactor(speed);
      let ve = this.velocity[0] * screen;
      let vn = this.velocity[1] * screen;
      if (this.eddies) {
        eddyAt(lon / (lonScale * degPerKnotSecond), lat / degPerKnotSecond, this.clock, this.push);
        const strength = eddyStrength(speed);
        ve += this.push[0] * strength;
        vn += this.push[1] * strength;
      }
      const nextLat = lat + vn * degPerKnotSecond * seconds;
      const nextLon = lon + ve * degPerKnotSecond * lonScale * seconds;
      const from = cellAt(raster, lat, lon);
      const to = cellAt(raster, nextLat, nextLon);
      // Between rasters: from the open sea onto an atoll's raster where one covers the point, and off the edge of an
      // atoll's raster onto the open sea. Only onto water of the same kind it is on (sea), so no reef is crossed.
      // Into a neighbour's lagoon through its openings, where this raster has only that atoll's outline or still has sea:
      // onto the neighbour's raster. What this atoll has itself on the way stops it even so.
      const intoNeighbour = to >= 0 && raster.neighbour?.[to] === 1;
      const handed =
        raster.regional || to < 0
          ? this.handOff(rasters, at, nextLat, nextLon)
          : (intoNeighbour && !ownWallBetween(raster, from, to)) || (raster.kind[to] === KIND_SEA && !stopsBetween(raster, from, to))
            ? openLagoonOf(rasters, at, { lat, lon }, nextLat, nextLon)
            : -1;
      // An islet on the step stops it whichever raster marks it: the one handed to, or the one being left.
      const handedShore =
        handed >= 0 && (shoreBetween(rasters[handed], lat, lon, nextLat, nextLon) || shoreBetween(raster, lat, lon, nextLat, nextLon, intoNeighbour));
      if (handed >= 0 && !handedShore) {
        this.rasterOf[index] = handed;
        this.lat[index] = nextLat;
        this.lon[index] = nextLon;
        if (record) this.pushTrail(index);
        continue;
      }
      // An island, or the reef away from a channel's gate: the water cannot go on, so the particle stops and fades
      // out where it is rather than vanishing (the field turns along the reef, so few get here). Another atoll's raster
      // with no sea at the point (its reef, lagoon or land) stops it the same way, on the open sea or a neighbour's margin.
      const intoOther =
        (raster.regional && coveredByAtoll(rasters, nextLat, nextLon)) ||
        (!raster.regional && raster.kind[to] === KIND_SEA && otherAtollSaysNotSea(rasters, at, nextLat, nextLon));
      if (handedShore || stopsBetween(raster, from, to) || intoOther || shoreBetween(raster, lat, lon, nextLat, nextLon)) {
        this.life[index] = Math.min(this.life[index], this.age[index] + FADE_OUT_S);
        this.speed[index] = 0;
        if (this.even && record) this.pushTrail(index);
        continue;
      }
      if (nextLat < view.south || nextLat > view.north || nextLon < view.west || nextLon > view.east) {
        this.spawn(index, rasters, view);
        continue;
      }
      // Out on the sea between two atolls, past the middle: onto the nearer one's raster, which has its walls.
      if (!raster.regional && raster.kind[to] === KIND_SEA) {
        const nearer = nearerAtollSea(rasters, at, nextLat, nextLon, HAND_OVER_KM);
        if (nearer >= 0) this.rasterOf[index] = nearer;
      }
      this.lat[index] = nextLat;
      this.lon[index] = nextLon;
      if (record) this.pushTrail(index);
    }
  }
}
