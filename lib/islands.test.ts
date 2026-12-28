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

  it("keeps a boat route 30 m off every pier", () => {
    const piers = readPiers();
    expect(piers).toHaveLength(5);
    const { sites } = readCatalog();
    // The last starts 80 m from a pier and runs along the bridge, past the piers' long sides.
    const trips = [0, 1, 2, 3, 4, 5, 6].map((west) => [{ lat: 4.163, lon: 73.517 + west * 0.002 }, { lat: 4.184, lon: 73.524 }]);
    trips.push([{ lat: 4.1715, lon: 73.5232 }, { lat: 4.17295, lon: 73.52572 }]);
    for (const [from, to] of trips) {
      const { points, routed } = planLeg(from, to, sites);
      expect(routed).toBe(true);
      for (let index = 1; index < points.length; index += 1) {
        const [[aLat, aLon], [bLat, bLon]] = [points[index - 1], points[index]];
        for (let step = 0; step <= 1000; step += 1) {
          const at = { lat: aLat + ((bLat - aLat) * step) / 1000, lon: aLon + ((bLon - aLon) * step) / 1000 };
          for (const pier of piers) expect(nearestRimPoint(at, pier).km * 1000).toBeGreaterThan(30);
        }
      }
    }
  });

  it("takes a boat lying by a pier straight away from it, not over it or round the bridge", () => {
    const { sites } = readCatalog();
    const piers = readPiers();
    const over = (points: [number, number][]) =>
      points.slice(1).some(([lat, lon], index) =>
        Array.from({ length: 1001 }, (_, step) => step / 1000).some((share) =>
          piers.some((pier) => pointInRing(points[index][0] + (lat - points[index][0]) * share, points[index][1] + (lon - points[index][1]) * share, pier)),
        ),
      );
    // 33 m from a pier, which the straight way to its first clear cell ran over.
    expect(over(planLeg({ lat: 4.173568, lon: 73.525907 }, { lat: 4.16, lon: 73.53 }, sites).points)).toBe(false);
    // 43 m from one, just seaward of the bridge: 1.3 km straight in, not 1.95 km out and round.
    const { points, lengthKm } = planLeg({ lat: 4.17234, lon: 73.52449 }, { lat: 4.184, lon: 73.524 }, sites);
    expect(over(points)).toBe(false);
    expect(lengthKm).toBeLessThan(1.5);
  });
});
