import { describe, expect, it } from "vitest";
import { withHarmonicTide } from "./harmonic-tide";
import { channelGroup, pastWindowBetter, sameChannelLevels } from "./load-site";
import type { MarineHour } from "./types";

const hours = (levels: (number | null)[], start = 0): MarineHour[] =>
  levels.map((seaLevelM, index) => ({
    time: `2026-12-16T${String(start + index).padStart(2, "0")}:00`,
    seaLevelM,
    currentVelocityMs: 0.2 + index / 100,
    currentDirectionDeg: 270,
  }));

describe("sameChannelLevels", () => {
  it("gives every pin of one channel the sea level of the series fetched last", () => {
    const thila = { pin: { id: "himandhoo-thila" }, hours: hours([0.1, 0.2, 0.3]), fetchedAt: 3000 };
    const kandu = { pin: { id: "himendhoo-dhekunu-kandu" }, hours: hours([0.12, 0.18, 0.31]), fetchedAt: 1000 };
    const enmas = { pin: { id: "enmas-thila" }, hours: hours([0.11, 0.19, 0.29]), fetchedAt: 2000 };
    const fromKandu = sameChannelLevels(kandu, [thila, enmas]);
    const fromEnmas = sameChannelLevels(enmas, [thila, kandu]);
    expect(fromKandu.map((hour) => hour.seaLevelM)).toEqual([0.1, 0.2, 0.3]);
    expect(fromEnmas.map((hour) => hour.seaLevelM)).toEqual([0.1, 0.2, 0.3]);
    // The current stays each pin's own.
    expect(fromKandu.map((hour) => hour.currentVelocityMs)).toEqual(kandu.hours.map((hour) => hour.currentVelocityMs));
    // The newest keeps its own series.
    expect(sameChannelLevels(thila, [kandu, enmas])).toBe(thila.hours);
  });

  it("breaks a tie by pin id, so both pins pick the same series", () => {
    const a = { pin: { id: "a" }, hours: hours([1, 2]), fetchedAt: 5 };
    const b = { pin: { id: "b" }, hours: hours([3, 4]), fetchedAt: 5 };
    expect(sameChannelLevels(b, [a]).map((hour) => hour.seaLevelM)).toEqual([1, 2]);
    expect(sameChannelLevels(a, [b])).toBe(a.hours);
  });

  it("keeps the pin's own level at an hour the chosen series lacks", () => {
    const own = { pin: { id: "b" }, hours: hours([0.5, 0.6, 0.7]), fetchedAt: 1 };
    const newer = { pin: { id: "a" }, hours: hours([0.9, 0.8], 1), fetchedAt: 2 };
    expect(sameChannelLevels(own, [newer]).map((hour) => hour.seaLevelM)).toEqual([0.5, 0.9, 0.8]);
  });

  it("keeps the pin's own level where the chosen series has none (null)", () => {
    const own = { pin: { id: "b" }, hours: hours([0.5, 0.6, 0.7]), fetchedAt: 1 };
    const newer = { pin: { id: "a" }, hours: hours([0.9, null, 0.8]), fetchedAt: 2 };
    expect(sameChannelLevels(own, [newer]).map((hour) => hour.seaLevelM)).toEqual([0.9, 0.6, 0.8]);
  });

  it("gives every pin the chosen series' harmonic tide too, but only where it has one at every hour", () => {
    const tided = (list: MarineHour[], tide: number[]) => list.map((hour, index) => ({ ...hour, tideM: tide[index] }));
    const own = { pin: { id: "b" }, hours: tided(hours([0.5, 0.6, 0.7]), [0.01, 0.02, 0.03]), fetchedAt: 1 };
    const newer = { pin: { id: "a" }, hours: tided(hours([0.9, 0.8, 0.7]), [0.11, 0.12, 0.13]), fetchedAt: 2 };
    expect(sameChannelLevels(own, [newer]).map((hour) => hour.tideM)).toEqual([0.11, 0.12, 0.13]);
    // One hour short: the pin keeps its own tide whole, not a mix of two.
    const short = { ...newer, hours: newer.hours.slice(1) };
    expect(sameChannelLevels(own, [short]).map((hour) => hour.tideM)).toEqual([0.01, 0.02, 0.03]);
  });

  it("works the site's tide out at the lowest pin's point for every hour, though that series starts later", () => {
    const point = { lat: 4.17, lon: 73.51 };
    const day = (start: string): MarineHour[] =>
      Array.from({ length: 48 }, (_, index) => ({
        time: new Date(Date.parse(`${start}:00Z`) + index * 3_600_000).toISOString().slice(0, 16),
        seaLevelM: 0.5,
        currentVelocityMs: 0.2,
        currentDirectionDeg: 270,
      }));
    const ownPoint = { lat: 4.3, lon: 73.6 };
    const own = { pin: { id: "b" }, point: ownPoint, hours: withHarmonicTide(4.3, 73.6, day("2026-12-15T00:00")), fetchedAt: 1 };
    const newer = { pin: { id: "a" }, point, hours: withHarmonicTide(point.lat, point.lon, day("2026-12-16T00:00")), fetchedAt: 2 };
    const levelled = sameChannelLevels(own, [newer]);
    const atPoint = withHarmonicTide(point.lat, point.lon, own.hours);
    expect(levelled.map((hour) => hour.tideM)).toEqual(atPoint.map((hour) => hour.tideM));
    expect(levelled.every((hour) => Number.isFinite(hour.tideM))).toBe(true);
    // The hours both series hold read one tide (to a hundredth of a millimetre: the slow nodal terms are taken at
    // each series' own middle).
    const shared = new Map(newer.hours.map((hour) => [hour.time, hour.tideM]));
    for (const hour of levelled.slice(24)) expect(hour.tideM).toBeCloseTo(shared.get(hour.time) as number, 4);
    // Which pin was fetched last does not move the tide: with "b" newer, the tide is still "a"'s point's, and "a"
    // keeps its own.
    const older = { ...newer, fetchedAt: 0 };
    expect(sameChannelLevels(own, [older]).map((hour) => hour.tideM)).toEqual(atPoint.map((hour) => hour.tideM));
    expect(sameChannelLevels(older, [own]).map((hour) => hour.tideM)).toEqual(older.hours.map((hour) => hour.tideM));
    // A channel pin whose series did not load still sets the point: the tide needs only where it is.
    const unloaded = { pin: { id: "0" }, point: { lat: 4.1, lon: 73.45 } };
    const atUnloaded = withHarmonicTide(unloaded.point.lat, unloaded.point.lon, own.hours);
    expect(sameChannelLevels(own, [newer], [unloaded, { pin: newer.pin, point }]).map((hour) => hour.tideM)).toEqual(
      atUnloaded.map((hour) => hour.tideM),
    );
    // A pin added in the app reads its catalog channel's tide even when its own id sorts first.
    const added = { ...own, pin: { id: "-" } };
    expect(sameChannelLevels(added, [], [{ pin: newer.pin, point }], false).map((hour) => hour.tideM)).toEqual(
      withHarmonicTide(point.lat, point.lon, own.hours).map((hour) => hour.tideM),
    );
  });
});

describe("channelGroup", () => {
  it("strings pins along one channel together, each within reach of the next, but not round a turn or past a gap", () => {
    const at = (km: number, deg: number) => ({ pin: { lat: 4 + km / 111.32, lon: 73 }, deg });
    const site = { lat: 4, lon: 73 };
    // 1.2 km steps north: the far one is 2.4 km from the site, out of its own reach, but linked through the middle one.
    const middle = at(1.2, 90);
    const far = at(2.4, 95);
    const turned = at(-1, 150);
    const apart = at(4.5, 90);
    const group = channelGroup(site, 90, [far, turned, middle, apart]);
    expect([...group]).toEqual(expect.arrayContaining([middle.pin, far.pin]));
    expect(group.has(turned.pin)).toBe(false);
    expect(group.has(apart.pin)).toBe(false);
  });
});

describe("pastWindowBetter", () => {
  const tide = (known: number, head: boolean, windowKnown: boolean) => ({
    slopeWindowM: Array.from({ length: 13 }, (_, slot) => (slot < known ? 0.01 : null)),
    rangeM: 0.8,
    throughflowM: 0,
    headWindowM: head ? Array.from({ length: 13 }, () => 0.002) : null,
    windowKnown,
  });

  it("takes the past window when it knows more, or as much and reaches the window's start", () => {
    expect(pastWindowBetter(tide(7, true, false), tide(13, true, true))).toBe(true);
    expect(pastWindowBetter(tide(13, true, false), tide(13, true, true))).toBe(true);
    expect(pastWindowBetter(tide(13, true, false), tide(12, true, true))).toBe(false);
  });

  it("never takes a past window with no head over a week's series that has one", () => {
    expect(pastWindowBetter(tide(13, true, false), tide(13, false, true))).toBe(false);
    expect(pastWindowBetter(tide(7, false, false), tide(13, false, true))).toBe(true);
    // A dive from before the week's series: its head is only zeros and it knows no tide, so the past window wins.
    expect(pastWindowBetter(tide(0, true, false), tide(13, false, true))).toBe(true);
  });
});
