import { beforeEach, describe, expect, it, vi } from "vitest";
import { flowField } from "./flow-field";
import { clearLagoonMemo, flowSite, lagoonSources, outlineAtolls } from "./load-site";
import * as Marine from "./marine";
import { rimForAtoll } from "./rim";
import { crossesRim } from "./site-type";
import { readCatalog } from "./store";
import type { MarineHour } from "./types";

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
    "%s: its lagoon takes in no more than it lets out over a day, and opens on every channel round its outline",
    async (_, atoll) => {
      const sources = await lagoonSources(atoll, catalog.sites, { wait: true });
      expect(sources.length).toBeGreaterThan(0);
      const exchange = times.map((time) => sources.reduce((sum, source) => sum + (source.flow.get(time) ?? 0) * source.weightKm, 0));
      for (const source of sources) for (const value of source.flow.values()) expect(Number.isFinite(value)).toBe(true);
      // Over the 25 hours round the middle of the week the net exchange is gone, to well within the tide's own swing.
      const mid = exchange.slice(36, 61);
      const mean = mid.reduce((sum, value) => sum + value, 0) / mid.length;
      const swing = Math.sqrt(mid.reduce((sum, value) => sum + (value - mean) ** 2, 0) / mid.length);
      expect(Math.abs(mean)).toBeLessThanOrEqual(0.05 * Math.max(swing, 1e-6));
      const owners = new Set(outlineAtolls(atoll).map((owner) => owner.id));
      const channels = catalog.sites.filter((site) => owners.has(site.atollId) && crossesRim(site, catalog.sites)).map((site) => flowSite(site, catalog.sites).id);
      const opened = new Set(sources.flatMap((source) => source.siteId ?? []));
      for (const id of channels) expect(opened.has(id)).toBe(true);
    },
  );

  it("draws every outline on the map's flow field, each gap with a heading and a speed", async () => {
    const field = await flowField(times[48], { wait: true });
    expect(field.missing).toBe(0);
    const outlines = new Set(outlined.map((atoll) => atoll.rimSourceUrl));
    expect(field.atolls.length).toBe(outlines.size);
    for (const atoll of field.atolls) {
      expect(atoll.lagoon).not.toBeNull();
      for (const gap of atoll.gaps ?? []) {
        expect(gap.headingDeg).toBeGreaterThanOrEqual(0);
        expect(gap.headingDeg).toBeLessThan(360);
        expect(Number.isFinite(gap.knots)).toBe(true);
      }
    }
  }, 60_000);
});
