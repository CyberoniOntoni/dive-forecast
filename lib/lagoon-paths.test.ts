import { describe, expect, it } from "vitest";
import { outlineNormal, readChannels } from "./channels";
import { LAGOON_REF_DEPTH_M, lagoonVelocity } from "./lagoon-flow";
import { lagoonPulls, parseLagoonPaths } from "./lagoon-paths";
import { solveLagoonPaths } from "./lagoon-solve";
import { readOpenRim } from "./open-rim";
import { rimWayId } from "./rim";
import { readCatalog } from "./store";

const catalog = readCatalog();
const wayOf = new Map(catalog.atolls.filter((atoll) => atoll.rimSourceUrl).map((atoll) => [atoll.id, rimWayId(atoll)]));
const openingsOf = (wayId: string) => [...readChannels().filter((channel) => channel.wayId === wayId), ...readOpenRim(wayId)];
const chicken = catalog.sites.find((site) => site.id === "chicken-island-2")!;
const headingOf = ({ east, north }: { east: number; north: number }) => ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;

describe("data/lagoon-paths.json", () => {
  it("covers every catalog lagoon site where it stands and every opening of its outline (npm run lagoon-paths)", () => {
    for (const site of catalog.sites) {
      const wayId = wayOf.get(site.atollId);
      if (site.siteType !== "lagoon" || !wayId) continue;
      const openings = openingsOf(wayId);
      expect(lagoonPulls(site, wayId, openings), site.id).toHaveLength(openings.length);
    }
  });

  it("is what the map's own walls and balance give today (npm run lagoon-paths)", () => {
    // Rasdhoo, the quickest to solve: a change to the raster's walls, the reefs or the balance leaves the file behind.
    const sites = catalog.sites.filter((site) => site.siteType === "lagoon" && wayOf.get(site.atollId) === "671807083");
    const solved = solveLagoonPaths("671807083", sites)!;
    expect(sites.length).toBeGreaterThan(3);
    for (const site of sites) {
      const held = lagoonPulls(site, "671807083", openingsOf("671807083"))!.flatMap((pull) => [pull.east, pull.north]);
      solved.sites[site.id].pulls.forEach((value, index) => expect(held[index], site.id).toBeCloseTo(value, 3));
    }
  });

  it("leads the flood past Chicken Island along the channel beside Kandu Oiy Giri, not across it", () => {
    const wayId = wayOf.get(chicken.atollId)!;
    const near = readChannels()
      .filter((channel) => channel.wayId === wayId && Math.hypot(channel.lat - chicken.lat, channel.lon - chicken.lon) < 0.04)
      .filter((channel) => outlineNormal(channel) !== null);
    expect(near.length).toBeGreaterThan(0);
    const pulls = lagoonPulls(chicken, wayId, near)!;
    // The nearest mouth drives it. The water there runs about north-west on the flood (310° on the map).
    const strongest = pulls.reduce((a, b) => (Math.hypot(a.east, a.north) > Math.hypot(b.east, b.north) ? a : b));
    expect(Math.abs(headingOf(strongest) - 320)).toBeLessThan(25);
  });

  it("leaves a moved pin, a pin of the app's own and an opening it does not hold to the plain model", () => {
    const wayId = wayOf.get(chicken.atollId)!;
    const openings = openingsOf(wayId);
    expect(lagoonPulls({ ...chicken, lat: chicken.lat + 0.001 }, wayId, openings)).toBeNull();
    expect(lagoonPulls({ ...chicken, id: "user-1" }, wayId, openings)).toBeNull();
    expect(lagoonPulls(chicken, wayId, [...openings, { lat: 4.2, lon: 73.5 }])).toBeNull();
  });

  it("is refused when a site has no pull for one of its openings", () => {
    const site = { lat: 4, lon: 73, wayId: "1", pulls: [1, 2] };
    expect(() => parseLagoonPaths(JSON.stringify({ note: "", outlines: { 1: ["4.00000,73.00000", "4.10000,73.00000"] }, sites: { a: site } }))).toThrow(/a has no pull/);
  });
});

describe("lagoonVelocity with pulls", () => {
  it("adds up each opening's pull by its speed and its width of water", () => {
    const source = (q: number, weightKm: number) => ({ lat: 4, lon: 73.4, weightKm, flow: new Map([["t", q]]) });
    const u = lagoonVelocity({ lat: 4, lon: 73.5 }, [source(0.5, 2), source(-0.2, 1)], "t", undefined, [{ east: 0.3, north: 0 }, { east: 0, north: 0.5 }])!;
    expect(u.east).toBeCloseTo(0.3);
    expect(u.north).toBeCloseTo(-0.1);
    expect(LAGOON_REF_DEPTH_M).toBe(22);
  });
});
