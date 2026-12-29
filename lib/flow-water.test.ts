import { describe, expect, it } from "vitest";
import { buildSeaRaster, cellAt, KIND_LAND, rasterAt, velocityAt, type FlowRaster } from "./flow-raster";
import { FIELD_KNOTS, openWater, waterField } from "./flow-water";

const BOX = { south: 3.5, west: 73, north: 4.5, east: 74 };
const EAST = 0.5;
const NORTH = -2;
/** Open sea everywhere, running the same way. */
const sea = () =>
  buildSeaRaster(
    [[3.4, 72.9], [3.4, 74.1], [4.6, 72.9], [4.6, 74.1]].map(([lat, lon]) => ({ lat, lon, east: EAST, north: NORTH })),
  ) as FlowRaster;
const knots = (byte: number) => Math.sign(byte - 128) * ((byte - 128) / 127) ** 2 * FIELD_KNOTS;

describe("waterField", () => {
  it("keeps each point's own speed and heading, north row first", () => {
    const raster = sea();
    const { bytes, columns, rows } = waterField([raster], BOX, 20, 10);
    expect(bytes).toHaveLength(20 * 10 * 4);
    const velocity = [0, 0];
    for (const [column, row] of [[2, 1], [10, 5], [17, 8]]) {
      const lat = BOX.north - ((row + 0.5) / rows) * (BOX.north - BOX.south);
      const lon = BOX.west + ((column + 0.5) / columns) * (BOX.east - BOX.west);
      expect(velocityAt(raster, lat, lon, velocity)).toBe(true);
      const at = (row * columns + column) * 4;
      expect(knots(bytes[at])).toBeCloseTo(velocity[0], 1);
      expect(knots(bytes[at + 1])).toBeCloseTo(velocity[1], 1);
      expect(bytes[at + 1]).toBeLessThan(128);
      expect(bytes[at + 2]).toBe(255);
    }
  });

  it("leaves land and unmapped water empty, with a soft shore beside it", () => {
    const raster = sea();
    // The west half is an island.
    raster.kind.forEach((_, cell) => {
      if (cell % raster.columns < raster.columns / 2) raster.kind[cell] = KIND_LAND;
    });
    const { bytes } = waterField([raster], BOX, 20, 10);
    const texel = (column: number) => [...bytes.slice((5 * 20 + column) * 4, (5 * 20 + column) * 4 + 4)];
    expect(texel(1)).toEqual([128, 128, 0, 0]);
    expect(texel(18)[3]).toBe(255);
    const shore = Array.from({ length: 20 }, (_, column) => texel(column)[3]);
    expect(shore.some((share) => share > 0 && share < 255)).toBe(true);
    expect([...shore].sort((a, b) => a - b)).toEqual(shore);
    expect(waterField([], BOX, 4, 4).bytes.every((byte, at) => byte === (at % 4 < 2 ? 128 : 0))).toBe(true);
  });

  it("holds the fastest water at the scale's end instead of wrapping round", () => {
    const raster = sea();
    raster.vEast.fill(9);
    raster.vNorth.fill(-9);
    const { bytes } = waterField([raster], BOX, 4, 4);
    expect([bytes[0], bytes[1]]).toEqual([255, 1]);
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

describe("openWater", () => {
  it("is null where the browser has no WebGL, so the strands carry on alone", () => {
    expect(openWater({ getContext: () => null } as unknown as HTMLCanvasElement, [], 22)).toBeNull();
    const refusing = { getContext: () => { throw new Error("no graphics"); } };
    expect(openWater(refusing as unknown as HTMLCanvasElement, [], 22)).toBeNull();
  });
});
