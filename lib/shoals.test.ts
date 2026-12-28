import { describe, expect, it } from "vitest";
import { ringAreaM2 } from "./atlas-overlays";
import { allRims, pointInRing, rimEdgeKm } from "./rim";
import { parseShoals, readShoals } from "./shoals";

const RING = [
  [4, 73.5],
  [4.001, 73.5],
  [4.001, 73.501],
  [4, 73.5],
];

describe("parseShoals", () => {
  it("reads shoals with their kind and ring", () => {
    expect(parseShoals(JSON.stringify({ shoals: [{ kind: "reef", ring: RING }] }))).toEqual([{ kind: "reef", ring: RING }]);
    const withPool = { kind: "reef", ring: RING, pools: [RING] };
    expect(parseShoals(JSON.stringify({ shoals: [withPool] }))).toEqual([withPool]);
    expect(() => parseShoals(JSON.stringify({ shoals: [{ ...withPool, pools: [[1]] }] }))).toThrow(/shoal 0 pool/);
  });

  it("throws on a file of the wrong shape", () => {
    expect(() => parseShoals("{}")).toThrow(/not a list/);
    expect(() => parseShoals(JSON.stringify({ shoals: [{ kind: "sandbar", ring: RING }] }))).toThrow(/shoal 0 has no valid kind/);
    expect(() => parseShoals(JSON.stringify({ shoals: [{ kind: "shallow", ring: [...RING.slice(0, 3), [4, 73.6]] }] }))).toThrow(
      /not closed/,
    );
  });
});

describe("data/shoals.json", () => {
  it("keeps the Atlas's lagoon reefs beyond an imagery reef that touches the rim (South Ari, 3.73 N)", () => {
    const chain = readShoals().filter(({ ring }) => ring.some(([lat, lon]) => lat >= 3.732 && lat <= 3.737 && lon > 72.96 && lon < 72.975));
    expect(chain.filter(({ kind }) => kind === "reef").length).toBeGreaterThanOrEqual(4);
    expect(chain.some(({ kind }) => kind === "shallow")).toBe(true);
  });

  it("counts an imagery reef and the Atlas reef tops against it once, so the swell is cut once", () => {
    // 5.8391 N, 72.8991 E: a reef traced on imagery between two Atlas reef tops of 13 and 11 ha, which stay as the shoals.
    const there = readShoals().filter(({ kind, ring }) => kind === "reef" && pointInRing(5.8391, 72.89906, ring));
    expect(there).toEqual([]);
    // 3.7759 N, 72.8025 E: the traced reef is the larger one, so the little Atlas tops against it are not shoals as well.
    const big = readShoals().filter(({ kind, ring }) => kind === "reef" && ring.some(([lat, lon]) => Math.hypot(lat - 3.7759, lon - 72.8025) < 0.008));
    const outer = big.reduce((most, shoal) => (ringAreaM2(shoal.ring) > ringAreaM2(most.ring) ? shoal : most));
    expect(big.filter((shoal) => shoal !== outer && pointInRing(...shoal.ring[0], outer.ring))).toEqual([]);
  });

  it("was built from today's outlines: every shoal inside one, clear of its reef", () => {
    // `npm run shoals` leaves out what lies within 0.1 km of an outline. After an outline is redrawn, run it again.
    const rims = [...allRims().values()];
    const stale = readShoals().filter(({ ring: [[lat, lon]] }) => {
      const rim = rims.find((outline) => pointInRing(lat, lon, outline));
      return !rim || rimEdgeKm({ lat, lon }, rim) < 0.098;
    });
    expect(stale.map(({ ring }) => ring[0])).toEqual([]);
  });
});
