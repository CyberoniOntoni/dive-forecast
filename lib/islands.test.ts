import { describe, expect, it } from "vitest";
import { isWooded, parseIslands } from "./islands";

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
