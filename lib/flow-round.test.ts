import { describe, expect, it } from "vitest";
import { atollEllipse, pressureRoundEllipse, type AtollEllipse } from "./flow-round";
import { KM_PER_DEG_LAT, KM_PER_DEG_LON, type RimRing } from "./rim";

const LAT = 5;
const KM_LON = KM_PER_DEG_LON * Math.cos((LAT * Math.PI) / 180);
/** A point so many km east and north of 5°N 73°E. */
const place = (east: number, north: number) => ({ lat: LAT + north / KM_PER_DEG_LAT, lon: 73 + east / KM_LON });
/** An outline `long` km from the middle to its ends, turned `turnDeg` clockwise from north. */
const outline = (long: number, short: number, turnDeg = 0): RimRing => {
  const turn = (turnDeg * Math.PI) / 180;
  return Array.from({ length: 73 }, (_, index) => {
    const angle = (index / 72) * 2 * Math.PI;
    const [along, across] = [long * Math.cos(angle), short * Math.sin(angle)];
    const at = place(along * Math.sin(turn) + across * Math.cos(turn), along * Math.cos(turn) - across * Math.sin(turn));
    return [at.lat, at.lon];
  });
};
const ellipse = (rim: RimRing): AtollEllipse => atollEllipse(rim)!;

describe("atollEllipse", () => {
  it("has the outline's length, width and turn", () => {
    const found = ellipse(outline(70, 15, 30));
    expect(found.longKm).toBeCloseTo(70, 0);
    expect(found.shortKm).toBeCloseTo(15, 0);
    expect(Math.abs(found.east)).toBeCloseTo(0.5, 2);
    expect(found.lat).toBeCloseTo(LAT, 2);
    expect(found.lon).toBeCloseTo(73, 2);
  });

  it("is none for an outline with no area", () => {
    expect(atollEllipse([[5, 73], [6, 73], [5, 73], [5, 73]])).toBeNull();
  });
});

describe("pressureRoundEllipse", () => {
  it("is the textbook flow round a cylinder with a wake at a round atoll", () => {
    const round = ellipse(outline(20, 20));
    for (const turnDeg of [0, 35, 90, 140, 180]) {
      const turn = (turnDeg * Math.PI) / 180;
      // A current running north meets the south side: `turn` is from there.
      const heads = pressureRoundEllipse(round, place(20 * Math.sin(turn), -20 * Math.cos(turn)), 0, 0.5);
      expect(heads).toBeCloseTo(1 - 4 * Math.sin(turn) ** 2 + Math.cos(turn), 1);
    }
  });

  it("hardly presses on the sides of a long atoll a current runs along, and hard on one it runs across", () => {
    const long = ellipse(outline(70, 15));
    const swing = (east: number, north: number) => {
      const down = [-50, -25, 0, 25, 50].map((km) => pressureRoundEllipse(long, place(15 * Math.sqrt(1 - (km / 70) ** 2), km), east, north));
      return Math.max(...down) - Math.min(...down);
    };
    // Along it the wake's part is what is left; the water itself runs by at 1.2 times the current.
    expect(pressureRoundEllipse(long, place(15, 0), 0, 0.5)).toBeCloseTo(1 - (85 / 70) ** 2, 1);
    expect(swing(0, 0.5)).toBeLessThan(1.6);
    const across = pressureRoundEllipse(long, place(-15, 0), 0.5, 0) - pressureRoundEllipse(long, place(15, 0), 0.5, 0);
    expect(across).toBeCloseTo(2, 1);
  });

  it("presses nothing in still water", () => {
    expect(pressureRoundEllipse(ellipse(outline(20, 20)), place(20, 0), 0, 0)).toBe(0);
  });
});
