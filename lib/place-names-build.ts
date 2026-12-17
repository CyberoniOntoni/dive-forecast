import { KM_PER_DEG_LAT, KM_PER_DEG_LON, pointInRing, ringBox, type RimRing, type RingBox } from "./rim";
import { drawableName, islandMinZoom, type AtollName, type IslandName } from "./place-names";
import type { Atoll } from "./types";

/**
 * Building public/overlays/place-names.json (npm run place-names): where each atoll's name goes, and the island names
 * from OpenStreetMap. Pure functions, so the script only reads and writes files.
 */

type Ring = readonly (readonly [number, number])[];

/** "Gaafu Alif (North Huvadhoo)" → "Gaafu Alif": the catalog's names, shortened to what fits on the map. */
export function mapAtollName(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
}

/** The area-weighted middle of a closed ring, or null for a ring with no area. */
export function ringCentroid(ring: Ring): [number, number] | null {
  let twice = 0;
  let lat = 0;
  let lon = 0;
  for (let index = 0; index + 1 < ring.length; index += 1) {
    const [lat0, lon0] = ring[index];
    const [lat1, lon1] = ring[index + 1];
    const cross = lon0 * lat1 - lon1 * lat0;
    twice += cross;
    lon += (lon0 + lon1) * cross;
    lat += (lat0 + lat1) * cross;
  }
  if (Math.abs(twice) < 1e-12) return null;
  return [lat / (3 * twice), lon / (3 * twice)];
}

/** Area of a closed ring in hectares. */
export function ringAreaHa(ring: Ring): number {
  if (ring.length < 4) return 0;
  // Scaled at the ring's mean latitude (its corners, not the closing repeat), so where the ring starts changes nothing.
  const corners = ring.slice(0, -1);
  const midLat = corners.reduce((sum, [lat]) => sum + lat, 0) / corners.length;
  const kmPerLon = KM_PER_DEG_LON * Math.cos((midLat * Math.PI) / 180);
  let twice = 0;
  for (let index = 0; index + 1 < ring.length; index += 1) {
    const [lat0, lon0] = ring[index];
    const [lat1, lon1] = ring[index + 1];
    twice += lon0 * kmPerLon * lat1 * KM_PER_DEG_LAT - lon1 * kmPerLon * lat0 * KM_PER_DEG_LAT;
  }
  return (Math.abs(twice) / 2) * 100;
}

/**
 * A point inside the ring (and outside its holes: a lake, a lagoon mapped as one) to hang its name on: its middle when
 * that is inside, else (a crescent, a bent island) the inside point of a 40 by 40 grid farthest from any edge, or of a
 * 200 by 200 grid for a shape too thin for the first (a long sandbar running across its box). Failing both, a point on
 * the ring's own edge, never the water beside it.
 */
export function labelPoint(ring: Ring, holes: readonly Ring[] = []): [number, number] | null {
  const inside = (lat: number, lon: number) =>
    pointInRing(lat, lon, ring as RimRing) && !holes.some((hole) => pointInRing(lat, lon, hole as RimRing));
  const middle = ringCentroid(ring);
  if (middle && inside(middle[0], middle[1])) return middle;
  const best = farthestInside(ring, [ring, ...holes], inside, 40) ?? farthestInside(ring, [ring, ...holes], inside, 200);
  if (best) return best;
  if (ring.length < 2) return middle;
  return [(ring[0][0] + ring[1][0]) / 2, (ring[0][1] + ring[1][1]) / 2];
}

function farthestInside(
  ring: Ring,
  edges: readonly Ring[],
  inside: (lat: number, lon: number) => boolean,
  steps: number,
): [number, number] | null {
  const box = ringBox(ring);
  let best: [number, number] | null = null;
  let bestKm = -1;
  for (let i = 1; i < steps; i += 1) {
    for (let j = 1; j < steps; j += 1) {
      const lat = box.south + ((box.north - box.south) * i) / steps;
      const lon = box.west + ((box.east - box.west) * j) / steps;
      if (!inside(lat, lon)) continue;
      const km = Math.min(...edges.map((edge) => edgeKm(lat, lon, edge)));
      if (km > bestKm) {
        bestKm = km;
        best = [lat, lon];
      }
    }
  }
  return best;
}

function edgeKm(lat: number, lon: number, ring: Ring): number {
  const kx = KM_PER_DEG_LON * Math.cos((lat * Math.PI) / 180);
  const ky = KM_PER_DEG_LAT;
  let best = Infinity;
  for (let index = 0; index + 1 < ring.length; index += 1) {
    const ax = (ring[index][1] - lon) * kx;
    const ay = (ring[index][0] - lat) * ky;
    const bx = (ring[index + 1][1] - lon) * kx;
    const by = (ring[index + 1][0] - lat) * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const length = dx * dx + dy * dy;
    const t = length > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/** The part of a closed ring between two latitudes (Sutherland–Hodgman against each line), closed again. */
export function clipRingToBand(ring: Ring, south: number, north: number): [number, number][] {
  const clip = (points: [number, number][], keep: (lat: number) => boolean, edge: number): [number, number][] => {
    const out: [number, number][] = [];
    for (let index = 0; index < points.length; index += 1) {
      const current = points[index];
      const previous = points[(index + points.length - 1) % points.length];
      const crossing = (): [number, number] => {
        const t = (edge - previous[0]) / (current[0] - previous[0]);
        return [edge, previous[1] + t * (current[1] - previous[1])];
      };
      if (keep(current[0])) {
        if (!keep(previous[0])) out.push(crossing());
        out.push(current);
      } else if (keep(previous[0])) {
        out.push(crossing());
      }
    }
    return out;
  };
  // Open the ring (drop the repeated first point), clip, and close it again.
  let points: [number, number][] = ring.slice(0, -1).map(([lat, lon]) => [lat, lon]);
  if (Number.isFinite(south)) points = clip(points, (lat) => lat >= south, south);
  if (Number.isFinite(north)) points = clip(points, (lat) => lat <= north, north);
  return points.length >= 3 ? [...points, points[0]] : [];
}

type SitePoint = { atollId: string; lat: number; lon: number };

/**
 * One name per catalog atoll, in its lagoon, with the size of its outline (the bigger name wins where two collide).
 * Atolls that share one outline (North and South Ari, the two halves of Huvadhoo) split it at the latitude between
 * their sites, and each name goes in its own part, sized by that part. An atoll with no outline gets the middle of its
 * sites and no size; one with neither is left out, and so is one with no sites on a shared outline (it gets no part).
 */
export function atollNames(
  atolls: readonly Pick<Atoll, "id" | "name" | "rimSourceUrl">[],
  outlines: ReadonlyMap<string, Ring>,
  sites: readonly SitePoint[],
): AtollName[] {
  const byWay = new Map<string, Pick<Atoll, "id" | "name" | "rimSourceUrl">[]>();
  for (const atoll of atolls) {
    const way = atoll.rimSourceUrl.split("/").pop() ?? "";
    byWay.set(way, [...(byWay.get(way) ?? []), atoll]);
  }
  const sitesOf = (id: string) => sites.filter((site) => site.atollId === id);
  const names: AtollName[] = [];
  for (const [way, group] of byWay) {
    const outline = outlines.get(way);
    const bands = outline && group.length > 1 ? latitudeBands(group.map((atoll) => sitesOf(atoll.id).map((site) => site.lat))) : null;
    group.forEach((atoll, index) => {
      let point: [number, number] | null = null;
      let areaHa = 0;
      if (outline) {
        const band = bands ? bands[index] : { south: -Infinity, north: Infinity };
        const part = band ? clipRingToBand(outline, band.south, band.north) : [];
        point = part.length >= 4 ? labelPoint(part) : null;
        if (point) areaHa = ringAreaHa(part);
      }
      if (!point) {
        const own = sitesOf(atoll.id);
        if (own.length === 0) return;
        point = [mean(own.map((site) => site.lat)), mean(own.map((site) => site.lon))];
      }
      names.push({ name: mapAtollName(atoll.name), lat: round(point[0], 4), lon: round(point[1], 4), areaHa: Math.round(areaHa) });
    });
  }
  return names.sort((a, b) => b.lat - a.lat);
}

/**
 * Latitude bands for atolls sharing an outline, from each one's site latitudes (in the group's order): sorted north to
 * south, each boundary halfway between the neighbours' nearest sites (or their means where they overlap). An atoll
 * with no sites gets no band (null), so it has no part of the outline and no point.
 */
function latitudeBands(siteLats: readonly number[][]): ({ south: number; north: number } | null)[] {
  const order = siteLats
    .map((lats, index) => ({ index, lats }))
    .filter(({ lats }) => lats.length > 0)
    .sort((a, b) => mean(b.lats) - mean(a.lats));
  const bands: ({ south: number; north: number } | null)[] = siteLats.map(() => null);
  order.forEach(({ index }, rank) => {
    bands[index] = {
      north: rank > 0 ? boundary(order[rank - 1].lats, order[rank].lats) : Infinity,
      south: rank + 1 < order.length ? boundary(order[rank].lats, order[rank + 1].lats) : -Infinity,
    };
  });
  return bands;
}

function boundary(northLats: readonly number[], southLats: readonly number[]): number {
  const low = Math.min(...northLats);
  const high = Math.max(...southLats);
  return low > high ? (low + high) / 2 : (mean(northLats) + mean(southLats)) / 2;
}

/** The part of an Overpass JSON answer the island names need. */
export type OverpassElement = {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number };
  geometry?: { lat: number; lon: number }[];
  /** A relation's members, with their own geometry (`out geom`). */
  members?: { type: string; role: string; geometry?: { lat: number; lon: number }[] }[];
  tags?: Record<string, string>;
};

/**
 * Hand fixes to OpenStreetMap's names (data/sources/island-names.json), by element ("way/19882193"): the island's own
 * name for one OSM names by a resort's brand, and names to leave out.
 */
export type IslandNameFixes = { rename: Readonly<Record<string, string>>; drop: readonly string[] };

/** Land polygons (data/islands.json) with their boxes, to size a name given only as a point. */
export type Land = { areaHa: number; ring: Ring; box: RingBox };

/**
 * Island names from OpenStreetMap (place=island or islet, with a name), each at a point on the island with its area.
 * The island's own name is used, never a resort's brand ([islandName]), and only when the map's font can draw it. An outline (a
 * closed way, or a multipolygon's outer rings joined up, less the inner rings inside them) gives both; a name given as
 * a point, or on an outline that does not close, takes its area from the land polygon round it (none: 0 ha, so it shows
 * only zoomed in; the land data marks no lagoons, so a ring island named only by a point counts its lagoon in). Where
 * one island is named twice (a point and an outline, or a way and a multipolygon), an outline is kept over a point and
 * the bigger outline over a smaller one, unless another tracing of the biggest outline's shore (within 0.5%) knows its
 * lagoon: then that one. One island mapped twice under two names (each name's point on the other's shape: "Maafushi"
 * and "Maafushi Island", "Vagaru" and "Van'gaaru") keeps the shorter name.
 */
export function islandNames(
  elements: readonly OverpassElement[],
  land: readonly Land[],
  fixes: IslandNameFixes = { rename: {}, drop: [] },
): IslandName[] {
  const dropped = new Set(fixes.drop);
  // Each name with the shape it was measured on (its outline, else the land polygon round its point), to tell one island
  // named twice from two islands of one name.
  // outerHa ranks one island named twice: a multipolygon less its lagoon against a plain way round the same shore.
  const found: { island: IslandName; rings: Ring[]; land: Land | null; outerHa: number; holes: number }[] = [];
  for (const element of elements) {
    const key = `${element.type}/${element.id}`;
    if (dropped.has(key)) continue;
    const name = fixes.rename[key] ?? islandName(element.tags);
    if (!name) continue;
    let point: [number, number] | null = null;
    let areaHa = 0;
    let outerHa = 0;
    let holeCount = 0;
    const rings = element.members ? outerRings(element.members) : [closedRing(element.geometry)].filter((ring): ring is [number, number][] => ring !== null);
    if (rings.length > 0) {
      const holes = element.members ? innerRings(element.members) : [];
      const sized = rings.map((ring) => ({ ring, areaHa: ringAreaHa(ring) })).sort((a, b) => b.areaHa - a.areaHa);
      const biggest = sized[0].ring;
      point = labelPoint(biggest, holes.filter((hole) => hole.some(([lat, lon]) => pointInRing(lat, lon, biggest as RimRing))));
      outerHa = sized.reduce((sum, { areaHa }) => sum + areaHa, 0);
      // Only holes inside an outer ring: a stray inner member (bad data) takes nothing off.
      const lagoons = holes.filter((hole) => rings.some((ring) => hole.some(([lat, lon]) => pointInRing(lat, lon, ring as RimRing))));
      holeCount = lagoons.length;
      areaHa = Math.max(0, outerHa - lagoons.reduce((sum, hole) => sum + ringAreaHa(hole), 0));
    } else if (element.geometry && element.geometry.length > 0) {
      point = [mean(element.geometry.map((p) => p.lat)), mean(element.geometry.map((p) => p.lon))];
    } else if (element.lat != null && element.lon != null) {
      point = [element.lat, element.lon];
    } else if (element.center) {
      point = [element.center.lat, element.center.lon];
    } else if (element.bounds) {
      point = [(element.bounds.minlat + element.bounds.maxlat) / 2, (element.bounds.minlon + element.bounds.maxlon) / 2];
    }
    if (!point) continue;
    const around = rings.length === 0 ? landAround(point, land) : null;
    if (rings.length === 0) areaHa = outerHa = around?.areaHa ?? 0;
    // The zoom from the area as written, so the two never disagree in the file.
    const writtenHa = round(areaHa, 2);
    found.push({
      island: { name, lat: round(point[0], 5), lon: round(point[1], 5), areaHa: writtenHa, minZoom: islandMinZoom(writtenHa) },
      rings,
      land: around,
      outerHa,
      holes: holeCount,
    });
  }
  // Biggest shore first, so each island's group of entries starts with its biggest; its later twins join that group.
  found.sort((a, b) => b.outerHa - a.outerHa || b.island.areaHa - a.island.areaHa || a.island.name.localeCompare(b.island.name));
  const groups: (typeof found)[] = [];
  for (const entry of found) {
    const key = entry.island.name.toLowerCase();
    const group = groups.find(([first]) => first.island.name.toLowerCase() === key && sameIsland(first, entry));
    if (group) group.push(entry);
    else groups.push([entry]);
  }
  // Of each group an outline wins over a point (a point's land, from other data, may be traced bigger and knows no
  // lagoon). Of the outlines the biggest is kept, unless another tracing of its shore (two tracings differ a little)
  // knows lagoons it leaves out: then the one that knows most.
  const sameShore = (a: number, b: number) => Math.abs(a - b) <= 0.005 * Math.max(a, b);
  const kept = groups.map((group) => {
    const outlines = group.filter((entry) => entry.rings.length > 0);
    if (outlines.length === 0) return group[0];
    let best = outlines[0];
    // Only a tracing of the biggest outline's own shore can take its place: a smaller island inside it never does.
    for (const entry of outlines) if (entry.holes > best.holes && sameShore(entry.outerHa, outlines[0].outerHa)) best = entry;
    return best;
  });
  // One island under two names: the shorter name stays; on a tie the first, the bigger shore (entries go biggest first).
  const merged: Entry[] = [];
  for (const entry of kept) {
    const twin = merged.findIndex((other) => namedTwice(other, entry));
    if (twin < 0) merged.push(entry);
    else if (entry.island.name.length < merged[twin].island.name.length) merged[twin] = entry;
  }
  return merged.map((entry) => entry.island);
}

/** A name with no shape this close to another of its name is the same island (a point put on the beach). */
const SAME_ISLAND_KM = 0.3;

type Entry = { island: IslandName; rings: Ring[]; land: Land | null };

/**
 * Whether two entries of one name are the same island mapped twice (a point and an outline, or a way and a
 * multipolygon). Each entry's shape is its outline, else the land polygon round its point. One's point inside the
 * other's shape is one island; two shapes are otherwise two islands however close (islets across a channel). Only a
 * point with no shape at all (in the water, or off the land data) is matched by nearness: within 300 m of the other's
 * shape or point (a name put on the beach just off the outline).
 */
function sameIsland(a: Entry, b: Entry): boolean {
  const [shapeA, shapeB] = [shapeOf(a), shapeOf(b)];
  if (inside(a.island, shapeB) || inside(b.island, shapeA)) return true;
  if (shapeA.length > 0 && shapeB.length > 0) return false;
  const near = (point: IslandName, rings: readonly Ring[]) => rings.some((ring) => edgeKm(point.lat, point.lon, ring) < SAME_ISLAND_KM);
  if (near(a.island, shapeB) || near(b.island, shapeA)) return true;
  return distanceKm(a.island, b.island) < SAME_ISLAND_KM;
}

/**
 * Two entries of different names for one island: each one's point on the other's shape, and at least one of them with
 * an outline of its own. Only one way round would be an islet on a bigger reef's outline (a "falhu" mapped as an island
 * round its islets), which keeps both.
 */
function namedTwice(a: Entry, b: Entry): boolean {
  // Two points on one land polygon prove nothing: islands joined by reclaimed land or a causeway share one.
  if (a.rings.length === 0 && b.rings.length === 0) return false;
  return inside(a.island, shapeOf(b)) && inside(b.island, shapeOf(a));
}

/** An entry's shape: its outline, else the land polygon round its point, else none. */
function shapeOf(entry: Entry): readonly Ring[] {
  return entry.rings.length > 0 ? entry.rings : entry.land ? [entry.land.ring] : [];
}

function inside(point: { lat: number; lon: number }, rings: readonly Ring[]): boolean {
  return rings.some((ring) => pointInRing(point.lat, point.lon, ring as RimRing));
}

/**
 * The name tags an island's name is read from, in order: the name (where the map's font draws it, it is the spelling
 * mappers on the islands chose; "Nalaguraidhoo", not the resort's "Sun Island"), the English name (for a name in Thaana),
 * then the other names it is known by.
 */
const NAME_KEYS = ["name", "name:en", "alt_name:en", "alt_name", "official_name", "loc_name", "old_name"] as const;

/**
 * The words of a resort's or hotel's brand, not an island's own name: "Holiday Inn Resort Kandooma Maldives", "Cheval
 * Blanc Spa", "Velaa Private Island", "SAii Lagoon Maldives, Curio Collection by Hilton". A plain English island name
 * ("Bird Island", "Dream Island") is not one.
 */
const BRAND = /\b(resorts?|hotels?|spa|maldives|private island|villas?|collection|marina|hilton)\b|&|\bby\s/i;

/** Whether a name is a resort's brand rather than the island's own name. */
export function brandName(name: string): boolean {
  return BRAND.test(name);
}

/**
 * The island's own name: the first of its name tags that is not a resort's brand and that the map's font can draw, with
 * a backtick typed for an apostrophe ("Eh`mafushi") put right and a stray one at either end ("Vilimale'") left off. The
 * apostrophes inside a name ("Maamin'gili") are the official Latin spelling's and stay. A resort island known only by
 * its brand gets none.
 */
export function islandName(tags: Record<string, string> | undefined): string | null {
  if (!tags) return null;
  for (const key of NAME_KEYS) {
    const value = tags[key]
      ?.replace(/`/g, "'")
      .replace(/\s+/g, " ")
      .replace(/^[\s'’]+|[\s'’]+$/g, "");
    if (value && !brandName(value) && drawableName(value)) return value;
  }
  return null;
}

function closedRing(geometry: OverpassElement["geometry"]): [number, number][] | null {
  if (!geometry || geometry.length < 4) return null;
  const first = geometry[0];
  const last = geometry[geometry.length - 1];
  if (first.lat !== last.lat || first.lon !== last.lon) return null;
  return geometry.map((p) => [p.lat, p.lon]);
}

type Members = NonNullable<OverpassElement["members"]>;

/**
 * A multipolygon's outer rings: the outer ways joined end to end where they meet (OSM splits long coastlines into
 * several ways), keeping each piece that closes.
 */
export function outerRings(members: Members): [number, number][][] {
  return joinRings(members.filter((member) => member.role !== "inner"));
}

/** A multipolygon's holes (a lake, a lagoon mapped as one), joined up as [outerRings] does. */
export function innerRings(members: Members): [number, number][][] {
  return joinRings(members.filter((member) => member.role === "inner"));
}

function joinRings(members: Members): [number, number][][] {
  const open = members
    .filter((member) => member.type === "way" && (member.geometry?.length ?? 0) >= 2)
    .map((member) => member.geometry!.map((p): [number, number] => [p.lat, p.lon]));
  const same = (a: [number, number], b: [number, number]) => a[0] === b[0] && a[1] === b[1];
  const rings: [number, number][][] = [];
  while (open.length > 0) {
    let line = open.shift()!;
    for (;;) {
      if (line.length >= 4 && same(line[0], line[line.length - 1])) {
        rings.push(line);
        break;
      }
      const end = line[line.length - 1];
      const next = open.findIndex((other) => same(other[0], end) || same(other[other.length - 1], end));
      if (next < 0) break; // never closes: left out
      const [other] = open.splice(next, 1);
      line = [...line, ...(same(other[0], end) ? other : [...other].reverse()).slice(1)];
    }
  }
  return rings;
}

function landAround([lat, lon]: [number, number], land: readonly Land[]): Land | null {
  for (const piece of land) {
    const { box } = piece;
    if (lat < box.south || lat > box.north || lon < box.west || lon > box.east) continue;
    if (pointInRing(lat, lon, piece.ring as RimRing)) return piece;
  }
  return null;
}

function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const kx = KM_PER_DEG_LON * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot((a.lat - b.lat) * KM_PER_DEG_LAT, (a.lon - b.lon) * kx);
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function round(value: number, places: number): number {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
}
