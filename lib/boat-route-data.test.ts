import { describe, expect, it } from "vitest";
import { planLeg } from "./boat-route-data";
import { distanceKm } from "./geometry";
import { readOpenings } from "./openings";

describe("boat route ways through the reef", () => {
  it("never takes a boat through a narrow hand-traced cut", () => {
    // North Malé, 70 m, and Vaavu, 160 m: no dive site in either, and both open the outline if let in.
    for (const cut of [{ lat: 4.67429, lon: 73.53785 }, { lat: 3.5812, lon: 73.5058 }]) {
      const traced = readOpenings().find((opening) => opening.handTraced && distanceKm(opening, cut) < 0.05);
      expect(traced?.widthM).toBeLessThan(200);
      for (const [dLat, dLon] of [[0.0036, 0], [0, 0.0036]]) {
        const route = planLeg({ lat: cut.lat + dLat, lon: cut.lon + dLon }, { lat: cut.lat - dLat, lon: cut.lon - dLon }, []);
        expect(route.gaps.filter((gap) => distanceKm(gap, cut) < 0.1)).toEqual([]);
      }
    }
  });
});
