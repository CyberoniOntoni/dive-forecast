import { beforeEach, describe, expect, it, vi } from "vitest";
import { readCatalog } from "./store";
import { clearLagoonMemo, drainsThroughChannels, driftLenders, loadSite, openingAreaM2, outlineChannels, reportTideForSite, rimCrossingHours } from "./load-site";
import { ringSamples } from "./atoll-ring";
import { rimForAtoll } from "./rim";
import * as Marine from "./marine";
import * as AtollRing from "./atoll-ring";
import { withHarmonicTide } from "./harmonic-tide";
import type { Atoll, MarineHour, Site } from "./types";

vi.mock("./atoll-ring", async () => {
  const actual = await vi.importActual<typeof import("./atoll-ring")>("./atoll-ring");
  return { ...actual, atollRingLevel: vi.fn(actual.atollRingLevel) };
});

vi.mock("./marine", async () => {
  const actual = await vi.importActual<typeof import("./marine")>("./marine");
  return { ...actual, siteMarineHours: vi.fn(), fetchMarine: vi.fn() };
});

// No outline for this atoll, so bearings come from the fallback heuristic and there is no ring level.
const atoll: Atoll = { id: "test-atoll", name: "Test", oceanLat: 4.6, oceanLon: 73.9, rimSourceUrl: "https://example.com/none" };
const corner = (id: string, lat: number, lon: number, extra: Partial<Site> = {}): Site => ({
  id,
  name: id,
  atollId: atoll.id,
  lat,
  lon,
  sourceUrl: "https://example.com/catalog",
  siteType: "corner",
  inwardBearingDeg: 220,
  ...extra,
});

const site = corner("prisca-like", 4.4834, 73.6943);
const catalogMate = corner("catalog-mate", 4.4888, 73.6885);
const userMate = corner("user-mate", 4.4888, 73.6885, { sourceUrl: "user", id: "user-mate" });
const farMate = corner("far-mate", 4.8, 73.69);

const series = (speed: number, directionDeg: number): MarineHour[] =>
  Array.from({ length: 96 }, (_, i) => {
    const wall = new Date(Date.UTC(2026, 10, 19, i)).toISOString().slice(0, 16);
    return {
      time: wall,
      seaLevelM: 0.5 + 0.3 * Math.sin((2 * Math.PI * i) / 12.42),
      currentVelocityMs: speed,
      currentDirectionDeg: directionDeg,
    };
  });

/** The own series has no current; any through-flow at the report hour has to come from a lender. */
async function throughflowWith(
  mates: Site[],
  lender: { ok: true; hours: MarineHour[]; fetchedAt: number; stale: boolean } | { ok: false; unavailable: true; pending?: true },
  ownFromFallback = false,
): Promise<number | null> {
  vi.mocked(Marine.siteMarineHours).mockResolvedValue({
    ok: true,
    hours: series(0, 0),
    fetchedAt: Date.now(),
    stale: false,
    ...(ownFromFallback ? { fromFallback: true as const } : {}),
  });
  vi.mocked(Marine.fetchMarine).mockResolvedValue(lender);
  const tide = await reportTideForSite(site, mates, atoll, series(0, 0)[48].time);
  return tide?.throughflowM ?? null;
}

describe("a channel site on its atoll's ocean point", () => {
  beforeEach(() => {
    vi.mocked(Marine.siteMarineHours).mockReset();
    vi.spyOn(Marine, "marineSeriesStale").mockReturnValue(false);
  });

  // The ring level, flat: the head is the feed's own tide less it.
  const ring = series(0, 0).map((hour) => ({ time: hour.time, levelM: 0.5 }));
  const headAt = async (hours: MarineHour[], fromFallback: boolean) => {
    vi.mocked(AtollRing.atollRingLevel).mockResolvedValue(ring);
    vi.mocked(Marine.siteMarineHours).mockResolvedValue({
      ok: true,
      hours,
      fetchedAt: Date.now(),
      stale: false,
      ...(fromFallback ? { fromFallback: true as const } : {}),
    });
    return (await reportTideForSite(site, [site], atoll, hours[48].time))?.headWindowM ?? null;
  };

  it("has no head when its tide is its own point's but the feed, which the head reads, is the ocean point's", async () => {
    const own = Marine.seawardPoint(site.lat, site.lon, 220);
    const tided = withHarmonicTide(own.lat, own.lon, series(0, 0));
    expect(await headAt(tided, false)).not.toBeNull();
    expect(await headAt(tided, true)).toBeNull();
    // Without the harmonic tide both are the ocean point's, and the head stays.
    expect(await headAt(series(0, 0), true)).not.toBeNull();
  });
});

describe("shared drift at a channel site", () => {
  beforeEach(() => {
    vi.mocked(Marine.siteMarineHours).mockReset();
    vi.mocked(Marine.fetchMarine).mockReset();
    vi.spyOn(Marine, "marineSeriesStale").mockReturnValue(false);
  });

  it("borrows from a catalog channel site nearby, never from a pin added in the app or one too far off", () => {
    expect(driftLenders(site, [site, catalogMate], atoll)).toHaveLength(1);
    expect(driftLenders(site, [site, userMate], atoll)).toHaveLength(0);
    expect(driftLenders(site, [site, farMate], atoll)).toHaveLength(0);
  });

  it("does not reuse lenders when the atoll's pins change but their count does not", () => {
    expect(driftLenders(site, [site, catalogMate], atoll)).toHaveLength(1);
    expect(driftLenders(site, [site, { ...catalogMate, siteType: "lagoon" }], atoll)).toHaveLength(0);
  });

  it("does not reuse lenders when only a pin's alongReef or flowFromSiteId changes", () => {
    const wall = { ...catalogMate, siteType: "outer-reef" as const };
    // A wall in the pass's funnel lends until it is marked alongReef; a corner lends until it follows the pass.
    const pass = corner("pass", 4.4895, 73.689, { siteType: "pass" });
    expect(driftLenders(site, [site, wall, pass], atoll)).toHaveLength(2);
    expect(driftLenders(site, [site, { ...wall, alongReef: true }, pass], atoll)).toHaveLength(1);
    expect(driftLenders(site, [site, catalogMate, pass], atoll)).toHaveLength(2);
    expect(driftLenders(site, [site, { ...catalogMate, flowFromSiteId: "pass" }, pass], atoll)).toHaveLength(1);
  });

  it("takes a fresh lender's drift into the through-flow", async () => {
    const inward = await throughflowWith([site, catalogMate], { ok: true, hours: series(0.3, 220), fetchedAt: Date.now(), stale: false });
    expect(inward).toBeGreaterThan(0.05);
  });

  it("leaves out a lender that is stale, failed or still pending", async () => {
    const stale = await throughflowWith([site, catalogMate], { ok: true, hours: series(0.3, 220), fetchedAt: 1, stale: true });
    const failed = await throughflowWith([site, catalogMate], { ok: false, unavailable: true });
    const pending = await throughflowWith([site, catalogMate], { ok: false, unavailable: true, pending: true });
    expect([stale, failed, pending]).toEqual([0, 0, 0]);
  });

  it("leaves out a lender whose newest hour is too old", async () => {
    vi.spyOn(Marine, "marineSeriesStale").mockImplementation((hours) => (hours[0] as MarineHour | undefined)?.currentVelocityMs === 0.3);
    const old = await throughflowWith([site, catalogMate], { ok: true, hours: series(0.3, 220), fetchedAt: Date.now(), stale: false });
    expect(old).toBe(0);
  });

  it("gets nothing from a pin added in the app", async () => {
    const user = await throughflowWith([site, userMate], { ok: true, hours: series(0.3, 220), fetchedAt: Date.now(), stale: false });
    expect(user).toBe(0);
  });

  it("waits for lenders as the caller does, so a report saves the forecast the page shows a moment later", async () => {
    await throughflowWith([site, catalogMate], { ok: true, hours: series(0.3, 220), fetchedAt: Date.now(), stale: false });
    const calls = vi.mocked(Marine.fetchMarine).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(([, , options]) => options?.wait !== false)).toBe(true);
  });

  it("does not wait for lenders when the caller does not (the map)", async () => {
    vi.mocked(Marine.siteMarineHours).mockResolvedValue({ ok: true, hours: series(0, 0), fetchedAt: Date.now(), stale: false });
    vi.mocked(Marine.fetchMarine).mockClear();
    vi.mocked(Marine.fetchMarine).mockResolvedValue({ ok: false, unavailable: true, pending: true });
    await loadSite(site, [site, catalogMate], atoll, [], { wait: false });
    const calls = vi.mocked(Marine.fetchMarine).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(([, , options]) => options?.wait === false)).toBe(true);
  });

  it("shares nothing when the site's own hours came from the atoll's ocean point", async () => {
    const borrowed = await throughflowWith(
      [site, catalogMate],
      { ok: true, hours: series(0.3, 220), fetchedAt: Date.now(), stale: false },
      true,
    );
    expect(borrowed).toBe(0);
  });

  it("cuts on the distance between the channels, at 12 km", () => {
    const at = (id: string, km: number) => corner(id, site.lat + km / 110.57, site.lon, { inwardBearingDeg: 220 });
    expect(driftLenders(site, [site, at("inside", 11.8)], atoll)).toHaveLength(1);
    expect(driftLenders(site, [site, at("outside", 12.2)], atoll)).toHaveLength(0);
  });

  it("gives a lagoon site's channel openings the same shared drift", async () => {
    // A real outline (North Malé), so the lagoon model runs; every point but the lender's has a calm sea.
    const northMale: Atoll = { ...atoll, id: "north-male", rimSourceUrl: "https://www.openstreetmap.org/way/671807044", oceanLat: 4.45451, oceanLon: 73.7604 };
    const lagoon: Site = { ...site, id: "lagoon-site", atollId: northMale.id, siteType: "lagoon", lat: 4.40, lon: 73.55, inwardBearingDeg: undefined };
    const mates = [lagoon];
    // One of the outline's own channels: its current reaches the others only as lent drift, since each one's own series
    // is calm.
    const lenderPoint = outlineChannels(northMale, mates)[0].point;
    const isLender = (lat: number, lon: number) =>
      Math.abs(lat - lenderPoint.lat) < 1e-9 && Math.abs(lon - lenderPoint.lon) < 1e-9;
    const run = async (lenderStale: boolean) => {
      clearLagoonMemo();
      vi.mocked(Marine.siteMarineHours).mockResolvedValue({ ok: true, hours: series(0, 0), fetchedAt: Date.now(), stale: false });
      vi.mocked(Marine.fetchMarine).mockImplementation(async (lat, lon) =>
        isLender(lat, lon)
          ? { ok: true, hours: series(1.5, 220), fetchedAt: Date.now(), stale: lenderStale }
          : { ok: true, hours: series(0, 0), fetchedAt: Date.now(), stale: false },
      );
      return loadSite(lagoon, mates, northMale, []);
    };
    const shared = await run(false);
    const unshared = await run(true);
    expect(shared.forecastRoute).toBe("lagoon");
    expect(unshared.forecastRoute).toBe("lagoon");
    expect(JSON.stringify(shared.hours)).not.toBe(JSON.stringify(unshared.hours));
    clearLagoonMemo();
  });
});

describe("a small lagoon", () => {
  beforeEach(() => {
    vi.mocked(Marine.siteMarineHours).mockReset();
    vi.mocked(Marine.fetchMarine).mockReset();
    vi.spyOn(Marine, "marineSeriesStale").mockReturnValue(false);
  });

  it("is Rasdhoo, Gaafaru, Goidhoo and Addu, and Fuvahmulah, which has no channels, not the big atolls nor a flow-only outline", () => {
    const small = readCatalog().atolls.filter(drainsThroughChannels).map((item) => item.id).sort();
    const fuvahmulah = readCatalog().atolls.find((item) => item.id === "fuvahmulah")!;
    expect(outlineChannels(fuvahmulah, readCatalog().sites)).toEqual([]);
    expect(small).toEqual(["addu", "fuvahmulah", "gaafaru", "goidhoo", "rasdhoo"]);
  });

  it("pushes no water in on balance: under one current some of Rasdhoo's channels run in on it and others out", async () => {
    const rasdhoo = readCatalog().atolls.find((item) => item.id === "rasdhoo")!;
    const { sites } = readCatalog();
    const current = { ok: true as const, hours: series(0.3, 290), fetchedAt: Date.now(), stale: false };
    vi.mocked(Marine.siteMarineHours).mockResolvedValue(current);
    vi.mocked(Marine.fetchMarine).mockResolvedValue(current);
    const channels = outlineChannels(rasdhoo, sites);
    const pushes = await Promise.all(
      channels.map(async (channel) => (await reportTideForSite(channel.site, sites, rasdhoo, series(0, 0)[48].time))!.throughflowM!),
    );
    expect(Math.min(...pushes)).toBeLessThan(-0.005);
    expect(Math.max(...pushes)).toBeGreaterThan(0.005);
  });

  it("says its forecast is old where the other channels' series it is balanced against are", async () => {
    const { atolls, sites } = readCatalog();
    const rasdhoo = atolls.find((item) => item.id === "rasdhoo")!;
    const [{ site: channel }] = outlineChannels(rasdhoo, sites);
    const fresh = { ok: true as const, hours: series(0.6, 255), fetchedAt: Date.now(), stale: false };
    vi.mocked(Marine.siteMarineHours).mockResolvedValue(fresh);
    for (const stale of [false, true]) {
      const fetchedAt = fresh.fetchedAt - (stale ? 40 : 1) * 60 * 60 * 1000;
      vi.mocked(Marine.fetchMarine).mockResolvedValue({ ...fresh, stale, fetchedAt });
      // With the old series' age, not its own.
      expect(await loadSite(channel, sites, rasdhoo, [])).toMatchObject({ stale, fetchedAt: stale ? fetchedAt : fresh.fetchedAt });
    }
  });

  /** The pushes at Rasdhoo's channels, every series the same; `failed` are those with none at their own point. */
  const rasdhooPushes = async (lender: Partial<Extract<Marine.MarineFetch, { ok: true }>>, failed: (id: string) => boolean = () => false) => {
    const { atolls, sites } = readCatalog();
    const rasdhoo = atolls.find((item) => item.id === "rasdhoo")!;
    const current = { ok: true as const, hours: series(0.3, 290), fetchedAt: Date.now(), stale: false };
    vi.mocked(Marine.fetchMarine).mockResolvedValue({ ...current, ...lender });
    const pushes: number[] = [];
    for (const { site: channel } of outlineChannels(rasdhoo, sites)) {
      vi.mocked(Marine.siteMarineHours).mockResolvedValue({ ...current, ...lender, ...(failed(channel.id) ? { fromFallback: true as const } : {}) });
      pushes.push((await reportTideForSite(channel, sites, rasdhoo, series(0, 0)[48].time))!.throughflowM!);
    }
    return pushes;
  };

  /** The pushes times the openings, over the size of them all: what the current drives in on balance, m/h. */
  const net = (pushes: readonly number[]) => {
    const { atolls, sites } = readCatalog();
    const areas = outlineChannels(atolls.find((item) => item.id === "rasdhoo")!, sites).map(openingAreaM2);
    return pushes.reduce((sum, push, index) => sum + push * areas[index], 0) / areas.reduce((sum, area) => sum + area, 0);
  };

  it("lets nothing in on balance, also when a model run is missed and every series is stale", async () => {
    const fresh = await rasdhooPushes({});
    expect(net(fresh)).toBeCloseTo(0, 6);
    expect(await rasdhooPushes({ stale: true })).toEqual(fresh);
  });

  it("keeps the balance when one channel's series is too old to last the week, whose current no channel then reads", async () => {
    const { atolls, sites } = readCatalog();
    const rasdhoo = atolls.find((item) => item.id === "rasdhoo")!;
    const channels = outlineChannels(rasdhoo, sites);
    const fresh = { ok: true as const, hours: series(0.3, 290), fetchedAt: Date.now(), stale: false };
    const at = (deg: number) => ({ ...fresh, stale: true, hours: series(0.3, deg).slice(0, -72) });
    const run = async (deg: number) => {
      vi.mocked(Marine.fetchMarine).mockImplementation(async (lat, lon) =>
        lat === channels[1].point.lat && lon === channels[1].point.lon ? at(deg) : fresh,
      );
      const pushes: number[] = [];
      for (const channel of channels) {
        vi.mocked(Marine.siteMarineHours).mockResolvedValue(channel === channels[1] ? at(deg) : fresh);
        pushes.push((await reportTideForSite(channel.site, sites, rasdhoo, series(0, 0)[12].time))!.throughflowM!);
      }
      return pushes;
    };
    const pushes = await run(60);
    expect(pushes.every((push) => typeof push === "number")).toBe(true);
    expect(net(pushes)).toBeCloseTo(0, 6);
    expect(await run(290)).toEqual(pushes);
  });

  it("keeps the balance, and says it is old, when one small channel's series comes back first after an outage", async () => {
    const { atolls, sites } = readCatalog();
    const goidhoo = atolls.find((item) => item.id === "goidhoo")!;
    const channels = outlineChannels(goidhoo, sites);
    const smallest = channels.reduce((a, b) => (openingAreaM2(b) < openingAreaM2(a) ? b : a));
    const fresh = { ok: true as const, hours: series(0.3, 290), fetchedAt: Date.now(), stale: false };
    const old = { ...fresh, hours: fresh.hours.slice(0, -72), fetchedAt: fresh.fetchedAt - 72 * 60 * 60 * 1000, stale: true };
    const isBack = (channel: (typeof channels)[number]) => channel === smallest;
    vi.mocked(Marine.fetchMarine).mockImplementation(async (lat, lon) => (lat === smallest.point.lat && lon === smallest.point.lon ? fresh : old));
    let sum = 0;
    for (const channel of channels) {
      vi.mocked(Marine.siteMarineHours).mockResolvedValue(isBack(channel) ? fresh : old);
      sum += openingAreaM2(channel) * (await reportTideForSite(channel.site, sites, goidhoo, series(0, 0)[12].time))!.throughflowM!;
    }
    expect(sum / channels.reduce((total, channel) => total + openingAreaM2(channel), 0)).toBeCloseTo(0, 6);
    vi.mocked(Marine.siteMarineHours).mockResolvedValue(fresh);
    expect(await loadSite(smallest.site, sites, goidhoo, [])).toMatchObject({ stale: true, fetchedAt: old.fetchedAt });
    // No jump either where the old series have run out, the current being steady all week.
    const pushAt = async (hour: number) => (await reportTideForSite(smallest.site, sites, goidhoo, series(0, 0)[hour].time))!.throughflowM!;
    expect(await pushAt(series(0, 0).length - 8)).toBeCloseTo(await pushAt(12), 6);
  });

  it("sizes an opening nobody measured by a typical depth, not as deep as a pass gets", () => {
    const { atolls, sites } = readCatalog();
    const opening = outlineChannels(atolls.find((item) => item.id === "rasdhoo")!, sites).find(({ channel }) => channel && channel.depthM == null)!;
    expect(openingAreaM2(opening)).toBe(opening.channel!.widthM * 26);
  });

  it("gives a channel with no series of its own its neighbours' push, less the mean", async () => {
    const pushes = await rasdhooPushes({}, () => true);
    expect(Math.min(...pushes)).toBeLessThan(-0.005);
    expect(Math.max(...pushes)).toBeGreaterThan(0.005);
  });

  it("draws the open rim beside a channel crossed the channel's way, less the same mean", async () => {
    const { atolls, sites } = readCatalog();
    const rasdhoo = atolls.find((item) => item.id === "rasdhoo")!;
    const hours = series(0.3, 290);
    vi.mocked(Marine.fetchMarine).mockResolvedValue({ ok: true, hours, fetchedAt: Date.now(), stale: false });
    const samples = ringSamples(rimForAtoll(rasdhoo)!);
    const crossing = await rimCrossingHours({ level: [], samples, series: samples.map(() => hours) }, rasdhoo, sites, {});
    const push = (list: MarineHour[], deg: number) => list[48].currentVelocityMs! * Math.cos(((list[48].currentDirectionDeg! - deg) * Math.PI) / 180);
    const less = samples.map((sample, index) => push(hours, sample.pushDeg) - push(crossing[index]!, sample.pushDeg));
    expect(Math.abs(less[0])).toBeGreaterThan(0.05);
    for (const item of less) expect(item).toBeCloseTo(less[0], 6);
  });
});
