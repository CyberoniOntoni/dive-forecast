import { describe, expect, it } from "vitest";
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
    const pair = [{ kind: "reef", ring: RING }, { ...withPool, joined: [0] }];
    expect(parseShoals(JSON.stringify({ shoals: pair }))).toEqual(pair);
    expect(() => parseShoals(JSON.stringify({ shoals: [{ ...withPool, joined: [3] }] }))).toThrow(/shoal 0 joined/);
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

  it("joins an imagery reef to the Atlas reef tops against it, and keeps them all", () => {
    // 5.8391 N, 72.8991 E: a reef traced on imagery between two Atlas reef tops of 13 and 11 ha.
    const shoals = readShoals();
    const traced = shoals.find(({ joined, ring }) => joined && ring.some(([lat, lon]) => Math.hypot(lat - 5.8391, lon - 72.89906) < 0.003));
    expect(traced?.joined?.length).toBeGreaterThanOrEqual(2);
    expect(shoals.filter(({ joined }) => joined).every(({ joined }) => joined!.every((at) => shoals[at].kind === "reef"))).toBe(true);
    // 3.6865 N, 72.7687 E: an Atlas top beside a larger traced reef stays a shoal, so boats go round it.
    expect(shoals.some(({ kind, ring }) => kind === "reef" && ring.some(([lat, lon]) => Math.hypot(lat - 3.68651, lon - 72.76866) < 1e-4))).toBe(true);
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
