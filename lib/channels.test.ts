import { beforeEach, describe, expect, it, vi } from "vitest";
import { channelForPin, channelId, channelOf, channelSite, flowKey, insidePass, parseChannels, readChannels } from "./channels";
import { constrictionFactor, sectionInput } from "./forecast";
import { clearLagoonMemo, flowSite, lagoonOf, loadSite, outlineChannels } from "./load-site";
import * as Marine from "./marine";
import { readDataFile } from "./data-files";
import { readOpenings } from "./openings";
import { crossesRim } from "./site-type";
import { readCatalog } from "./store";
import type { MarineHour, Site } from "./types";

vi.mock("./marine", async () => {
  const actual = await vi.importActual<typeof import("./marine")>("./marine");
  return { ...actual, siteMarineHours: vi.fn(), fetchMarine: vi.fn() };
});

const { sites, atolls } = readCatalog();
const site = (id: string): Site => sites.find((item) => item.id === id)!;
const atollOf = (item: Site) => atolls.find((atoll) => atoll.id === item.atollId)!;

/** A tide and a south-westward current that differ from place to place, so a pin on its own sample point would show it. */
const seriesAt = (lat: number, lon: number): MarineHour[] =>
  Array.from({ length: 96 }, (_, i) => ({
    time: new Date(Date.UTC(2026, 11, 6, i)).toISOString().slice(0, 16),
    seaLevelM: 0.3 * Math.sin((2 * Math.PI * i) / 12.42 + lat * 40),
    currentVelocityMs: 0.2 + 0.15 * Math.sin(lon * 300),
    currentDirectionDeg: 200 + 80 * Math.sin(lat * 200),
  }));

beforeEach(() => {
  clearLagoonMemo();
  const fetched = (lat: number, lon: number) => ({ ok: true as const, hours: seriesAt(lat, lon), fetchedAt: Date.now(), stale: false });
  vi.mocked(Marine.siteMarineHours).mockImplementation(async (lat, lon) => fetched(lat, lon));
  vi.mocked(Marine.fetchMarine).mockImplementation(async (lat, lon) => fetched(lat, lon));
  vi.spyOn(Marine, "marineSeriesStale").mockReturnValue(false);
});

describe("the channels", () => {
  it("are the open reef gaps, one each, with a measured row for every one", () => {
    const open = readOpenings().filter((gap) => !gap.reefFlatBridges);
    const channels = readChannels();
    expect(channels.map((channel) => channel.id)).toEqual(open.map(channelId));
    expect(new Set(channels.map((channel) => channel.id)).size).toBe(channels.length);
    // `npm run channels` was run after the last change to the gaps.
    expect([...parseChannels(readDataFile("channels.json")).keys()].sort()).toEqual(channels.map((channel) => channel.id).sort());
  });

  it("take a traced axis over the outline's normal, which cuts obliquely across Fiyoaree's channel", () => {
    const channels = outlineChannels(atolls.find((atoll) => atoll.id === "gaafu-dhaalu")!, sites);
    const degAt = (lat: number, lon: number) => channels.find(({ site: at }) => at.lat === lat && at.lon === lon)?.deg;
    expect(degAt(0.2155, 73.1475)).toBe(5);
    // None traced: the normal, as before.
    expect(degAt(0.263, 73.3576)).toBeCloseTo(337, 0);
  });

  it("are pushed the way their side of the atoll faces, not on a traced axis, so openings side by side share it", () => {
    const channels = outlineChannels(atolls.find((atoll) => atoll.id === "gaafu-dhaalu")!, sites);
    const at = (lat: number) => channels.find(({ site: { lat: own, id } }) => own === lat && id.startsWith("gap:671807065"))!;
    // 3 km apart; the axis of the first is 39° off the second's.
    const [traced, beside] = [at(0.251), at(0.2398)];
    expect(traced.deg).toBe(8);
    expect(Math.abs(traced.pushDeg - beside.pushDeg)).toBeLessThan(15);
  });

  it("do not take their push from the short line the outline draws across a gap (west of Gan, Huvadhoo)", () => {
    const channels = outlineChannels(atolls.find((atoll) => atoll.id === "gaafu-dhaalu")!, sites);
    const at = (lat: number, lon: number) => channels.find(({ site: own }) => own.lat === lat && own.lon === lon)!;
    const [gan, west] = [at(0.26758, 73.4075), at(0.263, 73.3576)];
    // The line across the 3.3 km opening faces 28° off the opening beside it; that side of the atoll faces one way.
    expect(gan.deg).toBeCloseTo(5, 0);
    expect(west.deg).toBeCloseTo(337, 0);
    expect(Math.abs(gan.pushDeg - west.pushDeg)).toBeLessThan(10);
  });

  it("refuse a measurement that is not positive", () => {
    expect(() => parseChannels('{"channels":[{"id":"gap:1:4,73","widthM":0}]}')).toThrow(/channel 0/);
    expect(() => parseChannels('{"channels":[{"id":"gap:1:4,73","widthM":300,"depthM":-1}]}')).toThrow(/channel 0/);
  });

  it("run unconstricted where no depth is known and the gap is wide, and speed up where narrow", () => {
    const factor = (widthM: number, depthM?: number) => {
      const section = sectionInput(channelSite({ ...readChannels()[0], widthM, depthM }, "x"));
      return constrictionFactor(section.channelWidthM, section.channelDepthM);
    };
    expect(factor(900)).toBe(1);
    expect(factor(300)).toBeGreaterThan(1.2);
    expect(factor(300, 20)).toBe(1.5);
  });
});

describe("a dive site's channel", () => {
  it("is one for the pins of one wide gap, and another for a pin in the next gap (Furana, North Malé)", () => {
    // One 3.3 km gap from Furana to Lankanfinolhu; Furana South, 0.8 km from Furana North, is in the next.
    const id = (name: string) => channelOf(site(name), sites)?.id;
    expect(id("furana-north")).toBeDefined();
    expect(id("furana-thila")).toBe(id("furana-north"));
    expect(id("furana-south")).toBeDefined();
    expect(id("furana-south")).not.toBe(id("furana-north"));
  });

  it("holds a thila the outline puts in the lagoon, once it is set as a channel dive (Kudarah Thila, South Ari)", () => {
    expect(channelOf(site("broken-rock"), sites)).not.toBeNull();
    expect(channelOf(site("kudarah-thila"), sites)?.id).toBe(channelOf(site("broken-rock"), sites)?.id);
  });

  it("takes a pin well inside its pass, not one beside the gap along the rim", () => {
    const gap = { lat: 4, lon: 73.6, gapWidthM: 400 };
    // The gap faces west (270) into the lagoon.
    expect(insidePass({ lat: 4, lon: 73.591 }, gap, 270)).toBe(true);
    expect(insidePass({ lat: 4.009, lon: 73.6 }, gap, 270)).toBe(false);
    expect(insidePass({ lat: 4, lon: 73.609 }, gap, 270)).toBe(false);
  });

  it("is null for a pin in a reef-flat sill and outside every open gap", () => {
    const sills = readOpenings().filter((gap) => gap.reefFlatBridges);
    const pins = sills.map((gap) => ({ lat: gap.lat, lon: gap.lon, atollId: gap.atollIds[0] }));
    const inOpen = (pin: (typeof pins)[number]) =>
      readChannels().some((channel) => channel.atollIds.includes(pin.atollId) && Math.hypot((channel.lat - pin.lat) * 110.57, (channel.lon - pin.lon) * 111.2) <= channel.gapWidthM / 2000 + 0.01);
    const closed = pins.filter((pin) => !inOpen(pin));
    expect(closed.length).toBeGreaterThan(0);
    for (const pin of closed) expect(channelForPin(pin)).toBeNull();
  });

  it("is null at walls and lagoon sites, however near a gap", () => {
    for (const item of sites) if (!crossesRim(item, sites) && !item.flowFromSiteId) expect(channelOf(item, sites)).toBeNull();
  });

  it("is itself for a channel, also where a wider gap beside it holds its middle", () => {
    for (const channel of readChannels()) expect(channelOf(channelSite(channel, channel.atollIds[0]), sites)?.id).toBe(channel.id);
  });
});

describe("the forecast of a channel", () => {
  it("is the same hour by hour at every dive site in it, whatever the pin's own bearing, depth or place", async () => {
    const own = site("kandooma-thila");
    const elsewhere: Site = { ...own, id: "elsewhere", lat: own.lat + 0.001, inwardBearingDeg: 200, channelDepthM: 5, channelWidthM: 50, sourceUrl: "user" };
    expect(flowKey(elsewhere, sites)).toBe(flowKey(own, sites));
    const [a, b] = [await loadSite(own, sites, atollOf(own), []), await loadSite(elsewhere, sites, atollOf(own), [])];
    expect(a.unavailable).toBe(false);
    expect(b.hours).toEqual(a.hours);
    expect(b.bearing).toBe(a.bearing);
  });

  it("does not change when the catalog gains or loses dive sites in the channels round it", async () => {
    const own = site("kandooma-thila");
    const fewer = sites.filter((item) => item.id === own.id || !channelOf(item, sites));
    expect(fewer.length).toBeLessThan(sites.length - 100);
    const all = await loadSite(own, sites, atollOf(own), []);
    clearLagoonMemo();
    expect((await loadSite(own, fewer, atollOf(own), [])).hours).toEqual(all.hours);
    // The lagoon opens on the same channels, by the same widths.
    const openings = async (mates: Site[]) => {
      clearLagoonMemo();
      return (await lagoonOf(atollOf(own), mates, {})).sources.map((source) => [source.siteId ?? "", source.weightKm]);
    };
    expect(await openings(fewer)).toEqual(await openings(sites));
  });

  it("falls back on one ocean point whichever of the atolls on its outline asks (Ari)", async () => {
    const [north, south] = ["north-ari", "south-ari"].map((id) => atolls.find((atoll) => atoll.id === id)!);
    const channel = readChannels().find((item) => item.atollIds.includes("north-ari") && item.lat < 3.6)!;
    const fallback = async (atoll: typeof north) => {
      vi.mocked(Marine.siteMarineHours).mockClear();
      await loadSite(channelSite(channel, atoll.id), sites, atoll, []);
      return vi.mocked(Marine.siteMarineHours).mock.calls[0].slice(3, 5);
    };
    expect(await fallback(north)).toEqual(await fallback(south));
  });

  it("runs the way the solved lagoon sends it, on the fallback ocean point too, and turns with the current (Fiyoaree)", async () => {
    const atoll = atolls.find((item) => item.id === "gaafu-dhaalu")!;
    const channel = readChannels().find((item) => item.lat === 0.2155 && item.inwardDeg === 5)!;
    const ways = [];
    // A steady current from the south-west, which meets its side, then one that runs past it and draws water out.
    for (const toward of [40, 310]) {
      clearLagoonMemo();
      const hours = seriesAt(0, 0).map((hour) => ({ ...hour, seaLevelM: 0, currentVelocityMs: 0.7, currentDirectionDeg: toward }));
      const fetched = { ok: true as const, hours, fetchedAt: Date.now(), stale: false };
      vi.mocked(Marine.fetchMarine).mockResolvedValue(fetched);
      vi.mocked(Marine.siteMarineHours).mockResolvedValue({ ...fetched, fromFallback: true });
      const shown = (await loadSite(channelSite(channel, atoll.id), sites, atoll, [])).hours!;
      const opening = (await lagoonOf(atoll, sites, {})).sources.find((source) => source.siteId === channel.id)!;
      expect(shown.length).toBeGreaterThan(0);
      const solved = shown.filter((hour) => opening.flow.has(hour.time));
      expect(solved.length).toBeGreaterThan(60);
      for (const hour of solved) expect(hour.direction).toBe(opening.flow.get(hour.time)! > 0 ? "incoming" : "outgoing");
      // An hour the lagoon is not solved for is still shown, from the channel by itself, and never sure.
      expect(shown.length).toBeGreaterThan(solved.length);
      for (const hour of shown) if (!opening.flow.has(hour.time)) expect(hour.confidence).toBe("low");
      ways.push(new Set(solved.map((hour) => hour.direction)));
    }
    expect(ways).toEqual([new Set(["incoming"]), new Set(["outgoing"])]);
  });

  it("is pushed the same way at a pin added in the app beside it, in no gap (Lhaviyani's east rim)", async () => {
    // A steady current nearly along the rim: the outline right at the pin faces 37° off the side of the atoll.
    const hours = seriesAt(0, 0).map((hour) => ({ ...hour, seaLevelM: 0, currentVelocityMs: 0.7, currentDirectionDeg: 340 }));
    const fetched = { ok: true as const, hours, fetchedAt: Date.now(), stale: false };
    vi.mocked(Marine.siteMarineHours).mockResolvedValue(fetched);
    vi.mocked(Marine.fetchMarine).mockResolvedValue(fetched);
    const beside = readChannels().find((item) => item.lat.toFixed(4) === "5.5108" && item.lon.toFixed(4) === "73.5097")!;
    const atoll = atolls.find((item) => item.id === beside.atollIds[0])!;
    const pin: Site = { id: "added", name: "Added", atollId: atoll.id, lat: 5.5193, lon: 73.5107, sourceUrl: "user", siteType: "pass", siteTypeSource: "manual" };
    expect(channelForPin(pin)).toBeNull();
    const ways = async (at: Site) => (await loadSite(at, [...sites, pin], atoll, [])).hours!.map((hour) => hour.direction);
    const [added, gap] = [await ways(pin), await ways(channelSite(beside, atoll.id))];
    expect(gap.length).toBeGreaterThan(0);
    expect(added).toEqual(gap);
  });

  it("keeps a curved channel's outgoing heading, told at its pin (HP Reef)", async () => {
    const hp = site("hp-reef");
    expect(hp.outgoingBearingDeg).toBeDefined();
    expect((await loadSite(hp, sites, atollOf(hp), [])).outgoingBearingDeg).toBe(hp.outgoingBearingDeg);
  });
});

it("lets a channel pin in no mapped gap stand for a channel of its own, but not one added in the app", () => {
  const atoll = atolls.find((item) => item.id === "north-male")!;
  // On the outline's north-west side, away from any gap.
  const [lat, lon] = [4.3, 73.40];
  const pin: Site = { id: "loose", name: "Loose", atollId: atoll.id, lat, lon, sourceUrl: "https://example.com", siteType: "pass", siteTypeSource: "manual" };
  expect(channelForPin(pin)).toBeNull();
  const ids = (mate: Site) => outlineChannels(atoll, [...sites, mate]).map((item) => item.site.id);
  expect(ids(pin)).toContain("loose");
  expect(ids({ ...pin, sourceUrl: "user" })).not.toContain("loose");
  expect(flowSite(pin, [...sites, pin])).toBe(pin);
});
