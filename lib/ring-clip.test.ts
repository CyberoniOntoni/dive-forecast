import { describe, expect, it } from "vitest";
import { clipRing } from "./ring-clip";

const BOX = { south: 0, west: 0, north: 10, east: 10 };
const area = (ring: readonly (readonly [number, number])[]) =>
  Math.abs(ring.slice(1).reduce((sum, [y, x], index) => sum + ring[index][1] * y - x * ring[index][0], 0) / 2);

describe("clipRing", () => {
  it("keeps a shape inside, drops one outside and gives a box inside a shape", () => {
    const inside = [[2, 2], [2, 4], [4, 4], [4, 2], [2, 2]] as [number, number][];
    expect(clipRing(inside, BOX)).toEqual([inside]);
    expect(clipRing(inside.map(([lat, lon]) => [lat + 20, lon] as const), BOX)).toEqual([]);
    const [whole] = clipRing([[-5, -5], [-5, 15], [15, 15], [15, -5], [-5, -5]], BOX);
    expect(area(whole)).toBeCloseTo(100, 2);
  });

  it("splits a shape that leaves the box and comes back, with no edge between the two parts", () => {
    // A C open to the west: two arms reach into the box from its back, east of the box. Either way round.
    const shape = [[1, 5], [3, 5], [3, 12], [7, 12], [7, 5], [9, 5], [9, 14], [1, 14], [1, 5]] as [number, number][];
    for (const ring of [shape, [...shape].reverse()]) {
      const parts = clipRing(ring, BOX);
      expect(parts).toHaveLength(2);
      for (const part of parts) {
        expect(part[0]).toEqual(part[part.length - 1]);
        expect(area(part)).toBeCloseTo(10, 2);
        const lats = part.map(([lat]) => lat);
        expect(Math.max(...lats) - Math.min(...lats)).toBeCloseTo(2, 5);
      }
    }
  });
});
