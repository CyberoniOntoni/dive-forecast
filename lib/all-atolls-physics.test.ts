import { beforeEach, describe, expect, it, vi } from "vitest";
import { flowField } from "./flow-field";
import { clearRingMemo } from "./atoll-ring";
import { clearLagoonMemo, flowSite, lagoonOf, loadSite, outlineAtolls, reportTideForSite } from "./load-site";
import { LAGOON_REF_DEPTH_M } from "./lagoon-flow";
import * as Marine from "./marine";
import { rimAreaKm2, rimForAtoll } from "./rim";
import { crossesRim } from "./site-type";
import { readCatalog } from "./store";
import type { MarineHour } from "./types";
import { fetchWind } from "./wind";

vi.mock("./wind", () => ({ fetchWind: vi.fn(async () => ({ ok: false, unavailable: true })) }));

vi.mock("./marine", async () => {
  const actual = await vi.importActual<typeof import("./marine")>("./marine");
  return { ...actual, siteMarineHours: vi.fn(), fetchMarine: vi.fn() };
});

const HOURS = 96;
const times = Array.from({ length: HOURS }, (_, i) => new Date(Date.UTC(2026, 11, 6, i)).toISOString().slice(0, 16));

/**
 * A NE-monsoon week everywhere: a 0.9 m spring tide and a steady 0.6 m/s westward drift, the first week of Dec 2026.
 * Every point gets the same series, so the east rims push in and the west rims push out by their bearing alone.
 */
const monsoon: MarineHour[] = times.map((time, i) => ({
  time,
  seaLevelM: 0.45 * Math.sin((2 * Math.PI * i) / 12.42),
  currentVelocityMs: 0.6,
  currentDirectionDeg: 255,
}));

describe("the physics fixes hold on every atoll in the catalog", () => {
  beforeEach(() => {
    clearLagoonMemo();
    const fetched = { ok: true as const, hours: monsoon, fetchedAt: Date.now(), stale: false };
    vi.mocked(Marine.siteMarineHours).mockResolvedValue(fetched);
    vi.mocked(Marine.fetchMarine).mockResolvedValue(fetched);
    vi.spyOn(Marine, "marineSeriesStale").mockReturnValue(false);
  });

  const catalog = readCatalog();
  const outlined = catalog.atolls.filter((atoll) => rimForAtoll(atoll));

  it("covers every atoll with an outline, the flow-only northern outlines included", () => {
    expect(outlined.length).toBeGreaterThanOrEqual(24);
    expect(outlined.filter((atoll) => atoll.flowOnly).length).toBeGreaterThanOrEqual(4);
  });

  it.each(outlined.map((atoll) => [atoll.id, atoll] as const))(
    "%s: what comes in less what leaves is what the tide lifts the lagoon by, every hour, and it opens on every channel round its outline",
    async (_, atoll) => {
      const { basin, sources } = await lagoonOf(atoll, catalog.sites, { wait: true });
      // Four islands on their own outline have no way in: their middle stands still.
      if (["alifushi", "fuvahmulah", "kaashidhoo", "thoddoo"].includes(atoll.id)) {
        expect(sources).toEqual([]);
        return;
      }
      const lagoonM2 = rimAreaKm2(rimForAtoll(atoll)!) * 1e6;
      let both = 0;
      const solved = [...basin!.riseMh.keys()];
      expect(solved.length).toBeGreaterThan(48);
      for (const time of solved) {
        const speeds = sources.map((source) => source.flow.get(time)!);
        // A source's weight is its section over the lagoon's reference depth, km.
        const inflow = sources.reduce((sum, source, index) => sum + source.weightKm * 1000 * LAGOON_REF_DEPTH_M * speeds[index], 0);
        expect((inflow * 3600) / lagoonM2).toBeCloseTo(basin!.riseMh.get(time)!, 5);
        for (const speed of speeds) expect(Math.abs(speed)).toBeLessThan(3);
        if (speeds.some((speed) => speed > 0.05) && speeds.some((speed) => speed < -0.05)) both += 1;
      }
      // A steady 0.6 m/s across it goes in on one side and out on the other for hours a day, unless one opening is all it has.
      if (sources.length > 3) expect(both).toBeGreaterThan(solved.length / 4);
      const owners = new Set(outlineAtolls(atoll).map((owner) => owner.id));
      const channels = catalog.sites.filter((site) => owners.has(site.atollId) && crossesRim(site, catalog.sites)).map((site) => flowSite(site, catalog.sites).id);
      const opened = new Set(sources.flatMap((source) => source.siteId ?? []));
      for (const id of channels) expect(opened.has(id)).toBe(true);
    },
  );

  it("solves a lagoon again, and marks what is made from it for another try, until its wind is in", async () => {
    const atoll = catalog.atolls.find(({ id }) => id === "north-male")!;
    const ask = async () => {
      const reads = Marine.newSeriesReads();
      const { sources } = await lagoonOf(atoll, catalog.sites, { wait: false, reads });
      return { incomplete: reads.incomplete, speeds: sources.map(({ flow }) => flow.get(times[48])!) };
    };
    vi.mocked(fetchWind).mockResolvedValueOnce({ ok: false, unavailable: true, pending: true });
    const without = await ask();
    expect(without.incomplete).toBe(true);
    const wind = times.map((time) => ({ time, speedMs: 10, fromDeg: 45 }));
    vi.mocked(fetchWind).mockResolvedValueOnce({ ok: true, hours: wind, fetchedAt: Date.now(), stale: false });
    const blown = await ask();
    expect(blown.incomplete).toBe(false);
    expect(blown.speeds).not.toEqual(without.speeds);
  });

  it("says a channel's forecast is old when most of the series its lagoon is solved from are, though its own is not", async () => {
    const atoll = catalog.atolls.find(({ id }) => id === "north-male")!;
    const channel = catalog.sites.find((site) => site.atollId === atoll.id && crossesRim(site, catalog.sites))!;
    for (const stale of [false, true]) {
      clearLagoonMemo();
      clearRingMemo();
      const fetchedAt = stale ? 1 : Date.now();
      vi.mocked(Marine.fetchMarine).mockImplementation(async (_lat, _lon, options) => {
        Marine.addSeriesReads(options?.reads, { oldest: fetchedAt, incomplete: false });
        return { ok: true, hours: monsoon, fetchedAt, stale };
      });
      const shown = await loadSite(channel, catalog.sites, atoll, []);
      expect([shown.stale, shown.fetchedAt === 1]).toEqual([stale, stale]);
    }
    clearRingMemo();
  });

  it("saves a report at an hour the lagoon is not solved for as the channel by itself, never its bare tide as a solved speed", async () => {
    const atoll = catalog.atolls.find(({ id }) => id === "north-male")!;
    const channel = catalog.sites.find((site) => site.atollId === atoll.id && crossesRim(site, catalog.sites))!;
    clearLagoonMemo();
    clearRingMemo();
    // Only the channel's own series still starts a day earlier. With the harmonic tide, as every fetched series.
    const hours = monsoon.map((hour) => ({ ...hour, tideM: hour.seaLevelM! }));
    const fetched = { ok: true as const, fetchedAt: Date.now(), stale: false };
    vi.mocked(Marine.siteMarineHours).mockResolvedValue({ ...fetched, hours });
    vi.mocked(Marine.fetchMarine).mockResolvedValue({ ...fetched, hours: hours.slice(24) });
    const early = (await reportTideForSite(channel, catalog.sites, atoll, times[14]))!;
    expect(early.solvedFlow).toBeUndefined();
    expect(early.throughflowM).not.toBe(0);
    // So the long past window, which has the speeds, is read for it.
    expect(early.windowKnown).toBe(false);
    const later = (await reportTideForSite(channel, catalog.sites, atoll, times[60]))!;
    expect(later.solvedFlow).toBe(true);
    clearRingMemo();
  });

  it("draws every outline on the map's flow field, each gap with a heading and a speed", async () => {
    const field = await flowField(times[48], { wait: true });
    expect(field.missing).toBe(0);
    const outlines = new Set(outlined.map((atoll) => atoll.rimSourceUrl));
    expect(field.atolls.length).toBe(outlines.size);
    for (const atoll of field.atolls) {
      expect(atoll.lagoon != null).toBe((atoll.gaps ?? []).length > 0);
      for (const gap of atoll.gaps ?? []) {
        expect(gap.headingDeg).toBeGreaterThanOrEqual(0);
        expect(gap.headingDeg).toBeLessThan(360);
        expect(Number.isFinite(gap.knots)).toBe(true);
      }
    }
  }, 60_000);
});
