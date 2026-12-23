import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearLagoonMemo, driftLenders, flowSite, lagoonSources, outlineAtolls, outlineChannels } from "./load-site";
import { readChannels } from "./channels";
import * as Marine from "./marine";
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
      catalog.sites.filter((site) => site.atollId === atollId && crossesRim(site, catalog.sites)).map((site) => flowSite(site, catalog.sites).id);
    const opened = new Set((await lagoonSources(north, catalog.sites, { wait: true })).flatMap((source) => source.siteId ?? []));
    // Before, North Ari's lagoon sites saw only North Ari's channels, while the map's flow layer joined both.
    expect(channelsOf("south-ari").length).toBeGreaterThan(0);
    for (const id of [...channelsOf("north-ari"), ...channelsOf("south-ari")]) expect(opened.has(id)).toBe(true);
  });

  it("keeps an atoll with an outline of its own to its own channels", async () => {
    const catalog = readCatalog();
    const baa = catalog.atolls.find((atoll) => atoll.id === "baa")!;
    expect(outlineAtolls(baa)).toEqual([baa]);
    const opened = (await lagoonSources(baa, catalog.sites, { wait: true })).flatMap((source) => source.siteId ?? []);
    const ofBaa = readChannels().filter((channel) => channel.atollIds.includes("baa"));
    expect(opened.length).toBeGreaterThan(0);
    // Each gap once, however many dive sites are in it.
    expect(opened.sort()).toEqual(ofBaa.map((channel) => channel.id).sort());
  });
});

describe("the channels of an outline two atolls share", () => {
  it("are the same whichever of North and South Ari asks, so drift is lent across the line between them", () => {
    const catalog = readCatalog();
    const [north, south] = ["north-ari", "south-ari"].map((id) => catalog.atolls.find((atoll) => atoll.id === id)!);
    const from = (atoll: typeof north) => outlineChannels(atoll, catalog.sites).map(({ site, deg }) => `${site.id} ${deg}`).sort();
    expect(from(north)).toEqual(from(south));
    // Moofushi Kandu's opening, filed under South Ari, borrows from one that holds a North Ari dive site.
    const moofushi = flowSite(catalog.sites.find((site) => site.id === "moofushi-kandu")!, catalog.sites);
    const own = outlineChannels(south, catalog.sites).find((item) => item.site.id === moofushi.id)!;
    const lenders = new Set(driftLenders(moofushi, catalog.sites, south, own.point).map((lender) => lender.site.id));
    const northern = catalog.sites.filter((site) => site.atollId === "north-ari" && crossesRim(site, catalog.sites));
    expect(northern.some((site) => lenders.has(flowSite(site, catalog.sites).id))).toBe(true);
  });
});
