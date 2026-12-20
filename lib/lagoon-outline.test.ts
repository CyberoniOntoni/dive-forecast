import { beforeEach, describe, expect, it, vi } from "vitest";
import { bearingOnOwnAtoll, clearLagoonMemo, driftLenders, lagoonSources, outlineAtolls } from "./load-site";
import * as Marine from "./marine";
import { seawardKmFor } from "./seaward-floor";
import { crossesRim } from "./site-type";
import { readCatalog } from "./store";
import type { MarineHour } from "./types";

vi.mock("./marine", async () => {
  const actual = await vi.importActual<typeof import("./marine")>("./marine");
  return { ...actual, siteMarineHours: vi.fn(), fetchMarine: vi.fn() };
});

const series: MarineHour[] = Array.from({ length: 96 }, (_, i) => ({
  time: new Date(Date.UTC(2026, 11, 6, i)).toISOString().slice(0, 16),
  seaLevelM: 0.5 + 0.3 * Math.sin((2 * Math.PI * i) / 12.42),
  currentVelocityMs: 0.2,
  currentDirectionDeg: 250,
}));

describe("a lagoon two atolls share", () => {
  beforeEach(() => {
    clearLagoonMemo();
    const fetched = { ok: true as const, hours: series, fetchedAt: Date.now(), stale: false };
    vi.mocked(Marine.siteMarineHours).mockResolvedValue(fetched);
    vi.mocked(Marine.fetchMarine).mockResolvedValue(fetched);
    vi.spyOn(Marine, "marineSeriesStale").mockReturnValue(false);
  });

  // Unlike the per-atoll test in all-atolls-physics.test.ts, which takes its channel list from outlineAtolls, this
  // names both Ari atolls, so it fails if outlineAtolls stops pairing them.
  it("opens on every channel round the outline, whichever atoll it is filed under", async () => {
    const catalog = readCatalog();
    const north = catalog.atolls.find((atoll) => atoll.id === "north-ari")!;
    expect(outlineAtolls(north).map((atoll) => atoll.id).sort()).toEqual(["north-ari", "south-ari"]);
    const channelsOf = (atollId: string) =>
      catalog.sites.filter((site) => site.atollId === atollId && crossesRim(site, catalog.sites)).map((site) => site.id);
    const opened = new Set((await lagoonSources(north, catalog.sites, { wait: true })).flatMap((source) => source.siteIds ?? source.siteId ?? []));
    // Before, North Ari's lagoon sites saw only North Ari's channels, while the map's flow layer joined both.
    expect(channelsOf("south-ari").length).toBeGreaterThan(0);
    for (const id of [...channelsOf("north-ari"), ...channelsOf("south-ari")]) expect(opened.has(id)).toBe(true);
  });

  it("keeps an atoll with an outline of its own to its own channels", async () => {
    const catalog = readCatalog();
    const baa = catalog.atolls.find((atoll) => atoll.id === "baa")!;
    expect(outlineAtolls(baa)).toEqual([baa]);
    const opened = (await lagoonSources(baa, catalog.sites, { wait: true })).flatMap((source) => source.siteIds ?? source.siteId ?? []);
    const atollOf = new Map(catalog.sites.map((site) => [site.id, site.atollId]));
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.every((id) => atollOf.get(id) === "baa")).toBe(true);
  });
});

describe("drift shared across an outline two atolls share", () => {
  it("lends between channel sites either side of the line between North and South Ari", () => {
    const catalog = readCatalog();
    const south = catalog.atolls.find((atoll) => atoll.id === "south-ari")!;
    const moofushi = catalog.sites.find((site) => site.id === "moofushi-kandu")!;
    expect(moofushi.atollId).toBe("south-ari");
    // Its sample point as its own forecast places it: its rim-derived bearing and seaward distance.
    const owners = new Map(outlineAtolls(south).map((atoll) => [atoll.id, atoll]));
    const { deg } = bearingOnOwnAtoll(moofushi, catalog.sites, owners, south);
    const own = Marine.seawardPoint(moofushi.lat, moofushi.lon, deg, seawardKmFor(moofushi.id));
    const lenders = driftLenders(moofushi, catalog.sites, south, own).map((lender) => lender.pin.atollId);
    expect(lenders).toContain("north-ari");
  });
});
