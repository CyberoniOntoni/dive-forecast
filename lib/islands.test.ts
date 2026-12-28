import fs from "fs";
import { describe, expect, it } from "vitest";
import { readChannels } from "./channels";
import { planLeg } from "./boat-route-data";
import { isWooded, parseIslands, parsePiers, readIslands, readPiers } from "./islands";
import { decodeRing } from "./atlas-overlays";
import { nearestRimPoint, pointInRing, type RimRing } from "./rim";
import { readRouteReefs } from "./rim-reefs";
import { readShoals } from "./shoals";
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

  it("keeps the handTraced tag, and traced land counts as wooded only where marked", () => {
    const [traced, osm] = parseIslands(
      JSON.stringify({ islands: [{ areaHa: 30, ring: RING, handTraced: true }, { areaHa: 30, ring: RING, handTraced: "yes" }] }),
    );
    expect(traced).toEqual({ areaHa: 30, ring: RING, handTraced: true });
    expect(osm).toEqual({ areaHa: 30, ring: RING });
    expect(isWooded(traced)).toBe(false);
    const [green] = parseIslands(JSON.stringify({ islands: [{ areaHa: 30, ring: RING, handTraced: true, wooded: true }] }));
    expect(isWooded(green)).toBe(true);
    expect(isWooded(osm)).toBe(true);
    expect(isWooded({ areaHa: 0.5, ring: RING as [number, number][] })).toBe(false);
  });
});

describe("islands checked on imagery", () => {
  const { islands, dropped } = JSON.parse(fs.readFileSync("data/sources/imagery-islands.json", "utf8")) as {
    islands: { ring: RimRing }[];
    dropped: { lat: number; lon: number; areaHa: number }[];
  };

  it("leaves out the OSM rings that are reef or wet sand, and holds what was traced", () => {
    const land = readIslands();
    const middle = (ring: RimRing) => [0, 1].map((axis) => (Math.min(...ring.map((point) => point[axis])) + Math.max(...ring.map((point) => point[axis]))) / 2);
    for (const drop of dropped) {
      const same = land.filter(({ areaHa, ring, handTraced }) => {
        const [lat, lon] = middle(ring);
        return !handTraced && Math.abs(lat - drop.lat) < 0.0003 && Math.abs(lon - drop.lon) < 0.0003 && Math.abs(areaHa - drop.areaHa) <= 0.05 * drop.areaHa;
      });
      expect(same, `${drop.lat}, ${drop.lon}`).toEqual([]);
    }
    const starts = new Set(land.map(({ ring }) => ring.join(" ")));
    expect(islands.filter(({ ring }) => !starts.has(ring.join(" ")))).toEqual([]);
  });

  it("has Naifaru as a town that stops the wind, and the ground filled in west of it in 2026", () => {
    const land = readIslands();
    expect(land.some((island) => isWooded(island) && pointInRing(5.4443, 73.3651, island.ring))).toBe(true);
    for (const [lat, lon] of [[5.4455, 73.3612], [5.444, 73.361], [4.032, 73.5327]]) expect(land.some(({ ring }) => pointInRing(lat, lon, ring)), `${lat}, ${lon}`).toBe(true);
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

    it("changes nothing of the route away from the piers", () => {
      // Its corner by the last pier, once dropped, kept it off Hulhulé.
      const { points } = planLeg({ lat: 4.185774, lon: 73.51868 }, { lat: 4.177097, lon: 73.531488 }, sites);
      const hulhule = readIslands().map(({ ring }) => ring).filter((ring) => nearestRimPoint({ lat: 4.18, lon: 73.529 }, ring).km < 1);
      const ashore = points.slice(1).some(([lat, lon], index) =>
        Array.from({ length: 201 }, (_, step) => step / 200).some((share) => hulhule.some((ring) => pointInRing(points[index][0] + (lat - points[index][0]) * share, points[index][1] + (lon - points[index][1]) * share, ring))),
      );
      expect(ashore).toBe(false);
    });

    it("has room round every pier for the way round it: no land, reef, shoal or other pier's way there", () => {
      const others = [...readIslands().map(({ ring }) => ring), ...readShoals().map(({ ring }) => ring), ...readRouteReefs().map((rings) => decodeRing(rings[0]))];
      const apartM = (a: RimRing, b: RimRing) => Math.min(...a.map(([lat, lon]) => nearestRimPoint({ lat, lon }, b).km), ...b.map(([lat, lon]) => nearestRimPoint({ lat, lon }, a).km)) * 1000;
      const nearby = others.filter((ring) => ring.some(([lat, lon]) => Math.abs(lat - 4.1734) < 0.004 && Math.abs(lon - 73.525) < 0.005));
      expect(nearby.length).toBeGreaterThan(0);
      for (const pier of piers) {
        for (const ring of nearby) expect(apartM(pier, ring)).toBeGreaterThan(45);
        for (const other of piers) if (other !== pier) expect(apartM(pier, other)).toBeGreaterThan(80);
      }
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
