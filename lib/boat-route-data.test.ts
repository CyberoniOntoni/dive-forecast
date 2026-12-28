import { describe, expect, it } from "vitest";
import { decodeRing } from "./atlas-overlays";
import { planLeg } from "./boat-route-data";
import { distanceKm } from "./geometry";
import { readIslands } from "./islands";
import { readOpenings } from "./openings";
import { allRims, nearestRimPoint, pointInRing, ringBox } from "./rim";
import { readRouteReefs } from "./rim-reefs";
import { readCatalog } from "./store";

/** Gaps measured inside the lagoon, behind another gap's mouth. */
const SHORT = [
  "0.64874,73.149",
  "2.88932,73.38486",
  "2.96392,73.38816",
  "3.27351,72.98284",
  "3.57826,73.33181",
  "3.85339,72.95014",
  "5.11116,73.07084",
  "5.46891,73.37698",
];

describe("boat route on the real reefs", () => {
  it("crosses a narrow traced cut and a pass between dive sites without going over mapped reef", () => {
    const reefs = readRouteReefs().map((rings) => rings.map(decodeRing)).map((rings) => ({ rings, box: ringBox(rings[0]) }));
    const onReef = (lat: number, lon: number) =>
      reefs.some(({ rings, box }) => lat > box.south && lat < box.north && lon > box.west && lon < box.east && pointInRing(lat, lon, rings[0]) && !rings.slice(1).some((pool) => pointInRing(lat, lon, pool)));
    const sites = readCatalog().sites;
    const site = (id: string) => sites.find((item) => item.id === id)!;
    const legs = [
      // A 160 m cut in Vaavu, from the sea to the lagoon.
      [{ lat: 3.5812, lon: 73.5094 }, { lat: 3.5812, lon: 73.5022 }],
      // The clear way round lies past the first search's 3 km of water.
      [{ lat: 2.721, lon: 72.8492 }, { lat: 2.7129, lon: 72.8266 }],
      [site("fotteyo-kandu"), site("miyaru-kandu")],
      [site("lankan-caves"), site("banana-reef")],
      // Past a large reef well inside Baa's outline but joined to its rim.
      [site("landaa-giraavaru-lagoon"), site("voavah")],
    ];
    for (const [from, to] of legs) {
      const route = planLeg(from, to, sites);
      expect(route.routed).toBe(true);
      let reefSteps = 0;
      for (let index = 0; index + 1 < route.points.length; index += 1) {
        const [lat1, lon1] = route.points[index];
        const [lat2, lon2] = route.points[index + 1];
        const steps = Math.ceil(Math.hypot(lat2 - lat1, lon2 - lon1) / 0.0002);
        for (let step = 0; step < steps; step += 1) {
          if (onReef(lat1 + ((lat2 - lat1) * step) / steps, lon1 + ((lon2 - lon1) * step) / steps)) reefSteps += 1;
        }
      }
      // About 20 m a step: a clipped corner of a 50 m cell, not a crossing.
      expect(reefSteps).toBeLessThanOrEqual(3);
    }
  });

  it("goes round the shallows left where a false island was taken off the map", () => {
    const sites = readCatalog().sites;
    // A ring reef in Noonu with 2 km of deep pool, which OpenStreetMap has as land.
    const ring = planLeg({ lat: 5.6932, lon: 73.25 }, { lat: 5.6932, lon: 73.305 }, sites);
    expect(ring).toMatchObject({ routed: true, crossesReef: false });
    expect(ring.points.length).toBeGreaterThan(2);
    // A sand island in North Malé that has washed away since 2024: never straight over it unwarned.
    const bank = planLeg({ lat: 4.697, lon: 73.5125 }, { lat: 4.6885, lon: 73.5155 }, sites);
    expect(bank.crossesReef || bank.lengthKm > 1.3).toBe(true);
  });

  it("takes the pass in front of it where the gap was measured well inside the outline", () => {
    const sites = readCatalog().sites;
    const named = (name: string) => sites.find((item) => item.name === name)!;
    for (const [from, to, km] of [
      ["Peak", "Madi Thila", 5.5],
      ["Kanandhou Kaleyge Galha", "Villingili Coral Garden", 3],
    ] as const) {
      const route = planLeg(named(from), named(to), sites);
      expect(route).toMatchObject({ routed: true, crossesReef: false });
      expect(route.lengthKm).toBeLessThan(km);
    }
  });

  it("has every open gap reach its outline, or lie behind one that does", () => {
    const open = readOpenings().filter((opening) => allRims().has(opening.wayId) && !opening.reefFlatBridges);
    const short = open.filter((opening) => opening.rimLat == null && distanceKm(opening, nearestRimPoint(opening, allRims().get(opening.wayId)!)) * 1000 > opening.widthM / 2);
    // The way in to each of these is another gap's mouth, by eye on imagery (Dec 2026).
    expect(short.map(({ lat, lon }) => `${lat},${lon}`).sort()).toEqual(SHORT);
  });

  it("says so when the only way out of a lagoon the islands close is over land", () => {
    const sites = readCatalog().sites;
    const site = sites.find((item) => item.id === "ramm-faru")!;
    // The lagoon of the reclaimed island at 4.18, 73.46 has a mouth the land outlines do not show.
    expect(planLeg({ lat: 4.18202, lon: 73.46097 }, site, sites)).toMatchObject({ routed: true, crossesLand: true });
    expect(planLeg({ lat: 4.18202, lon: 73.44 }, site, sites)).toMatchObject({ routed: true, crossesLand: false });
    // Ashore on narrow islands whose nearest water lies behind reef: over the island to the far shore is land crossed, and
    // so near the middle that the far shore is hardly further it is not.
    const named = (id: string) => sites.find((item) => item.id === id)!;
    expect(planLeg({ lat: 4.274757, lon: 73.456 }, named("baros-thila"), sites)).toMatchObject({ crossesReef: false, crossesLand: true });
    expect(planLeg({ lat: 3.10525, lon: 73.57023 }, named("medhu-faru-kandu"), sites)).toMatchObject({ crossesReef: false, crossesLand: false });
  });

  it("goes through every cut with a traced line, both ways", () => {
    const sites = readCatalog().sites;
    const cuts = readOpenings().filter((opening) => opening.line);
    expect(cuts.length).toBeGreaterThanOrEqual(6);
    for (const { lat, lon, line } of cuts) {
      const [sea, lagoon] = [line![0], line!.at(-1)!].map(([endLat, endLon]) => ({ lat: endLat, lon: endLon }));
      for (const [from, to] of [[sea, lagoon], [lagoon, sea]]) {
        const route = planLeg(from, to, sites);
        expect({ lat, lon, routed: route.routed, reef: route.crossesReef, land: route.crossesLand, points: route.points.length }).toMatchObject({ routed: true, reef: false, land: false });
        expect(route.lengthKm).toBeLessThan(route.directKm * 1.4);
      }
    }
  });

  it("joins and leaves a traced cut without turning back, crossing land or cutting its corners", () => {
    const sites = readCatalog().sites;
    const at = (lat: number, lon: number) => ({ lat, lon });
    const islands = readIslands().filter(({ ring: [[lat, lon]] }) => (Math.abs(lat + 0.6) < 0.1 && Math.abs(lon - 73.15) < 0.15) || (Math.abs(lat - 4.88) < 0.1 && Math.abs(lon - 73) < 0.1));
    const onLand = (lat: number, lon: number) => islands.some(({ ring }) => pointInRing(lat, lon, ring));

    // Afloat in the Hulhumeedhoo cut, 32 m past the middle of the line's nearest cell.
    const inside = planLeg(at(-0.58575, 73.21745), at(-0.5862, 73.21651), sites);
    expect(inside.lengthKm).toBeLessThan(inside.directKm + 0.02);

    // Beside the same cut, a strip of land between.
    const beside = planLeg(at(-0.5817, 73.22008), at(-0.5862, 73.21651), sites);
    const [first, second] = beside.points;
    for (let step = 0; step <= 40; step += 1) {
      expect(onLand(first[0] + ((second[0] - first[0]) * step) / 40, first[1] + ((second[1] - first[1]) * step) / 40)).toBe(false);
    }

    // Moored where that strip shuts the boat off from the line inside one cell: still through the cut, not round the atoll.
    for (const [lat, lon] of [[-0.58041, 73.21977], [-0.60229, 73.10059]]) {
      const end = lon > 73.15 ? at(-0.5862, 73.21651) : at(-0.59994, 73.10384);
      const moored = planLeg(at(lat, lon), end, sites);
      expect(moored.lengthKm).toBeLessThan(moored.directKm + 1);
    }

    // Goidhoo's harbour cut: the grid's way leaves the line and comes back, the boat's must not.
    const goidhoo = planLeg(at(4.87881, 72.99468), at(4.88342, 72.99626), sites);
    const middle = goidhoo.points.filter(([lat]) => lat > 4.8797 && lat < 4.8833);
    expect(middle.length).toBeGreaterThan(0);
    for (const [, lon] of middle) expect(Math.abs(lon - 72.9961)).toBeLessThan(0.0001);

    // Trips there and by the Hithadhoo cut that join or leave the line past a corner of an island: over no land.
    for (const [from, to] of [
      [at(4.8791, 72.99474), at(4.87903, 72.99385)],
      [at(4.87913, 72.99414), at(4.87896, 72.99473)],
      [at(-0.59992, 73.10298), at(-0.60288, 73.09928)],
      [at(4.87872, 72.99697), at(4.88133, 72.9958)],
    ]) {
      const { points } = planLeg(from, to, sites);
      for (let leg = 1; leg < points.length; leg += 1) {
        const [a, b] = [points[leg - 1], points[leg]];
        for (let step = 0; step <= 40; step += 1) {
          expect(onLand(a[0] + ((b[0] - a[0]) * step) / 40, a[1] + ((b[1] - a[1]) * step) / 40)).toBe(false);
        }
      }
    }

    // Lhaviyani: from the north, the line is met at its sea end, not over the reef beside it.
    const lhaviyani = planLeg(at(5.40337, 73.66532), at(5.35262, 73.65249), sites);
    const line = readOpenings().find(({ line: points }) => points && points[0][0] > 5.3 && points[0][0] < 5.4)!.line!;
    const joined = lhaviyani.points.findIndex(([lat, lon]) => distanceKm(at(lat, lon), at(line[1][0], line[1][1])) < 0.005);
    expect(joined).toBeGreaterThan(0);
    expect(lhaviyani.points[joined - 1][1]).toBeGreaterThan(73.6597);
  });

  it("goes straight at an end in or beside a traced cut where that is clear", () => {
    const sites = readCatalog().sites;
    // Right beside the Goidhoo cut, and across the one in Laamu.
    for (const [from, to] of [
      [[2.10796, 73.53842], [2.10667, 73.53864]],
      [[4.87953, 72.99399], [4.87915, 72.99416]],
    ]) {
      for (const [a, b] of [[from, to], [to, from]]) {
        const { lengthKm, directKm } = planLeg({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] }, sites);
        expect(lengthKm).toBeLessThan(directKm * 1.35);
      }
    }
    // Not across the outline beside the cut, over 100 m from it, nor along a reef's edge to save a few metres.
    const crossed = planLeg({ lat: 4.88135056, lon: 72.98792714 }, { lat: 4.88328167, lon: 72.9988648 }, sites).points;
    expect(crossed.some(([lat]) => lat > 4.8833)).toBe(true);
    expect(planLeg({ lat: 5.348599, lon: 73.647221 }, { lat: 5.367206, lon: 73.656603 }, sites).lengthKm).toBeGreaterThan(4.5);
  });
});
