import fs from "fs";
import { describe, expect, it } from "vitest";
import { readChannels } from "./channels";
import { planLeg } from "./boat-route-data";
import { isWooded, parseIslands, parsePiers, readIslands, readPiers } from "./islands";
import { nearestRimPoint, pointInRing } from "./rim";
import { readCatalog } from "./store";

const RING = [
  [4, 73.5],
  [4.001, 73.5],
  [4.001, 73.501],
  [4, 73.5],
];

describe("parseIslands", () => {
  it("reads islands with their area and ring", () => {
    expect(parseIslands(JSON.stringify({ islands: [{ areaHa: 1.2, ring: RING }] }))).toEqual([{ areaHa: 1.2, ring: RING }]);
  });

  it("throws on a file of the wrong shape", () => {
    expect(() => parseIslands("{}")).toThrow(/not a list/);
    expect(() => parseIslands(JSON.stringify({ islands: [{ ring: RING }] }))).toThrow(/island 0 has no valid areaHa/);
    expect(() => parseIslands(JSON.stringify({ islands: [{ areaHa: 1, ring: RING.slice(0, 3) }] }))).toThrow(/fewer than four/);
    expect(() => parseIslands(JSON.stringify({ islands: [{ areaHa: 1, ring: [...RING.slice(0, 3), [4, 73.6]] }] }))).toThrow(/not closed/);
  });

  it("keeps the handTraced tag, and hand-traced reclaimed land never counts as wooded", () => {
    const [traced, osm] = parseIslands(
      JSON.stringify({ islands: [{ areaHa: 30, ring: RING, handTraced: true }, { areaHa: 30, ring: RING, handTraced: "yes" }] }),
    );
    expect(traced).toEqual({ areaHa: 30, ring: RING, handTraced: true });
    expect(osm).toEqual({ areaHa: 30, ring: RING });
    expect(isWooded(traced)).toBe(false);
    expect(isWooded(osm)).toBe(true);
    expect(isWooded({ areaHa: 0.5, ring: RING as [number, number][] })).toBe(false);
  });
});

describe("bridges", () => {
  const { bridges } = JSON.parse(fs.readFileSync("data/sources/hand-traced-islands.json", "utf8")) as {
    bridges: { name: string; south: number; west: number; north: number; east: number }[];
  };

  it("takes no bridge pier for an island, so the channel under it keeps its width", () => {
    for (const box of bridges) {
      const within = readIslands().filter(({ ring }) => ring.every(([lat, lon]) => lat >= box.south && lat <= box.north && lon >= box.west && lon <= box.east));
      expect(within, box.name).toEqual([]);
      const under = readChannels().filter(({ lat, lon }) => lat >= box.south && lat <= box.north && lon >= box.west && lon <= box.east);
      expect(under, box.name).toHaveLength(1);
      expect(under[0].gapWidthM, box.name).toBeGreaterThan(900);
    }
  });

  it("reads a file with no piers, and refuses a broken one", () => {
    expect(parsePiers(JSON.stringify({ islands: [] }))).toEqual([]);
    expect(() => parsePiers(JSON.stringify({ islands: [], piers: {} }))).toThrow(/piers is not a list/);
    expect(() => parsePiers(JSON.stringify({ islands: [], piers: [RING.slice(0, 3)] }))).toThrow(/pier 0 ring/);
  });

  describe("a boat route by the piers", () => {
    const piers = readPiers();
    const { sites } = readCatalog();
    const offM = (lat: number, lon: number) => Math.min(...piers.map((pier) => (pointInRing(lat, lon, pier) ? 0 : nearestRimPoint({ lat, lon }, pier).km * 1000)));
    /** How near the route from one place to the other comes to a pier, metres, and its length. */
    const trip = (from: [number, number], to: [number, number]) => {
      const { points, routed, crossesLand, lengthKm } = planLeg({ lat: from[0], lon: from[1] }, { lat: to[0], lon: to[1] }, sites);
      expect({ routed, crossesLand }).toEqual({ routed: true, crossesLand: false });
      const gaps = points.slice(1).flatMap(([lat, lon], index) => {
        const [lat0, lon0] = points[index];
        return Array.from({ length: 501 }, (_, step) => offM(lat0 + ((lat - lat0) * step) / 500, lon0 + ((lon - lon0) * step) / 500));
      });
      return { nearestM: Math.min(...gaps), lengthKm };
    };

    it("keeps 35 m off each when it starts and ends clear of them", () => {
      expect(piers).toHaveLength(5);
      const trips: [[number, number], [number, number]][] = [0, 1, 2, 3, 4, 5, 6].map((west) => [[4.163, 73.517 + west * 0.002], [4.184, 73.524]]);
      // Short ones, along the bridge and past the piers' long sides.
      trips.push([[4.1715, 73.5232], [4.17295, 73.52572]], [[4.176872, 73.526746], [4.173477, 73.526677]], [[4.171188, 73.522875], [4.173442, 73.524604]]);
      for (const [from, to] of trips) expect(trip(from, to).nearestM).toBeGreaterThan(34);
    });

    it("takes a boat nearer than that away from the pier, not over it or round the bridge", () => {
      for (const [from, to] of [[[4.173568, 73.525907], [4.16, 73.53]], [[4.173741, 73.525693], [4.172095, 73.524907]], [[4.17234, 73.52449], [4.184, 73.524]]] as [[number, number], [number, number]][]) {
        const { nearestM, lengthKm } = trip(from, to);
        expect(nearestM).toBeGreaterThan(Math.min(34, offM(...from) - 1));
        // 1.3 km from the last, just seaward of the bridge: straight in under it.
        expect(lengthKm).toBeLessThan(1.7);
      }
    });
  });
});
