import { describe, expect, it } from "vitest";
import { buildSeaRaster, cellAt, KIND_LAND, rasterAt, velocityAt, type FlowRaster } from "./flow-raster";
import { FIELD_KNOTS, fieldInParts, openWater, waveTile } from "./flow-water";

const BOX = { south: 3.5, west: 73, north: 4.5, east: 74 };
const EAST = 0.5;
const NORTH = -2;
/** Open sea everywhere, running the same way. */
const sea = () =>
  buildSeaRaster(
    [[3.4, 72.9], [3.4, 74.1], [4.6, 72.9], [4.6, 74.1]].map(([lat, lon]) => ({ lat, lon, east: EAST, north: NORTH })),
  ) as FlowRaster;
const knots = (speed: Uint8Array, at: number) => ((speed[at] * 256 + speed[at + 1] - 32768) / 32767) * FIELD_KNOTS;

const waterField = (...asked: Parameters<typeof fieldInParts>) => fieldInParts(...asked)(Infinity)!;

describe("fieldInParts", () => {
  it("comes to the same field a row at a time as all at once", () => {
    const part = fieldInParts([sea()], BOX, 20, 10);
    let calls = 1;
    let field = part(-1);
    for (; !field; calls += 1) field = part(-1);
    expect(calls).toBe(10);
    expect(field).toEqual(waterField([sea()], BOX, 20, 10));
  });

  it("keeps each point's own speed and heading, north row first", () => {
    const raster = sea();
    const { speed, shore, columns, rows } = waterField([raster], BOX, 20, 10);
    expect([speed.length, shore.length]).toEqual([20 * 10 * 4, 20 * 10]);
    const velocity = [0, 0];
    for (const [column, row] of [[2, 1], [10, 5], [17, 8]]) {
      const lat = BOX.north - ((row + 0.5) / rows) * (BOX.north - BOX.south);
      const lon = BOX.west + ((column + 0.5) / columns) * (BOX.east - BOX.west);
      expect(velocityAt(raster, lat, lon, velocity)).toBe(true);
      const at = row * columns + column;
      expect(knots(speed, at * 4)).toBeCloseTo(velocity[0], 3);
      expect(knots(speed, at * 4 + 2)).toBeCloseTo(velocity[1], 3);
      expect(shore[at]).toBe(255);
    }
  });

  it("leaves land and unmapped water empty, with a soft shore beside it", () => {
    const raster = sea();
    // The west half is an island.
    raster.kind.forEach((_, cell) => {
      if (cell % raster.columns < raster.columns / 2) raster.kind[cell] = KIND_LAND;
    });
    const { speed, shore } = waterField([raster], BOX, 20, 10);
    const row = 5 * 20;
    expect([...speed.slice((row + 1) * 4, (row + 2) * 4)]).toEqual([0, 0, 0, 0]);
    // Water is never all zeros, even when still: that is how the shader tells it from land.
    raster.vEast.fill(0);
    raster.vNorth.fill(0);
    expect(waterField([raster], BOX, 20, 10).speed[(row + 18) * 4]).toBe(128);
    const across = [...shore.slice(row, row + 20)];
    expect([across[1], across[18]]).toEqual([0, 255]);
    expect(across.some((share) => share > 0 && share < 255)).toBe(true);
    expect([...across].sort((a, b) => a - b)).toEqual(across);
    const none = waterField([], BOX, 4, 4);
    expect([...none.speed, ...none.shore].every((byte) => byte === 0)).toBe(true);
  });

  it("holds the fastest water at the scale's end instead of wrapping round", () => {
    const raster = sea();
    raster.vEast.fill(9);
    raster.vNorth.fill(-9);
    const { speed } = waterField([raster], BOX, 4, 4);
    expect([knots(speed, 0), knots(speed, 2)]).toEqual([FIELD_KNOTS, -FIELD_KNOTS]);
  });
});

describe("rasterAt", () => {
  it("gives the first raster with water at the point, and none on land", () => {
    const land = sea();
    land.kind.fill(KIND_LAND);
    expect(cellAt(land, 4, 73.5)).toBeGreaterThanOrEqual(0);
    expect(rasterAt([sea()], 4, 73.5)).toBe(0);
    expect(rasterAt([land], 4, 73.5)).toBe(-1);
    expect(rasterAt([], 4, 73.5)).toBe(-1);
  });
});

describe("waveTile", () => {
  it("repeats without a seam and is the same each time", () => {
    const tile = waveTile();
    const side = Math.sqrt(tile.length / 4);
    expect(side).toBe(256);
    // The step over the edge is no bigger than the steps inside.
    const step = (from: number, to: number) => Math.abs(tile[from * 4 + 2] - tile[to * 4 + 2]);
    let inside = 0;
    let over = 0;
    for (let row = 0; row < side; row += 1) {
      over = Math.max(over, step(row * side + side - 1, row * side));
      for (let column = 1; column < side; column += 1) inside = Math.max(inside, step(row * side + column - 1, row * side + column));
    }
    expect(over).toBeGreaterThan(0);
    expect(over).toBeLessThanOrEqual(inside);
    expect(waveTile()).toEqual(tile);
  });
});

describe("openWater", () => {
  it("is null where the browser has no WebGL, so the strands carry on alone", () => {
    expect(openWater({ getContext: () => null } as unknown as HTMLCanvasElement, [], 22)).toBeNull();
    const refusing = { getContext: () => { throw new Error("no graphics"); } };
    expect(openWater(refusing as unknown as HTMLCanvasElement, [], 22)).toBeNull();
  });
});
