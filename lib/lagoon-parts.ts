/**
 * A lagoon cut across its long way into parts, for lib/basin.ts: each part has a level of its own, and water passes
 * from one to the next through the lagoon's whole cross-section between them, held back by its own weight and the bed's
 * friction. Taken as one body of water, a 150 km lagoon lets the sea's level at one end push water straight out at the
 * other, however far that is.
 */
import { KM_PER_DEG_LAT, KM_PER_DEG_LON, rimAreaKm2, type RimRing } from "./rim";

/** How long a part is, about, km. Parts of 5 km give the same speeds to 1 % (Thiladhunmathi, 30 Dec 2026). */
export const PART_KM = 10;
/** Between the cross-sections measured, km. */
const SLICE_KM = 0.5;

/** The way from a part's middle to the next one's: its length, and its cross-section's width as one that is even all along would have to be. */
export type PartLink = {
  lengthM: number;
  /** The even width that takes as long to get moving: the harmonic mean. */
  widthM: number;
  /** How much more friction the narrow places cost than that even width would: 1 where it is even. */
  narrowing: number;
};
/** How much of a place's water goes to and comes from each part: the two whose middles it lies between. */
export type PartShare = readonly { part: number; share: number }[];

export type LagoonParts = {
  /** Square metres of lagoon that rise and fall with each part's level. */
  areasM2: readonly number[];
  /** `links[i]` joins part i and i + 1. */
  links: readonly PartLink[];
  shareAt(place: { lat: number; lon: number }): PartShare;
};

const ONLY: PartShare = [{ part: 0, share: 1 }];
/** A lagoon with one level throughout. */
export const onePart = (areaM2: number): LagoonParts => ({ areasM2: [areaM2], links: [], shareAt: () => ONLY });

const memo = new WeakMap<RimRing, LagoonParts>();

/** The lagoon inside an outline in parts of about PART_KM, or whole where it is no longer than one and a half. */
export function lagoonParts(rim: RimRing): LagoonParts {
  let parts = memo.get(rim);
  if (!parts) {
    parts = cut(rim);
    memo.set(rim, parts);
  }
  return parts;
}

function cut(rim: RimRing): LagoonParts {
  const areaM2 = rimAreaKm2(rim) * 1e6;
  const kmPerLon = KM_PER_DEG_LON * Math.cos((rim[0][0] * Math.PI) / 180);
  const toKm = (lat: number, lon: number): [number, number] => [(lon - rim[0][1]) * kmPerLon, (lat - rim[0][0]) * KM_PER_DEG_LAT];
  const points = rim.map(([lat, lon]) => toKm(lat, lon));
  const [east, north] = longWay(points).along;
  const along = ([x, y]: readonly [number, number]) => x * east + y * north;
  const across = ([x, y]: readonly [number, number]) => y * east - x * north;
  const turned = points.map((point) => [along(point), across(point)] as const);
  const start = Math.min(...turned.map(([s]) => s));
  const lengthKm = Math.max(...turned.map(([s]) => s)) - start;
  const count = Math.round(lengthKm / PART_KM);
  if (!(count > 1)) return onePart(areaM2);

  const slices = count * Math.max(1, Math.round(lengthKm / count / SLICE_KM / 2)) * 2;
  const stepKm = lengthKm / slices;
  const widths = Array.from({ length: slices }, (_, index) => chordKm(turned, start + (index + 0.5) * stepKm));
  const partKm = lengthKm / count;
  const shareAlong = (km: number): PartShare => {
    const at = Math.min(Math.max(km / partKm - 0.5, 0), count - 1);
    const part = Math.min(Math.floor(at), count - 2);
    return [{ part, share: part + 1 - at }, { part: part + 1, share: at - part }];
  };
  const areas = new Array<number>(count).fill(0);
  widths.forEach((width, index) => {
    for (const { part, share } of shareAlong((index + 0.5) * stepKm)) areas[part] += share * width;
  });
  // To the outline's own area, which the lagoon's rise is measured by.
  const scale = areaM2 / areas.reduce((sum, value) => sum + value, 0);
  const each = slices / count;
  const links = Array.from({ length: count - 1 }, (_, index): PartLink => {
    const between = widths.slice((index + 0.5) * each, (index + 1.5) * each).map((width) => Math.max(width, SLICE_KM) * 1000);
    const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    const widthM = 1 / mean(between.map((width) => 1 / width));
    return { lengthM: partKm * 1000, widthM, narrowing: widthM * widthM * mean(between.map((width) => 1 / (width * width))) };
  });
  return {
    areasM2: areas.map((area) => area * scale),
    links,
    shareAt: ({ lat, lon }) => shareAlong(along(toKm(lat, lon)) - start),
  };
}

/** The middle of the area inside an outline, the unit vector along which it is spread out the most, and its variance along that and across it. */
export function longWay(points: readonly (readonly [number, number])[]): { middle: [number, number]; along: [number, number]; spreads: [number, number] } {
  let area = 0;
  let [mx, my, xx, yy, xy] = [0, 0, 0, 0, 0];
  points.forEach(([x1, y1], index) => {
    const [x2, y2] = points[(index + 1) % points.length];
    const cross = x1 * y2 - x2 * y1;
    area += cross / 2;
    mx += ((x1 + x2) * cross) / 6;
    my += ((y1 + y2) * cross) / 6;
    xx += ((x1 * x1 + x1 * x2 + x2 * x2) * cross) / 12;
    yy += ((y1 * y1 + y1 * y2 + y2 * y2) * cross) / 12;
    xy += ((x1 * y2 + 2 * x1 * y1 + 2 * x2 * y2 + x2 * y1) * cross) / 24;
  });
  const [cx, cy] = [mx / area, my / area];
  const [east, north, both] = [xx / area - cx * cx, yy / area - cy * cy, xy / area - cx * cy];
  const turn = Math.atan2(2 * both, east - north) / 2;
  const apart = Math.hypot((east - north) / 2, both);
  return { middle: [cx, cy], along: [Math.cos(turn), Math.sin(turn)], spreads: [(east + north) / 2 + apart, (east + north) / 2 - apart] };
}

/** How much of the line across at `along` lies inside the outline, km. */
function chordKm(turned: readonly (readonly [number, number])[], along: number): number {
  const crossings: number[] = [];
  turned.forEach(([s1, t1], index) => {
    const [s2, t2] = turned[(index + 1) % turned.length];
    if (s1 > along !== s2 > along) crossings.push(t1 + ((along - s1) / (s2 - s1)) * (t2 - t1));
  });
  crossings.sort((a, b) => a - b);
  let inside = 0;
  for (let index = 0; index + 1 < crossings.length; index += 2) inside += crossings[index + 1] - crossings[index];
  return inside;
}
