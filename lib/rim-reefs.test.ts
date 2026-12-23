import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeRing } from "./atlas-overlays";
import { pointInRing } from "./rim";
import { parseRimReefs, readRimReefs as readStoredReefs } from "./rim-reefs";

const RING = [7300000, 400000, 100, 0, 0, 100, -100, 0, 0, -100];

describe("parseRimReefs", () => {
  it("keeps each outline's shapes, outer ring then pools", () => {
    const { byWay, others } = parseRimReefs(JSON.stringify({ reefs: { "1": [[RING, RING]], "2": [] }, others: [[RING]] }));
    expect(byWay.get("1")).toEqual([[RING, RING]]);
    expect(byWay.get("2")).toEqual([]);
    expect(others).toEqual([[RING]]);
    expect(() => parseRimReefs(JSON.stringify({ reefs: {}, lagoon: { "1": [RING] } }))).toThrow(/shape 0/);
  });

  it("throws on anything else, so a corrupt file never passes for no reefs", () => {
    expect(() => parseRimReefs("{")).toThrow();
    expect(() => parseRimReefs(JSON.stringify({ reefs: [] }))).toThrow(/not a map/);
    expect(() => parseRimReefs(JSON.stringify({ reefs: { "1": {} } }))).toThrow(/not a list/);
    // A flat ring where a shape belongs (the file's older form), a short ring, an odd-length ring, a fraction.
    expect(() => parseRimReefs(JSON.stringify({ reefs: { "1": [RING] } }))).toThrow(/shape 0/);
    expect(() => parseRimReefs(JSON.stringify({ reefs: { "1": [[RING.slice(0, 6)]] } }))).toThrow(/shape 0/);
    expect(() => parseRimReefs(JSON.stringify({ reefs: { "1": [[RING.slice(0, 9)]] } }))).toThrow(/shape 0/);
    expect(() => parseRimReefs(JSON.stringify({ reefs: { "1": [[[...RING.slice(0, 9), 0.5]]] } }))).toThrow(/shape 0/);
    expect(() => parseRimReefs(JSON.stringify({ reefs: { "1": [[]] } }))).toThrow(/shape 0/);
    // A ring that does not come back to its first point.
    expect(() => parseRimReefs(JSON.stringify({ reefs: { "1": [[[...RING.slice(0, 8), 0, -99]]] } }))).toThrow(/shape 0/);
  });
});

describe("readRimReefs", () => {
  const cwd = process.cwd();
  let dir = "";
  afterEach(() => {
    process.chdir(cwd);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    vi.resetModules();
  });

  it("reads no reefs from a missing file, so the flow layer walls every outline as before", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "rim-reefs-"));
    process.chdir(dir);
    vi.resetModules();
    const { readRimReefs } = await import("./rim-reefs");
    expect(readRimReefs().size).toBe(0);
  });

  it("gives an outline's lagoon reefs as [lat, lon] rings, and keeps them out of the boat route's", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "rim-reefs-"));
    fs.mkdirSync(path.join(dir, "data"));
    fs.writeFileSync(path.join(dir, "data", "rim-reefs.json"), JSON.stringify({ reefs: { "1": [] }, lagoon: { "1": [[RING]] }, banks: { "2": [[RING]] } }));
    process.chdir(dir);
    vi.resetModules();
    const { readLagoonReefs, readReefBanks, readRouteReefs } = await import("./rim-reefs");
    const [ring] = readLagoonReefs("1");
    expect(ring).toHaveLength(5);
    expect(ring[0][0]).toBeCloseTo(4, 5);
    expect(ring[0][1]).toBeCloseTo(73, 5);
    expect(ring[4]).toEqual(ring[0]);
    expect(readLagoonReefs("2")).toEqual([]);
    expect(readReefBanks("2")).toEqual([[RING]]);
    expect(readReefBanks("1")).toEqual([]);
    expect(readRouteReefs()).toEqual([]);
  });
});

describe("data/rim-reefs.json", () => {
  it("walls the reef east of Maa Kandu to its outer crest, and leaves the channel beside it open", () => {
    const shapes = readStoredReefs().get("671807083")!;
    const onReef = (lat: number, lon: number) => shapes.some(([outer]) => pointInRing(lat, lon, decodeRing(outer)));
    // The pool behind the crest and the crest east of it, which the Atlas maps as reef slope.
    expect(onReef(-0.6045, 73.159)).toBe(true);
    expect(onReef(-0.6, 73.168)).toBe(true);
    expect(onReef(-0.60935, 73.15191)).toBe(false);
  });

  it("walls the reef on both sides of the channels by Fiyoaree and Maguhdhuvaa, not the channels", () => {
    const shapes = readStoredReefs().get("671807065")!;
    const onReef = (lat: number, lon: number) => shapes.some(([outer]) => pointInRing(lat, lon, decodeRing(outer)));
    // The patch reef on the tail south of Maguhdhuvaa, and the tail itself, which the Atlas maps mostly as slope.
    expect(onReef(0.2625, 73.3625)).toBe(true);
    expect(onReef(0.268, 73.3585)).toBe(true);
    for (const [lat, lon] of [[0.2155, 73.1475], [0.263, 73.3576], [0.263, 73.3662], [0.251, 73.3138], [0.2398, 73.2893]]) expect(onReef(lat, lon)).toBe(false);
  });
});
