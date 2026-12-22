import { beforeEach, describe, expect, it, vi } from "vitest";
import { channelGroup, clearLagoonMemo, driftLenders, driftShares, loadSite, pushedOnSharedBearing, reportTideForSite, sharedPushBearing } from "./load-site";
import { distanceKm } from "./geometry";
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

  const own = Marine.seawardPoint(site.lat, site.lon, 220);

  it("borrows from a catalog channel site nearby, never from a pin added in the app or one too far off", () => {
    expect(driftLenders(site, [site, catalogMate], atoll, own)).toHaveLength(1);
    expect(driftLenders(site, [site, userMate], atoll, own)).toHaveLength(0);
    expect(driftLenders(site, [site, farMate], atoll, own)).toHaveLength(0);
  });

  it("does not reuse lenders when the atoll's pins change but their count does not", () => {
    expect(driftLenders(site, [site, catalogMate], atoll, own)).toHaveLength(1);
    expect(driftLenders(site, [site, { ...catalogMate, siteType: "lagoon" }], atoll, own)).toHaveLength(0);
  });

  it("does not reuse lenders when only a pin's alongReef or flowFromSiteId changes", () => {
    const wall = { ...catalogMate, siteType: "outer-reef" as const };
    // A wall in the pass's funnel lends until it is marked alongReef; a corner lends until it follows the pass.
    const pass = corner("pass", 4.4895, 73.689, { siteType: "pass" });
    expect(driftLenders(site, [site, wall, pass], atoll, own)).toHaveLength(2);
    expect(driftLenders(site, [site, { ...wall, alongReef: true }, pass], atoll, own)).toHaveLength(1);
    expect(driftLenders(site, [site, catalogMate, pass], atoll, own)).toHaveLength(2);
    expect(driftLenders(site, [site, { ...catalogMate, flowFromSiteId: "pass" }, pass], atoll, own)).toHaveLength(1);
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

  it("splits one weight among the pins of one channel, the site's own pin included", () => {
    const twin = corner("twin", catalogMate.lat + 0.001, catalogMate.lon);
    const sameChannel = corner("same-channel", site.lat + 0.001, site.lon);
    expect(driftShares(site, [catalogMate])).toEqual({ own: 1, lenders: [1] });
    expect(driftShares(site, [catalogMate, twin])).toEqual({ own: 1, lenders: [0.5, 0.5] });
    expect(driftShares(site, [sameChannel, catalogMate])).toEqual({ own: 0.5, lenders: [0.5, 1] });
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

  it("cuts on the distance between sample points, at 8 km, not between pins", () => {
    // The site's sample point is 3 km out to the north-east (inward 220°). A mate facing north samples 3 km south of
    // its pin, one facing south 3 km north, so pin and sample distances differ on either side of the cut.
    const pinsFar = corner("pins-far", site.lat + 10 / 110.57, site.lon, { inwardBearingDeg: 0 });
    const pinsNear = corner("pins-near", site.lat + 7.5 / 110.57, site.lon, { inwardBearingDeg: 180 });
    const sampleOf = (mate: Site) => Marine.seawardPoint(mate.lat, mate.lon, mate.inwardBearingDeg!);
    expect(distanceKm(site, pinsFar)).toBeGreaterThan(8);
    expect(distanceKm(own, sampleOf(pinsFar))).toBeLessThan(8);
    expect(distanceKm(site, pinsNear)).toBeLessThan(8);
    expect(distanceKm(own, sampleOf(pinsNear))).toBeGreaterThan(8);
    expect(driftLenders(site, [site, pinsFar], atoll, own)).toHaveLength(1);
    expect(driftLenders(site, [site, pinsNear], atoll, own)).toHaveLength(0);
  });

  it("gives a lagoon site's channel openings the same shared drift", async () => {
    // A real outline (North Malé), so the lagoon model runs; every point but the lender's has a calm sea.
    const northMale: Atoll = { ...atoll, id: "north-male", rimSourceUrl: "https://www.openstreetmap.org/way/671807044", oceanLat: 4.45451, oceanLon: 73.7604 };
    const a = { ...site, atollId: northMale.id };
    const b = { ...catalogMate, atollId: northMale.id };
    const lagoon: Site = { ...site, id: "lagoon-site", atollId: northMale.id, siteType: "lagoon", lat: 4.40, lon: 73.55, inwardBearingDeg: undefined };
    const mates = [a, b, lagoon];
    const lenderPoint = Marine.seawardPoint(b.lat, b.lon, 220);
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

  it("splits channel shares only among the lenders that loaded", async () => {
    const twin = corner("twin", site.lat + 0.002, site.lon); // same channel as the site, 0.2 km
    const other = corner("other", site.lat + 3 / 110.57, site.lon); // another channel, 3 km
    const twinPoint = Marine.seawardPoint(twin.lat, twin.lon, 220);
    const near = (a: { lat: number; lon: number }, lat: number, lon: number) =>
      Math.abs(a.lat - lat) < 1e-9 && Math.abs(a.lon - lon) < 1e-9;
    const throughflow = async (mates: Site[]) => {
      vi.mocked(Marine.siteMarineHours).mockResolvedValue({ ok: true, hours: series(0, 0), fetchedAt: Date.now(), stale: false });
      vi.mocked(Marine.fetchMarine).mockImplementation(async (lat, lon) =>
        near(twinPoint, lat, lon)
          ? { ok: true, hours: series(0.3, 220), fetchedAt: 1, stale: true }
          : { ok: true, hours: series(0.3, 220), fetchedAt: Date.now(), stale: false },
      );
      return (await reportTideForSite(site, mates, atoll, series(0, 0)[48].time))?.throughflowM ?? null;
    };
    // The stale twin lends nothing, and the site keeps its channel's whole weight, as if the twin were not there.
    const withStaleTwin = await throughflow([site, twin, other]);
    const withoutTwin = await throughflow([site, other]);
    expect(withStaleTwin).not.toBeNull();
    expect(withStaleTwin!).toBeCloseTo(withoutTwin!, 12);
  });
});

describe("shared push bearing", () => {
  const at = (deg: number, lat = 4.4888, lon = 73.6885) => ({ pin: corner(`m${deg}`, lat, lon), point: { lat, lon }, deg });

  it("gives close pins facing nearly the same way one bearing, and leaves far or turned ones out", () => {
    // Away from any reef gap (data/openings.json), so distance alone decides the channel.
    const own = { lat: 14.4834, lon: 73.6943 };
    const near = (deg: number) => at(deg, 14.4888, 73.6885);
    // A neighbour 0.9 km off at 326 against our 329, one at 0 (31 degrees turned) and one 5.5 km off.
    const mean = sharedPushBearing(own, 329, [near(326), near(0), at(320, 14.4834, 73.7438)]);
    // One channel (within 1.5 km and 30 degrees): the mean about its centre, the far pin too far to count.
    expect(mean).toBeCloseTo(327.5, 5);
    // Seen from the neighbour, exactly the same bearing, so a current square to it cannot split them.
    expect(sharedPushBearing({ lat: 14.4888, lon: 73.6885 }, 326, [at(329, own.lat, own.lon), at(320, 14.4834, 73.7438)])).toBeCloseTo(mean, 9);
    expect(sharedPushBearing(own, 329, [])).toBeCloseTo(329, 9);
  });

  it("makes pins in one wide reef gap one channel, however far apart (Lankan Caves and Furana North, North Malé)", () => {
    // data/openings.json has one 3.3 km gap from Furana to Lankanfinolhu; the two pins are 2.8 km apart in it.
    const lankan = at(291, 4.279091, 73.552601);
    const furanaNorth = at(276, 4.253919, 73.549571);
    expect(channelGroup(lankan.pin, 291, [furanaNorth]).has(furanaNorth.pin)).toBe(true);
    // One channel: both get exactly one push bearing.
    const fromLankan = sharedPushBearing(lankan.pin, 291, [furanaNorth]);
    expect(sharedPushBearing(furanaNorth.pin, 276, [lankan])).toBeCloseTo(fromLankan, 9);
    // Furana South, 0.8 km from Furana North but in the next gap (Furanafushi to Hulhumalé), is another channel.
    const furanaSouth = at(265, 4.246501, 73.549823);
    expect(channelGroup(furanaNorth.pin, 276, [furanaSouth]).has(furanaSouth.pin)).toBe(false);
    // Nor through a pin in no gap within 1.5 km of both (here 1.3 km inside, between them).
    const between = at(270, 4.25, 73.538);
    expect(channelGroup(furanaNorth.pin, 276, [between, furanaSouth]).has(furanaSouth.pin)).toBe(false);
    // The whole string as the catalog has it: Lankan's gap holds Manta Point and both Furana North pins, and stops
    // there; Furana South and Club Med Corner, 4.1 km from Lankan, are the next gap's channel.
    const manta = at(291, 4.279867, 73.557154);
    const furanaThila = at(278, 4.256933, 73.548946);
    const clubMed = at(270, 4.243201, 73.552922);
    const string = [manta, furanaNorth, furanaThila, furanaSouth, clubMed];
    expect(channelGroup(lankan.pin, 291, string)).toEqual(new Set([manta.pin, furanaNorth.pin, furanaThila.pin]));
    expect(channelGroup(clubMed.pin, 270, [lankan, manta, furanaNorth, furanaThila, furanaSouth])).toEqual(new Set([furanaSouth.pin]));
    // The same pins 2.8 km apart away from any gap are two channels.
    const far = at(276, 14.253919, 73.549571);
    expect(channelGroup({ lat: 14.279091, lon: 73.552601 }, 291, [far]).has(far.pin)).toBe(false);
  });

  it("keeps two close openings' push bearings a fraction of a degree apart (HP Reef and Middle Point, North Malé)", () => {
    // Two reef gaps 1.1 km apart, so two channels with their own tides, but the push is still shared by distance.
    const hp = at(326.34, 4.31355, 73.578617);
    const middle = at(329.16, 4.313319, 73.588768);
    expect(channelGroup(hp.pin, hp.deg, [middle]).size).toBe(0);
    const fromHp = sharedPushBearing(hp.pin, hp.deg, [middle]);
    expect(Math.abs(fromHp - sharedPushBearing(middle.pin, middle.deg, [hp]))).toBeLessThan(0.5);
  });

  it("weighs a pin a few kilometres along the rim less than a close one, so the shared bearing turns smoothly", () => {
    // Away from any reef gap: a pin facing 291 with a channel 2.5 km south facing 280, close enough to share, not to take over.
    const lankan = { lat: 14.279091, lon: 73.552601 };
    const shared = sharedPushBearing(lankan, 291, [at(280, 14.256933, 73.548946)]);
    expect(shared).toBeGreaterThan(285.5);
    expect(shared).toBeLessThan(291);
    // The weight falls with distance: the same pin 4 km off moves the bearing less.
    const farther = sharedPushBearing(lankan, 291, [at(280, 14.243, 73.548946)]);
    expect(farther).toBeGreaterThan(shared);
    expect(farther).toBeLessThan(291);
  });

  it("counts a channel once however many dive sites it has", () => {
    const lankan = { lat: 14.279091, lon: 73.552601 };
    const one = sharedPushBearing(lankan, 291, [at(280, 14.256933, 73.548946)]);
    // Three pins within 0.5 km of each other are one channel: they pull as one pin does.
    const three = sharedPushBearing(lankan, 291, [
      at(280, 14.256933, 73.548946),
      at(280, 14.2553, 73.5496),
      at(280, 14.2585, 73.5489),
    ]);
    expect(three).toBeCloseTo(one, 0);
  });

  it("splits one weight among the pins of the site's own channel", () => {
    const site = { lat: 14.279, lon: 73.5526 };
    const other = at(280, 14.261, 73.5571);
    const alone = sharedPushBearing(site, 291, [other]);
    // A second pin in the site's channel, 1 km along it: the channel still weighs 1 against the other's.
    const withMate = sharedPushBearing(site, 291, [at(291, 14.279, 73.5616), other]);
    expect(withMate).toBeCloseTo(alone, 0);
  });

  it("weighs a neighbouring channel with two pins 1 km apart as one, seen from either side", () => {
    const site = { lat: 14.261, lon: 73.5571 };
    const lone = at(291, 14.279, 73.5526);
    const alone = sharedPushBearing(site, 280, [lone]);
    // A second pin 1 km along that channel: one channel still, so it pulls no harder.
    expect(sharedPushBearing(site, 280, [lone, at(291, 14.279, 73.5616)])).toBeCloseTo(alone, 0);
  });

  it("gives a pin added in the app its catalog channel's bearing", () => {
    const lankan = at(291, 14.279091, 73.552601);
    const manta = at(291, 14.279867, 73.557154);
    const furana = at(280, 14.256933, 73.548946);
    const fromLankan = sharedPushBearing(lankan.pin, 291, [manta, furana]);
    // An app pin 300 m off Lankan facing 305: the catalog pins never see it, so it takes their bearing.
    const appPin = { lat: 14.2805, lon: 73.5542, sourceUrl: "user" };
    expect(sharedPushBearing(appPin, 305, [lankan, manta, furana])).toBeCloseTo(fromLankan, 9);
  });

  it("never lets an app pin bridge two catalog channels", () => {
    // Two catalog pins 2.8 km apart, each its own channel; an app pin midway, 1.4 km from each.
    const a = at(290, 14.279, 73.5526);
    const b = at(278, 14.279, 73.5778);
    const fromA = sharedPushBearing(a.pin, 290, [b]);
    const appPin = { lat: 14.279, lon: 73.5645, sourceUrl: "user" };
    // It joins A's channel (the nearer) and gets A's bearing, not the mean about the midpoint.
    expect(sharedPushBearing(appPin, 285, [a, b])).toBeCloseTo(fromA, 9);
    expect(fromA).toBeGreaterThan(286);
  });

  it("turns the current so its part along the own bearing is the part along the shared one", () => {
    // 0.6 m/s toward 240, nearly along a rim facing 326: projected on 326 and on 329 it differs in sign.
    const hours: MarineHour[] = [{ time: "2026-12-10T11:00", seaLevelM: 0, currentVelocityMs: 0.6, currentDirectionDeg: 236.5 }];
    const along = (hour: MarineHour, deg: number) =>
      hour.currentVelocityMs! * Math.cos(((hour.currentDirectionDeg! - deg) * Math.PI) / 180);
    expect(Math.sign(along(hours[0], 326))).not.toBe(Math.sign(along(hours[0], 329)));
    const turned = pushedOnSharedBearing(hours, 326, 327.5)[0];
    expect(along(turned, 326)).toBeCloseTo(along(hours[0], 327.5), 9);
    const other = pushedOnSharedBearing(hours, 329, 327.5)[0];
    expect(along(other, 329)).toBeCloseTo(along(turned, 326), 9);
    expect(pushedOnSharedBearing(hours, 326, 326)).toBe(hours);
  });
});
