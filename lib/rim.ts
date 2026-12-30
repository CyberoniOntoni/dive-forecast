import { footOnSegment, nearestOnPolyline } from "./geometry";
import type { Atoll, Site } from "./types";
import { readDataFileIfPresent } from "./data-files";

export type RimRing = readonly (readonly [number, number])[];

export const KM_PER_DEG_LAT = 110.57;
export const KM_PER_DEG_LON = 111.32;
/** Normals from rim segments this close to the pin are averaged. */
const SMOOTH_KM = 1.5;
/** A pin farther than this from the rim is not on the rim. Its rim normal says nothing about its channel. */
export const RIM_NEAR_KM = 0.8;
const PROBE_KM = 1;

/** A stored ring whose middle sits farther than this from its atoll's ocean point is not that atoll's (swapped axes). */
const RIM_ATOLL_MAX_KM = 150;

/** The parsed rim file. `present` is false only when data/rims.json does not exist. */
let loaded: { present: boolean; rims: Map<string, RimRing>; flowRims: Map<string, RimRing> } | null = null;

/**
 * OSM outline for an atoll, or null when none is stored. Keyed by the way id in rimSourceUrl. A flow-only atoll's
 * outline (data/rims.json `flowRims`) is found too.
 */
export function rimForAtoll(atoll: Atoll | undefined): RimRing | null {
  if (!atoll) return null;
  const wayId = rimWayId(atoll);
  const { rims, flowRims } = readRims();
  const ring = rims.get(wayId) ?? flowRims.get(wayId) ?? null;
  if (ring) {
    const [lat, lon] = ringMiddle(ring);
    const km = Math.hypot((lat - atoll.oceanLat) * KM_PER_DEG_LAT, (lon - atoll.oceanLon) * KM_PER_DEG_LON);
    if (km > RIM_ATOLL_MAX_KM) {
      throw new Error(`rims.json: way ${wayId} sits ${Math.round(km)} km from ${atoll.id}; are lat and lon swapped?`);
    }
  }
  return ring;
}

/** The OSM way id of the atoll's outline: the key of its ring in data/rims.json and of its mouths in data/openings.json. */
export function rimWayId(atoll: Atoll): string {
  return atoll.rimSourceUrl.split("/").pop() ?? "";
}

/**
 * Every stored outline the forecast, sea state and boat route use, keyed by OSM way id. Empty when data/rims.json is
 * absent. Flow-only outlines (`flowRims`) are not among them: their open coasts are no reef, which these read every
 * outline as away from a listed gap.
 */
export function allRims(): ReadonlyMap<string, RimRing> {
  return readRims().rims;
}

/** An outline by way id, flow-only ones included: the map's current-flow layer draws both. */
export function anyRim(wayId: string): RimRing | undefined {
  const { rims, flowRims } = readRims();
  return rims.get(wayId) ?? flowRims.get(wayId);
}

/** Every outline, flow-only ones included, keyed by way id: for building the flow layer's data (npm run rim-reefs). */
export function flowLayerRims(): ReadonlyMap<string, RimRing> {
  const { rims, flowRims } = readRims();
  // A forecast outline wins a shared way id, as in rimForAtoll and anyRim.
  return new Map([...flowRims, ...rims]);
}

/** True unless data/rims.json is absent. With no file every pin keeps the heuristic. */
export function rimFilePresent(): boolean {
  return readRims().present;
}

/**
 * A missing rim file is no rims: every pin keeps the heuristic. Any other read or parse error, or a ring of the
 * wrong shape, throws and is read again on the next call, so a corrupt file never passes for a missing one.
 */
function readRims(): { present: boolean; rims: Map<string, RimRing>; flowRims: Map<string, RimRing> } {
  if (loaded) return loaded;
  const text = readDataFileIfPresent("rims.json");
  if (text === null) {
    loaded = { present: false, rims: new Map(), flowRims: new Map() };
    return loaded;
  }
  loaded = { present: true, rims: parseRims(text), flowRims: parseRims(text, "flowRims") };
  return loaded;
}

/**
 * The rings in a rim file's text, keyed by OSM way id. Each must be a closed list of at least four finite
 * [lat, lon] pairs; anything else (GeoJSON nesting, objects, open rings, out-of-range numbers) throws.
 */
export function parseRims(text: string, key: "rims" | "flowRims" = "rims"): Map<string, RimRing> {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("rims.json: not an object");
  const body = parsed[key] ?? {};
  if (!isRecord(body)) throw new Error(`rims.json: ${key} is not an object`);
  const rims = new Map<string, RimRing>();
  for (const [wayId, ring] of Object.entries(body)) {
    const problem = ringProblem(ring);
    if (problem) throw new Error(`rims.json: way ${wayId} ${problem}`);
    rims.set(wayId, ring as RimRing);
  }
  return rims;
}

/** What is wrong with a closed ring of [lat, lon] pairs read from a data file, or null when nothing is. */
export function ringProblem(ring: unknown): string | null {
  if (!Array.isArray(ring)) return "is not a list of points";
  if (ring.length < 4) return "has fewer than four points";
  for (const [index, point] of ring.entries()) {
    if (!isLatLon(point)) return `point ${index} is not a finite [lat, lon] pair`;
  }
  const [firstLat, firstLon] = ring[0] as [number, number];
  const [lastLat, lastLon] = ring[ring.length - 1] as [number, number];
  if (firstLat !== lastLat || firstLon !== lastLon) return "is not closed";
  return null;
}

function isLatLon(point: unknown): boolean {
  if (!Array.isArray(point) || point.length !== 2) return false;
  const [lat, lon] = point;
  if (typeof lat !== "number" || typeof lon !== "number") return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}


/** Mean of the ring's points, closing point left out. */
function ringMiddle(ring: RimRing): [number, number] {
  const open = ring.slice(0, -1);
  let lat = 0;
  let lon = 0;
  for (const point of open) {
    lat += point[0];
    lon += point[1];
  }
  return [lat / open.length, lon / open.length];
}

/** How far a site set by hand as a channel (pass, channel thila, corner) may sit from the outline and still take its normal. */
export const CHANNEL_RIM_REACH_KM = 3;

/**
 * Bearing of the rim's inward normal at the pin, degrees clockwise from north.
 * Null when the pin is not within `reachKm` of the rim (RIM_NEAR_KM by default). Past RIM_NEAR_KM, the normals are
 * averaged over the stretch of outline nearest the pin rather than within 1.5 km of it, so a channel pin the coarse
 * outline puts inside the lagoon still takes the shape of its stretch of rim.
 */
export function rimInwardBearing(
  site: Pick<Site, "lat" | "lon">,
  ring: RimRing,
  reachKm: number = RIM_NEAR_KM,
): number | null {
  const closest = rimEdgeKm(site, ring);
  if (closest > reachKm) return null;
  // The smoothing window is measured from the pin on the rim, as it always was; past RIM_NEAR_KM, from the nearest
  // stretch of outline, so a far pin still averages a 1.5 km stretch rather than nothing.
  const anchorKm = closest > RIM_NEAR_KM ? closest : 0;
  const points = ring.map(([lat, lon]) => toKm(lat, lon, site.lat));
  const pin = toKm(site.lat, site.lon, site.lat);
  let sumX = 0;
  let sumY = 0;
  for (let index = 0; index + 1 < points.length; index += 1) {
    const from = points[index];
    const to = points[index + 1];
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    const foot = footOnSegment(pin, from, to);
    const fromWindow = Math.hypot(pin[0] - foot[0], pin[1] - foot[1]) - anchorKm;
    if (fromWindow >= SMOOTH_KM) continue;
    let normal: [number, number] = [-dy / length, dx / length];
    if (!insideKm([foot[0] + normal[0] * PROBE_KM, foot[1] + normal[1] * PROBE_KM], points)) {
      normal = [-normal[0], -normal[1]];
    }
    const weight = length * (1 - fromWindow / SMOOTH_KM);
    sumX += weight * normal[0];
    sumY += weight * normal[1];
  }
  if (sumX === 0 && sumY === 0) return null;
  return (((Math.atan2(sumX, sumY) * 180) / Math.PI) % 360 + 360) % 360;
}

/** How far along the outline the way a side of the atoll faces is averaged (Gaussian sigma), km: as a channel's drift is. */
export const PUSH_SIDE_SIGMA_KM = 3;
/** The outline is stepped this finely, km, when its normal is averaged along it (rimSideBearing). */
const SIDE_STEP_KM = 0.25;

/**
 * Bearing of the inward normal of the side of the atoll a point is on, degrees: the outline's normals averaged along
 * it, weighted by a Gaussian of the distance walked from the outline's nearest point (sigma
 * PUSH_SIDE_SIGMA_KM). The bearing the ocean current pushes water across the rim on there.
 */
export function rimSideBearing(site: Pick<Site, "lat" | "lon">, ring: RimRing): number | null {
  const points = ring.map(([lat, lon]) => toKm(lat, lon, site.lat));
  const pin = toKm(site.lat, site.lon, site.lat);
  const steps: { x: number; y: number; at: number; km: number }[] = [];
  let total = 0;
  let area = 0;
  let nearest = { at: 0, km: Infinity };
  for (let index = 0; index + 1 < points.length; index += 1) {
    const [x1, y1] = points[index];
    const [x2, y2] = points[index + 1];
    area += (x1 - points[0][0]) * (y2 - points[0][1]) - (x2 - points[0][0]) * (y1 - points[0][1]);
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (length === 0) continue;
    const foot = footOnSegment(pin, [x1, y1], [x2, y2]);
    const km = Math.hypot(pin[0] - foot[0], pin[1] - foot[1]);
    if (km < nearest.km) nearest = { at: total + Math.hypot(foot[0] - x1, foot[1] - y1), km };
    const count = Math.ceil(length / SIDE_STEP_KM);
    for (let step = 0; step < count; step += 1) {
      steps.push({ x: -(y2 - y1) / length, y: (x2 - x1) / length, at: total + ((step + 0.5) / count) * length, km: length / count });
    }
    total += length;
  }
  if (area === 0) return null;
  let sumX = 0;
  let sumY = 0;
  for (const step of steps) {
    const apart = Math.abs(step.at - nearest.at);
    const along = Math.min(apart, total - apart);
    const weight = step.km * Math.exp(-(along * along) / (2 * PUSH_SIDE_SIGMA_KM * PUSH_SIDE_SIGMA_KM));
    sumX += weight * step.x;
    sumY += weight * step.y;
  }
  // The left of a ring walked counter-clockwise is its inside.
  if (area < 0) [sumX, sumY] = [-sumX, -sumY];
  if (Math.hypot(sumX, sumY) < 1e-9) return null;
  return ((Math.atan2(sumX, sumY) * 180) / Math.PI + 360) % 360;
}

const areaMemo = new WeakMap<RimRing, number>();

/** The area inside an outline, km². */
export function rimAreaKm2(ring: RimRing): number {
  let area = areaMemo.get(ring);
  if (area == null) {
    const points = ring.map(([lat, lon]) => toKm(lat, lon, ring[0][0]));
    area = Math.abs(points.reduce((sum, [x, y], index) => {
      const [nextX, nextY] = points[(index + 1) % points.length];
      return sum + x * nextY - nextX * y;
    }, 0)) / 2;
    areaMemo.set(ring, area);
  }
  return area;
}

/** Km from the pin to the outline, 0 when the pin is inside it. */
export function rimDistanceKm(site: Pick<Site, "lat" | "lon">, ring: RimRing): number {
  if (pointInRing(site.lat, site.lon, ring)) return 0;
  return rimEdgeKm(site, ring);
}

/** Km from the pin to the nearest point of the outline, from inside or outside, at the pin's latitude. */
export function rimEdgeKm(pin: Pick<Site, "lat" | "lon">, ring: RimRing): number {
  return nearestRimPoint(pin, ring).km;
}

/** The point of the outline nearest the pin, and its distance in km, measured flat at the pin's latitude. */
export function nearestRimPoint({ lat, lon }: Pick<Site, "lat" | "lon">, ring: RimRing): { lat: number; lon: number; km: number } {
  const kmPerDegLon = KM_PER_DEG_LON * Math.cos((lat * Math.PI) / 180);
  // Not toKm: that scales then subtracts, this subtracts then scales, and the last bits of rimEdgeKm (and so of every
  // rim bearing) must stay as they were, or the forecast changes without a version bump.
  const toPinKm = ([pointLat, pointLon]: readonly [number, number]): [number, number] => [
    (pointLon - lon) * kmPerDegLon,
    (pointLat - lat) * KM_PER_DEG_LAT,
  ];
  const { foot, distanceSq } = nearestOnPolyline([0, 0], ring.map(toPinKm));
  return { lat: lat + foot[1] / KM_PER_DEG_LAT, lon: lon + foot[0] / kmPerDegLon, km: Math.sqrt(distanceSq) };
}

/**
 * The nearest point, within `reachKm`, on any of the outlines, or null when none comes that close. Outlines whose box
 * lies farther than the reach are skipped unmeasured.
 */
export function nearestRimWithin(
  pin: Pick<Site, "lat" | "lon">,
  rims: Iterable<RimRing>,
  reachKm: number,
): { lat: number; lon: number; km: number } | null {
  // A degree of longitude is the shorter, so its reach covers both axes.
  const reachDeg = reachKm / (KM_PER_DEG_LON * Math.cos((pin.lat * Math.PI) / 180));
  const near = padBox({ south: pin.lat, north: pin.lat, west: pin.lon, east: pin.lon }, reachDeg);
  let best: { lat: number; lon: number; km: number } | null = null;
  for (const ring of rims) {
    if (!boxesOverlap(ringBox(ring), near)) continue;
    const foot = nearestRimPoint(pin, ring);
    if (foot.km <= reachKm && (!best || foot.km < best.km)) best = foot;
  }
  return best;
}

/** True when the point is inside the ring (ray casting on lat/lon). */
export function pointInRing(lat: number, lon: number, ring: RimRing): boolean {
  let inside = false;
  for (let index = 0; index + 1 < ring.length; index += 1) {
    const [lat1, lon1] = ring[index];
    const [lat2, lon2] = ring[index + 1];
    if (lat1 > lat !== lat2 > lat && lon < ((lon2 - lon1) * (lat - lat1)) / (lat2 - lat1) + lon1) {
      inside = !inside;
    }
  }
  return inside;
}

function toKm(lat: number, lon: number, refLat: number): [number, number] {
  return [lon * KM_PER_DEG_LON * Math.cos((refLat * Math.PI) / 180), lat * KM_PER_DEG_LAT];
}

function insideKm(point: [number, number], ring: readonly [number, number][]): boolean {
  let inside = false;
  for (let index = 0; index + 1 < ring.length; index += 1) {
    const [x1, y1] = ring[index];
    const [x2, y2] = ring[index + 1];
    if (y1 > point[1] !== y2 > point[1] && point[0] < ((x2 - x1) * (point[1] - y1)) / (y2 - y1) + x1) {
      inside = !inside;
    }
  }
  return inside;
}

/** The lat/lon box round a ring. */
export type RingBox = { south: number; north: number; west: number; east: number };

export function ringBox(ring: readonly (readonly [number, number])[]): RingBox {
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (const [lat, lon] of ring) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  return { south, north, west, east };
}

/** The box grown by `by` degrees on every side. */
export function padBox(box: RingBox, by: number): RingBox {
  return { south: box.south - by, north: box.north + by, west: box.west - by, east: box.east + by };
}

export function boxesOverlap(a: RingBox, b: RingBox): boolean {
  return a.north >= b.south && a.south <= b.north && a.east >= b.west && a.west <= b.east;
}
