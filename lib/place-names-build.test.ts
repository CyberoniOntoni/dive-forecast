import { describe, expect, it } from "vitest";
import { islandMinZoom } from "./place-names";
import { pointInRing, ringBox } from "./rim";
import {
  atollNames,
  brandName,
  clipRingToBand,
  innerRings,
  islandName,
  islandNames,
  labelPoint,
  mapAtollName,
  outerRings,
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
    expect(names[2]).toEqual({ name: "Lone Atoll", lat: 1.5, lon: 73.1, areaHa: 0 }); // no outline: the sites' middle
    // Each part of the shared outline is sized on its own: here two halves of the square.
    expect(names[0].areaHa).toBeGreaterThan(0);
    const halves = (names[0].areaHa ?? 0) + (names[1].areaHa ?? 0);
    expect(Math.abs(halves / ringAreaHa(square(3, 72.7, 1)) - 1)).toBeLessThan(0.01);
  });

  it("leaves out an atoll with no sites on a shared outline across the equator", () => {
    const outlines = new Map([["1", square(-0.3, 73, 0.8)]]);
    const names = atollNames(
      [
        { id: "a", name: "Gaafu Alifu Atoll", rimSourceUrl: "https://www.openstreetmap.org/way/1" },
        { id: "b", name: "Empty Atoll", rimSourceUrl: "https://www.openstreetmap.org/way/1" },
      ],
      outlines,
      [{ atollId: "a", lat: 0.3, lon: 73.3 }],
    );
    expect(names.map((name) => name.name)).toEqual(["Gaafu Alifu Atoll"]);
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

  it("joins a multipolygon's outer ways into rings, leaving out the inner ones and any that never close", () => {
    const points = (ring: [number, number][]) => ring.map(([lat, lon]) => ({ lat, lon }));
    const ring = square(0, 0, 1);
    const rings = outerRings([
      { type: "way", role: "outer", geometry: points(ring.slice(0, 3)) },
      { type: "way", role: "outer", geometry: points(ring.slice(2).reverse()) }, // drawn the other way round
      { type: "way", role: "inner", geometry: points(square(0.2, 0.2, 0.2)) },
      { type: "way", role: "outer", geometry: points([[5, 5], [5, 6]]) },
      { type: "node", role: "label", geometry: points([[0.5, 0.5]]) },
    ]);
    expect(rings).toHaveLength(1);
    expect(ringAreaHa(rings[0])).toBeCloseTo(ringAreaHa(ring));
  });

  it("sizes and places an island mapped as a multipolygon from its outline, not its box's middle", () => {
    // A ring island round a lagoon: its box's middle is in the water.
    const outer: [number, number][] = [
      [4, 73],
      [4, 73.01],
      [4.01, 73.01],
      [4.01, 73.009],
      [4.001, 73.009],
      [4.001, 73.001],
      [4.01, 73.001],
      [4.01, 73],
      [4, 73],
    ];
    const [island] = islandNames(
      [
        {
          type: "relation",
          id: 7,
          bounds: { minlat: 4, minlon: 73, maxlat: 4.01, maxlon: 73.01 },
          members: [{ type: "way", role: "outer", geometry: outer.map(([lat, lon]) => ({ lat, lon })) }],
          tags: { name: "Ring Island" },
        },
      ],
      [],
    );
    expect(island.areaHa).toBeCloseTo(ringAreaHa(outer), 1);
    expect(island.areaHa).toBeGreaterThan(10);
    expect(island.lat < 4.001 || island.lon < 73.001 || island.lon > 73.009).toBe(true); // on the land, not the lagoon
  });

  it("leaves a multipolygon's lagoon out of its size and its name's place", () => {
    const points = (ring: [number, number][]) => ring.map(([lat, lon]) => ({ lat, lon }));
    const outer = square(4, 73, 0.01);
    const lagoon = square(4.002, 73.002, 0.006);
    const members = [
      { type: "way", role: "outer", geometry: points(outer) },
      { type: "way", role: "inner", geometry: points(lagoon) },
    ];
    expect(innerRings(members)).toHaveLength(1);
    const [island] = islandNames([{ type: "relation", id: 8, members, tags: { name: "Lagoon Island" } }], []);
    expect(island.areaHa).toBeCloseTo(ringAreaHa(outer) - ringAreaHa(lagoon), 0);
    expect(pointInRing(island.lat, island.lon, outer)).toBe(true);
    expect(pointInRing(island.lat, island.lon, lagoon)).toBe(false);
  });

  it("keeps the lagoon-aware entry of an island mapped as a way and as a multipolygon", () => {
    const points = (ring: [number, number][]) => ring.map(([lat, lon]) => ({ lat, lon }));
    const outer = square(4, 73, 0.01);
    const lagoon = square(4.002, 73.002, 0.006);
    const members = [
      { type: "way", role: "outer", geometry: points(outer) },
      { type: "way", role: "inner", geometry: points(lagoon) },
    ];
    const names = islandNames(
      [
        { type: "way", id: 1, geometry: points(outer), tags: { name: "Ring" } },
        { type: "relation", id: 2, members, tags: { name: "Ring" } },
      ],
      [],
    );
    expect(names).toHaveLength(1);
    expect(pointInRing(names[0].lat, names[0].lon, lagoon)).toBe(false);
    expect(names[0].areaHa).toBeCloseTo(ringAreaHa(outer) - ringAreaHa(lagoon), 0);
  });

  it("keeps the lagoon-aware entry when the way starts its ring elsewhere", () => {
    const points = (ring: [number, number][]) => ring.map(([lat, lon]) => ({ lat, lon }));
    // An irregular shore, so where the ring starts could change its size by a hair.
    const outer: [number, number][] = [[4, 73], [4.004, 72.999], [4.011, 73.002], [4.012, 73.009], [4.006, 73.013], [4.001, 73.008], [4, 73]];
    const rotated: [number, number][] = [...outer.slice(3, -1), ...outer.slice(0, 3), outer[3]];
    const lagoon = square(4.004, 73.003, 0.004);
    const relation: OverpassElement = {
      type: "relation",
      id: 2,
      members: [
        { type: "way", role: "outer", geometry: points(outer) },
        { type: "way", role: "inner", geometry: points(lagoon) },
      ],
      tags: { name: "Ring" },
    };
    const way: OverpassElement = { type: "way", id: 1, geometry: points(rotated), tags: { name: "Ring" } };
    // A third island of about the same size must not change which twin is kept, whatever the order.
    const other: OverpassElement = { type: "way", id: 3, geometry: points(outer.map(([lat, lon]) => [lat + 0.1, lon] as [number, number])), tags: { name: "Other" } };
    for (const elements of [[way, relation], [relation, way], [way, other, relation], [other, relation, way], [relation, other, way]]) {
      const names = islandNames(elements, []).filter((island) => island.name === "Ring");
      expect(names).toHaveLength(1);
      expect(names[0].areaHa).toBeCloseTo(ringAreaHa(outer) - ringAreaHa(lagoon), 0);
    }
    expect(ringAreaHa(rotated)).toBeCloseTo(ringAreaHa(outer), 6);
  });

  it("keeps the lagoon-aware entry when a point on slightly bigger land names the island too", () => {
    const points = (ring: [number, number][]) => ring.map(([lat, lon]) => ({ lat, lon }));
    const outer = square(4, 73, 0.01);
    const lagoon = square(4.002, 73.002, 0.006);
    const landRing = square(3.99997, 72.99997, 0.01006); // the land data's tracing, about 1.2% bigger
    const land = [{ areaHa: ringAreaHa(landRing), ring: landRing, box: ringBox(landRing) }];
    const relation: OverpassElement = {
      type: "relation",
      id: 2,
      members: [
        { type: "way", role: "outer", geometry: points(outer) },
        { type: "way", role: "inner", geometry: points(lagoon) },
      ],
      tags: { name: "X" },
    };
    const elements: OverpassElement[] = [
      { type: "node", id: 3, lat: 4.001, lon: 73.001, tags: { name: "X" } },
      { type: "way", id: 1, geometry: points(square(4, 73, 0.010025)), tags: { name: "X" } }, // about 0.5% bigger
      relation,
    ];
    expect(ringAreaHa(landRing) - ringAreaHa(outer)).toBeGreaterThan(0.005 * ringAreaHa(landRing));
    // With the way and without it: the point's bigger land never wins over the outlines.
    for (const named of [elements, [elements[0], relation]]) {
      const names = islandNames(named, land);
      expect(names).toHaveLength(1);
      expect(names[0].areaHa).toBeCloseTo(ringAreaHa(outer) - ringAreaHa(lagoon), 0);
    }
  });

  it("keeps two islets named by points on their own land across a narrow channel", () => {
    const land = [73, 73.0035].map((west) => {
      const ring = square(4, west, 0.002);
      return { areaHa: ringAreaHa(ring), ring, box: ringBox(ring) };
    });
    const names = islandNames(
      [
        { type: "node", id: 1, lat: 4.001, lon: 73.001, tags: { name: "Finolhu" } },
        { type: "node", id: 2, lat: 4.001, lon: 73.0045, tags: { name: "Finolhu" } },
      ],
      land,
    );
    expect(names).toHaveLength(2);
  });

  it("keeps a big island's outline over a smaller lagoon-aware pair inside it", () => {
    const points = (ring: [number, number][]) => ring.map(([lat, lon]) => ({ lat, lon }));
    const big = square(4, 73, 0.02);
    const small = square(4.005, 73.005, 0.008);
    const names = islandNames(
      [
        { type: "way", id: 1, geometry: points(big), tags: { name: "A" } },
        {
          type: "relation",
          id: 2,
          members: [
            { type: "way", role: "outer", geometry: points(small) },
            { type: "way", role: "inner", geometry: points(square(4.007, 73.007, 0.004)) },
          ],
          tags: { name: "A" },
        },
        { type: "way", id: 3, geometry: points(square(4.005, 73.005, 0.00801)), tags: { name: "A" } },
      ],
      [],
    );
    expect(names).toHaveLength(1);
    expect(names[0].areaHa).toBeCloseTo(ringAreaHa(big), 0);
  });

  it("takes nothing off for an inner ring outside the island", () => {
    const points = (ring: [number, number][]) => ring.map(([lat, lon]) => ({ lat, lon }));
    const outer = square(4, 73, 0.003);
    const members = [
      { type: "way", role: "outer", geometry: points(outer) },
      { type: "way", role: "inner", geometry: points(square(4.01, 73.01, 0.002)) },
    ];
    const [island] = islandNames([{ type: "relation", id: 1, members, tags: { name: "Stray" } }], []);
    expect(island.areaHa).toBeCloseTo(ringAreaHa(outer), 0);
  });

  it("keeps two outlined islets of one name across a narrow channel", () => {
    const ring = (west: number) => square(4, west, 0.002).map(([lat, lon]) => ({ lat, lon }));
    const names = islandNames(
      [
        { type: "way", id: 1, geometry: ring(73), tags: { name: "Finolhu" } },
        { type: "way", id: 2, geometry: ring(73.0035), tags: { name: "Finolhu" } }, // 150 m of water between them
      ],
      [],
    );
    expect(names).toHaveLength(2);
  });

  it("counts a point just off an outline as the same island", () => {
    const names = islandNames(
      [
        { type: "way", id: 1, geometry: maafushi.map(([lat, lon]) => ({ lat, lon })), tags: { name: "Maafushi" } },
        { type: "node", id: 2, lat: 3.9449, lon: 73.4856, tags: { name: "Maafushi" } }, // on the beach, 60 m off the outline
      ],
      [],
    );
    expect(names).toHaveLength(1);
  });

  it("writes an island's zoom from its area as written", () => {
    const ring = square(4, 73, 0.0089922).map(([lat, lon]) => ({ lat, lon })); // just under 100 ha
    const [island] = islandNames([{ type: "way", id: 1, geometry: ring, tags: { name: "Edge" } }], []);
    expect(island.minZoom).toBe(islandMinZoom(island.areaHa));
  });

  it("keeps a thin sandbar's name on it", () => {
    // A bent sliver about 3 km long: its middle is in the water and a 40 by 40 grid has no point on it.
    const bar: [number, number][] = [
      [4, 73],
      [4.0137, 73.0071],
      [4.0021, 73.0193],
      [4.00209, 73.0193],
      [4.01369, 73.0071],
      [3.99999, 73],
      [4, 73],
    ];
    const [lat, lon] = labelPoint(bar) ?? [NaN, NaN];
    expect(pointInRing(lat, lon, bar)).toBe(true);
  });

  it("keeps two outlined islets of one name on one reef, 1.5 km apart", () => {
    const ring = (west: number) => square(4, west, 0.002).map(([lat, lon]) => ({ lat, lon }));
    const names = islandNames(
      [
        { type: "way", id: 1, geometry: ring(73), tags: { name: "Bodufinolhu" } },
        { type: "way", id: 2, geometry: ring(73.0135), tags: { name: "Bodufinolhu" } },
      ],
      [],
    );
    expect(names).toHaveLength(2);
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

  it("names a resort island by its own name, never the resort's brand", () => {
    expect(islandName({ name: "Holiday Inn Resort Kandooma Maldives", "alt_name:en": "Kandooma Fushi" })).toBe("Kandooma Fushi");
    expect(islandName({ name: "Lily Beach Resort & Spa", alt_name: "Huvahendhoo" })).toBe("Huvahendhoo");
    expect(islandName({ name: "Fushivelavaru", "name:en": "Velaa Private Island" })).toBe("Fushivelavaru");
    expect(islandName({ name: "Nalaguraidhoo", "name:en": "Sun Island" })).toBe("Nalaguraidhoo");
    expect(islandName({ name: "ހުރާ", "name:en": "Huraa" })).toBe("Huraa");
    expect(islandName({ name: "Eh`mafushi" })).toBe("Eh'mafushi");
    expect(islandName({ name: "Vilimale'" })).toBe("Vilimale");
    expect(islandName({ name: "Vilimale ' " })).toBe("Vilimale");
    expect(islandName({ name: "Maamin'gili" })).toBe("Maamin'gili");
    // Known only by its brand: no name at all.
    expect(islandName({ name: "Cheval Blanc Spa" })).toBeNull();
    expect(islandName({ name: "SAii Lagoon Maldives, Curio Collection by Hilton" })).toBeNull();
    for (const plain of ["Bird Island", "Dream Island", "Kuda Bandos", "Hulhumalé", "Byadhoo"]) expect(brandName(plain)).toBe(false);
  });

  it("takes the hand fixes over OpenStreetMap's names", () => {
    const elements: OverpassElement[] = [
      { type: "way", id: 1, geometry: maafushi.map(([lat, lon]) => ({ lat, lon })), tags: { name: "Kuramathi Island Resort" } },
      { type: "node", id: 2, lat: 4.3, lon: 73.6, tags: { name: "12 Blues" } },
      { type: "node", id: 3, lat: 4.4, lon: 73.6, tags: { name: "Spa Island" } },
    ];
    const names = islandNames(elements, [], { rename: { "way/1": "Kuramathi", "node/3": "Ignored" }, drop: ["node/2", "node/3"] });
    expect(names.map((name) => name.name)).toEqual(["Kuramathi"]);
  });

  it("keeps one name for an island mapped twice under two names, the shorter", () => {
    const way = (id: number, name: string, ring: [number, number][]): OverpassElement => ({
      type: "way",
      id,
      geometry: ring.map(([lat, lon]) => ({ lat, lon })),
      tags: { name },
    });
    const names = islandNames([way(1, "Maafushi Island", maafushi), way(2, "Maafushi", square(3.9401, 73.4801, 0.0049))], []);
    expect(names.map((name) => name.name)).toEqual(["Maafushi"]);
    // An islet on a reef mapped as an island round it keeps its own name: its point is on the reef, not the other way.
    const reef = way(3, "Giraavaru Falhu", square(4, 73, 0.02));
    const islet = way(4, "Kudafushi", square(4.001, 73.001, 0.002));
    expect(islandNames([reef, islet], []).map((name) => name.name).sort()).toEqual(["Giraavaru Falhu", "Kudafushi"]);
  });

  it("keeps both names of two islands named by points on one land polygon (joined by reclaimed land)", () => {
    const joined = square(4.17, 73.5, 0.03);
    const land = [{ areaHa: ringAreaHa(joined), ring: joined, box: ringBox(joined) }];
    const elements: OverpassElement[] = [
      { type: "node", id: 1, lat: 4.175, lon: 73.505, tags: { name: "Hulhulé" } },
      { type: "node", id: 2, lat: 4.195, lon: 73.525, tags: { name: "Hulhumalé" } },
    ];
    expect(islandNames(elements, land).map((name) => name.name).sort()).toEqual(["Hulhulé", "Hulhumalé"]);
  });
});
