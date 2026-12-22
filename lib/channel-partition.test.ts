import { describe, expect, it, vi } from "vitest";
import type { ReefOpening } from "./openings";

// Two running gaps on one outline (the east one 2.4 km wide) and a reef-flat sill west of them, built here so a rerun of
// atoll-openings or outline-gaps cannot change what these tests check.
const opening = (lon: number, reefFlatBridges = false, widthM = 400): ReefOpening => ({
  lat: 10,
  lon,
  widthM,
  wayId: "1",
  atollIds: ["test"],
  reefFlatBridges,
});
vi.mock("./openings", async () => {
  const actual = await vi.importActual<typeof import("./openings")>("./openings");
  return { ...actual, readOpenings: () => [opening(73), opening(73.03, false, 2400), opening(72.99, true)] };
});

const { channelGroup, sharedPushBearing } = await import("./load-site");

const pin = (lon: number, extra: { sourceUrl?: string } = {}) => ({ lat: 10, lon, atollId: "test", ...extra });
const lender = (p: ReturnType<typeof pin>, deg: number) => ({ pin: p as never, point: { lat: p.lat, lon: p.lon }, deg });

describe("channels split by reef gap", () => {
  // X in the west gap, Y in the east gap, S in neither, 1.0 km from X and 1.2 km from Y.
  const x = lender(pin(73), 0);
  const y = lender(pin(73.02), 4);
  const s = lender(pin(73.009), 8);

  it("gives every pin of a channel the same set, whichever asks and in whatever order", () => {
    for (const lenders of [[x, y], [y, x]]) expect(channelGroup(s.pin, s.deg, lenders)).toEqual(new Set([x.pin]));
    for (const lenders of [[y, s], [s, y]]) expect(channelGroup(x.pin, x.deg, lenders)).toEqual(new Set([s.pin]));
    // The east gap's pin is its own channel: the loose pin between went to the nearer gap, never to both.
    for (const lenders of [[x, s], [s, x]]) expect(channelGroup(y.pin, y.deg, lenders)).toEqual(new Set());
    const fromS = sharedPushBearing(s.pin, s.deg, [y, x]);
    expect(sharedPushBearing(x.pin, x.deg, [s, y])).toBeCloseTo(fromS, 9);
    expect(sharedPushBearing(x.pin, x.deg, [y, s])).toBeCloseTo(fromS, 9);
  });

  it("keeps a pin in a reef-flat sill its own channel, as the map gives it its own gate", () => {
    const sill = lender(pin(72.99), 0);
    expect(channelGroup(sill.pin, sill.deg, [x])).toEqual(new Set());
    expect(channelGroup(x.pin, x.deg, [sill])).toEqual(new Set());
  });

  it("puts a pin added in the app in its nearest catalog channel, never bridging two", () => {
    const app = pin(73.011, { sourceUrl: "user" });
    // 1.2 km from X and 1.0 km from Y, both within reach: Y's channel, and X stays out of it.
    expect(channelGroup(app, 6, [x, y])).toEqual(new Set([y.pin]));
    expect(channelGroup(app, 6, [y, x])).toEqual(new Set([y.pin]));
    expect(sharedPushBearing(app, 6, [x, y])).toBeCloseTo(sharedPushBearing(y.pin, y.deg, [x]), 9);
  });

  it("puts a pin added in the app in a gap with its own gap's catalog pins, before a nearer loose pin", () => {
    // P in the east gap; Q in it too, 2.0 km off; loose L 1.4 km off, which goes with X in the west gap.
    const app = pin(73.022, { sourceUrl: "user" });
    const q = lender(pin(73.04), 4);
    const loose = lender(pin(73.009), 2);
    expect(channelGroup(app, 4, [x, loose, q])).toEqual(new Set([q.pin]));
  });

  it("never puts a pin added in the app in a gap into another gap's channel through a loose pin", () => {
    // U in the west gap with no catalog pin of its own gap; loose L 1.0 km off goes with h in the east gap.
    const app = pin(73, { sourceUrl: "user" });
    const h = lender(pin(73.022), 4);
    const loose = lender(pin(73.009), 2);
    expect(channelGroup(app, 0, [loose, h])).toEqual(new Set());
  });
});
