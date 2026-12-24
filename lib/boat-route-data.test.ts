import { describe, expect, it } from "vitest";
import { decodeRing } from "./atlas-overlays";
import { planLeg } from "./boat-route-data";
import { readOpenings } from "./openings";
import { pointInRing, ringBox } from "./rim";
import { readRouteReefs } from "./rim-reefs";
import { readCatalog } from "./store";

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

  it("goes through every cut with a traced line, both ways", () => {
    const sites = readCatalog().sites;
    const cuts = readOpenings().filter((opening) => opening.line);
    expect(cuts.length).toBeGreaterThanOrEqual(6);
    for (const { lat, lon, line } of cuts) {
      const [sea, lagoon] = [line![0], line!.at(-1)!].map(([endLat, endLon]) => ({ lat: endLat, lon: endLon }));
      for (const [from, to] of [[sea, lagoon], [lagoon, sea]]) {
        const route = planLeg(from, to, sites);
        expect({ lat, lon, routed: route.routed, reef: route.crossesReef, points: route.points.length }).toMatchObject({ routed: true, reef: false });
        expect(route.lengthKm).toBeLessThan(route.directKm * 1.4);
      }
    }
  });
});
