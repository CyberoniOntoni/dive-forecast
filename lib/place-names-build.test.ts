import { describe, expect, it } from "vitest";
import { ringBox } from "./rim";
import {
  atollNames,
  clipRingToBand,
  islandNames,
  labelPoint,
  mapAtollName,
  ringAreaHa,
  type Land,
  type OverpassElement,
} from "./place-names-build";

/** A closed square ring, [lat, lon] corners. */
function square(south: number, west: number, size: number): [number, number][] {
  return [
    [south, west],
    [south, west + size],
    [south + size, west + size],
    [south + size, west],
    [south, west],
  ];
}

describe("atoll names", () => {
  it("drops the catalog's bracketed second names", () => {
    expect(mapAtollName("Gaafu Alif (North Huvadhoo)")).toBe("Gaafu Alif");
    expect(mapAtollName("Baa Atoll")).toBe("Baa Atoll");
  });

  it("puts a crescent's name inside it", () => {
    const crescent: [number, number][] = [
      [0, 0],
      [0, 3],
      [3, 3],
      [3, 2],
      [1, 2],
      [1, 0],
      [0, 0],
    ];
    const [lat, lon] = labelPoint(crescent) ?? [NaN, NaN];
    const inside = (lat > 0 && lat < 1 && lon > 0 && lon < 3) || (lat >= 1 && lat < 3 && lon > 2 && lon < 3);
    expect(inside).toBe(true);
  });

  it("clips a ring to a band of latitude", () => {
    const part = clipRingToBand(square(0, 0, 2), 0.5, 1.5);
    const lats = part.map(([lat]) => lat);
    expect(Math.min(...lats)).toBeCloseTo(0.5);
    expect(Math.max(...lats)).toBeCloseTo(1.5);
    expect(part[0]).toEqual(part[part.length - 1]);
  });

  it("measures area in hectares", () => {
    expect(ringAreaHa(square(4, 73, 0.01))).toBeGreaterThan(115);
    expect(ringAreaHa(square(4, 73, 0.01))).toBeLessThan(130);
  });

  it("splits an outline two atolls share between them, north to south", () => {
    const outlines = new Map([["1", square(3, 72.7, 1)]]);
    const names = atollNames(
      [
        { id: "south", name: "South Ari Atoll", rimSourceUrl: "https://www.openstreetmap.org/way/1" },
        { id: "north", name: "North Ari Atoll", rimSourceUrl: "https://www.openstreetmap.org/way/1" },
        { id: "lone", name: "Lone Atoll", rimSourceUrl: "https://www.openstreetmap.org/way/2" },
      ],
      outlines,
      [
        { atollId: "north", lat: 3.9, lon: 72.9 },
        { atollId: "north", lat: 3.7, lon: 72.9 },
        { atollId: "south", lat: 3.3, lon: 72.9 },
        { atollId: "lone", lat: 1, lon: 73 },
        { atollId: "lone", lat: 2, lon: 73.2 },
      ],
    );
    expect(names.map((name) => name.name)).toEqual(["North Ari Atoll", "South Ari Atoll", "Lone Atoll"]);
    expect(names[0].lat).toBeGreaterThan(3.5); // the split is halfway between 3.7 and 3.3
    expect(names[1].lat).toBeLessThan(3.5);
    expect(names[2]).toEqual({ name: "Lone Atoll", lat: 1.5, lon: 73.1 }); // no outline: the sites' middle
  });
});

describe("island names", () => {
  const maleRing = square(4.17, 73.5, 0.012);
  const land: Land[] = [{ areaHa: 194, ring: maleRing, box: ringBox(maleRing) }];
  const maafushi = square(3.94, 73.48, 0.005);

  it("names islands from OpenStreetMap, sized from their outline or the land round them", () => {
    const elements: OverpassElement[] = [
      { type: "relation", id: 1, center: { lat: 4.176, lon: 73.506 }, tags: { name: "Malé" } },
      { type: "way", id: 2, geometry: maafushi.map(([lat, lon]) => ({ lat, lon })), tags: { name: "Maafushi" } },
      { type: "node", id: 3, lat: 3.9425, lon: 73.4825, tags: { name: "Maafushi" } },
      { type: "node", id: 4, lat: 4.3, lon: 73.6, tags: { name: "ހުރާ", "name:en": "Huraa" } },
      { type: "node", id: 5, lat: 4.4, lon: 73.6, tags: { name: "ގުޅި" } },
      { type: "node", id: 6, lat: 4.5, lon: 73.6, tags: {} },
    ];
    const names = islandNames(elements, land);
    expect(names.map((name) => [name.name, name.minZoom])).toEqual([
      ["Malé", 11],
      ["Maafushi", 12],
      ["Huraa", 13],
    ]);
    expect(names[0].areaHa).toBe(194);
    expect(names[1].areaHa).toBeGreaterThan(10);
    expect(names[2].areaHa).toBe(0);
  });

  it("keeps two islands of one name when they are far apart", () => {
    const names = islandNames(
      [
        { type: "node", id: 1, lat: 4, lon: 73, tags: { name: "Bodufinolhu" } },
        { type: "node", id: 2, lat: 2, lon: 73, tags: { name: "Bodufinolhu" } },
      ],
      [],
    );
    expect(names).toHaveLength(2);
  });
});
