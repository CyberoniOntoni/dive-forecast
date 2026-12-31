import { describe, expect, it } from "vitest";
import { lagoonParts, PART_KM } from "./lagoon-parts";
import { KM_PER_DEG_LAT, KM_PER_DEG_LON, rimAreaKm2, type RimRing } from "./rim";

/** An outline by its corners in km east and north of 0° N 73° E, turned `turnDeg` anticlockwise. */
function outline(corners: readonly (readonly [number, number])[], turnDeg = 0): RimRing {
  const turn = (turnDeg * Math.PI) / 180;
  return [...corners, corners[0]].map(([x, y]) => {
    const [east, north] = [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)];
    return [north / KM_PER_DEG_LAT, 73 + east / KM_PER_DEG_LON] as const;
  });
}
const LONG = [[0, 0], [20, 0], [20, 100], [0, 100]] as const;

describe("lagoonParts", () => {
  it("cuts a long lagoon across its long way, whichever way that runs, and loses none of its area", () => {
    for (const turn of [0, 35, 90, 160]) {
      const rim = outline(LONG, turn);
      const { areasM2, links } = lagoonParts(rim);
      expect(areasM2).toHaveLength(100 / PART_KM);
      expect(areasM2.reduce((sum, area) => sum + area, 0) / 1e6).toBeCloseTo(rimAreaKm2(rim), 6);
      for (const link of links) {
        expect(link.lengthM / 1000).toBeCloseTo(PART_KM, 1);
        expect(link.widthM / 1000).toBeCloseTo(20, 1);
        expect(link.narrowing).toBeCloseTo(1, 6);
      }
    }
  });

  it("keeps a small lagoon whole", () => {
    const rim = outline([[0, 0], [12, 0], [12, 14], [0, 14]]);
    expect(lagoonParts(rim)).toMatchObject({ areasM2: [rimAreaKm2(rim) * 1e6], links: [] });
    expect(lagoonParts(rim).shareAt({ lat: 0, lon: 73 })).toEqual([{ part: 0, share: 1 }]);
  });

  it("shares a place's water between the two parts whose middles it lies between", () => {
    const parts = lagoonParts(outline(LONG));
    const from = (km: number) => {
      const shares = parts.shareAt({ lat: km / KM_PER_DEG_LAT, lon: 73.1 });
      expect(shares.reduce((sum, { share }) => sum + share, 0)).toBeCloseTo(1, 9);
      // Counted from whichever end the parts start at.
      const at = shares.reduce((sum, { part, share }) => sum + part * share, 0);
      return Math.min(at, parts.areasM2.length - 1 - at);
    };
    expect(from(-3)).toBeCloseTo(0, 9);
    expect(from(5)).toBeCloseTo(0, 6);
    expect(from(27.5)).toBeCloseTo(2.25, 6);
  });

  it("lets less through where the lagoon narrows", () => {
    const waist = outline([[0, 0], [20, 0], [20, 48], [11, 48], [11, 52], [20, 52], [20, 100], [0, 100], [0, 52], [9, 52], [9, 48], [0, 48]]);
    const { links } = lagoonParts(waist);
    const narrowest = links.reduce((a, b) => (a.widthM < b.widthM ? a : b));
    expect(narrowest.widthM).toBeLessThan(6000);
    expect(narrowest.narrowing).toBeGreaterThan(1.5);
    expect(links[0].widthM / 1000).toBeCloseTo(20, 1);
  });
});
