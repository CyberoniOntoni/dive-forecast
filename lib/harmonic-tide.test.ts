import { describe, expect, it } from "vitest";
import { feedCoversWindow, parseWall, residualRangeAt, residualSlopeWindow, seaLevelSlopeAt, tideLevels } from "./forecast";
import { isTideTable, tideConstantsFor, tideTable, withHarmonicTide } from "./harmonic-tide";
import { tideConstantsAt, tideResiduals } from "./tide";
import type { MarineHour } from "./types";

const HOUR_MS = 60 * 60 * 1000;
const MALE = { lat: 4.187, lon: 73.525 };

/** A week of feed hours from `start` (Maldives wall clock), with the feed's sea level flat so only tideM moves. */
function week(start = "2026-10-05T00:00", count = 7 * 24): MarineHour[] {
  const origin = parseWall(start);
  return Array.from({ length: count }, (_, index) => ({
    time: new Date(origin + index * HOUR_MS).toISOString().slice(0, 16),
    seaLevelM: 0.5,
    currentVelocityMs: 0.2,
    currentDirectionDeg: 90,
  }));
}

describe("harmonic tide", () => {
  it("ships a constants table fitted to the three gauges", () => {
    const table = tideTable();
    expect(table).not.toBeNull();
    expect(table?.gauges.map((gauge) => gauge.id).sort()).toEqual([108, 109, 117]);
    for (const gauge of table?.gauges ?? []) {
      const m2 = gauge.amplitudeM[table?.constituents.indexOf("M2") ?? -1];
      // The Maldives' main tide is 20 to 30 cm, largest in the far south.
      expect(m2, gauge.name).toBeGreaterThan(0.18);
      expect(m2, gauge.name).toBeLessThan(0.35);
    }
  });

  it("works the constants out at the rounded point, whichever nearby point asks first", () => {
    const first = tideConstantsFor(4.1004, 73.4001);
    expect(first).toEqual(tideConstantsAt(tideTable()!, 4.1, 73.4));
    expect(tideConstantsFor(4.0996, 73.3998)).toBe(first);
  });

  it("puts the tide half past each hour on every hour, at the point the series is for", () => {
    const hours = week();
    const tided = withHarmonicTide(MALE.lat, MALE.lon, hours);
    expect(tided).toHaveLength(hours.length);
    const constants = tideConstantsFor(MALE.lat, MALE.lon);
    expect(constants).not.toBeNull();
    const expected = tideResiduals(
      constants!,
      hours.map((hour) => parseWall(hour.time) - 5 * HOUR_MS + HOUR_MS / 2),
    );
    tided.forEach((hour, index) => {
      expect(hour.tideM).toBeCloseTo(expected[index], 9);
      expect(hour.seaLevelM).toBe(0.5);
    });
    // A spring or neap day, the tide swings by tens of centimetres.
    const levels = tided.map((hour) => hour.tideM as number);
    expect(Math.max(...levels) - Math.min(...levels)).toBeGreaterThan(0.3);
    // The same span at the same point gives the same tide, on a copy: the source series is never changed.
    expect(withHarmonicTide(MALE.lat, MALE.lon, hours)).toEqual(tided);
    expect(hours.every((hour) => hour.tideM === undefined)).toBe(true);
  });

  it("takes a constants table only when every part it reads fits", () => {
    const table = tideTable()!;
    expect(isTideTable(table)).toBe(true);
    const copy = () => JSON.parse(JSON.stringify(table)) as typeof table;
    const unknownName = copy();
    unknownName.constituents[0] = "X9";
    expect(isTideTable(unknownName)).toBe(false);
    const shortRow = copy();
    shortRow.grid.amplitudeM[0][0].pop();
    expect(isTideTable(shortRow)).toBe(false);
    const twiceM2 = copy();
    twiceM2.constituents[twiceM2.constituents.indexOf("S2")] = "M2";
    expect(isTideTable(twiceM2)).toBe(false);
    const noM2 = copy();
    noM2.constituents[noM2.constituents.indexOf("M2")] = "Sa";
    expect(isTideTable(noM2)).toBe(false);
    const noS2Layer = copy();
    const s2 = noS2Layer.grid.refs.indexOf("S2");
    noS2Layer.grid.refs.splice(s2, 1);
    noS2Layer.grid.amplitudeM.splice(s2, 1);
    noS2Layer.grid.phaseDeg.splice(s2, 1);
    expect(isTideTable(noS2Layer)).toBe(false);
    // M4 near 0 all over the lattice: the gauges' M4 would be scaled up at every point.
    const faintM4 = copy();
    const m4 = faintM4.grid.refs.indexOf("M4");
    faintM4.grid.amplitudeM[m4] = faintM4.grid.amplitudeM[m4].map((row) => row.map(() => 0.0001));
    expect(isTideTable(faintM4)).toBe(false);
    const zeroCell = copy();
    zeroCell.grid.amplitudeM[0][0][0] = 0;
    expect(isTideTable(zeroCell)).toBe(false);
    const noPlace = copy();
    (noPlace.gauges[0] as { lat: unknown }).lat = null;
    expect(isTideTable(noPlace)).toBe(false);
    const unsorted = copy();
    unsorted.grid.lats.reverse();
    expect(isTideTable(unsorted)).toBe(false);
  });

  it("works out a series with a missing hour from its own times", () => {
    const hours = week("2026-10-05T00:00", 24);
    const withoutTen = hours.filter((_, index) => index !== 10);
    const withoutFourteen = hours.filter((_, index) => index !== 14);
    const direct = (list: MarineHour[]) =>
      tideResiduals(
        tideConstantsFor(MALE.lat, MALE.lon)!,
        list.map((hour) => parseWall(hour.time) - 5 * HOUR_MS + HOUR_MS / 2),
      );
    // Same first and last hour and the same count: neither may take the other's tide.
    withHarmonicTide(MALE.lat, MALE.lon, withoutTen);
    withHarmonicTide(MALE.lat, MALE.lon, withoutFourteen).forEach((hour, index) =>
      expect(hour.tideM).toBeCloseTo(direct(withoutFourteen)[index], 9),
    );
  });

  it("leaves a series it cannot read the clock of as it is", () => {
    const hours = week();
    const broken = [...hours.slice(0, 3), { ...hours[3], time: "soon" }];
    expect(withHarmonicTide(MALE.lat, MALE.lon, broken)).toBe(broken);
    expect(withHarmonicTide(Number.NaN, MALE.lon, hours)).toBe(hours);
  });
});

describe("forecast tide", () => {
  it("reads the harmonic tide when every hour has it, through to the week's last hour", () => {
    const hours = withHarmonicTide(MALE.lat, MALE.lon, week());
    const last = hours[hours.length - 1].time;
    // The feed's own tide needs 12 hours either side; the harmonic tide is there to the end.
    expect(seaLevelSlopeAt(hours, last)).not.toBeNull();
    expect(seaLevelSlopeAt(hours, hours[100].time)).toBeCloseTo(
      (hours[100].tideM as number) - (hours[99].tideM as number),
      9,
    );
    expect(tideLevels(hours)).toEqual(hours.map((hour) => hour.tideM));
    const window = residualSlopeWindow(hours, last);
    expect(window?.slice(0, 7).every((slope) => slope != null)).toBe(true);
  });

  it("leaves a saved window's slope unknown at a series' first hour", () => {
    const hours = withHarmonicTide(MALE.lat, MALE.lon, week());
    // 06:00 on the first day: the window's first slot is the series' first hour, which has no hour before it.
    const window = residualSlopeWindow(hours, hours[6].time);
    expect(window?.[0]).toBeNull();
    expect(window?.slice(1).every((slope) => slope != null)).toBe(true);
  });

  it("gives a series' first hour no slope, and its last hours a full tidal cycle's range", () => {
    const hours = withHarmonicTide(MALE.lat, MALE.lon, week());
    expect(seaLevelSlopeAt(hours, hours[0].time)).toBeNull();
    expect(seaLevelSlopeAt(hours, hours[1].time)).not.toBeNull();
    // The last 12 hours take the window of the hour 12 before the end: 25 hours, both high and both low waters.
    const last = hours.length - 1;
    const full = residualRangeAt(hours, hours[last - 12].time) as number;
    expect(full).toBeGreaterThan(0.5);
    for (const index of [last - 6, last]) expect(residualRangeAt(hours, hours[index].time)).toBe(full);
    // And so do the first 12.
    expect(residualRangeAt(hours, hours[0].time)).toBe(residualRangeAt(hours, hours[12].time));
  });

  it("counts a ringed site's window as known where the site's own feed and the ring's level reach its start", () => {
    // The feed here is a tide of its own, so its residual is known from the 13th hour.
    const hours = week().map((hour, index) => ({ ...hour, seaLevelM: 0.5 + 0.3 * Math.sin((2 * Math.PI * index) / 12.42) }));
    const ring = hours.map((hour) => ({ time: hour.time, levelM: 0.01 }));
    const time = hours[30].time;
    expect(feedCoversWindow(hours, time, ring)).toBe(true);
    expect(feedCoversWindow(hours, hours[15].time, ring)).toBe(false);
    // A masked feed hour at the window's start, past the series' first 12 hours, is not one the past window fills.
    const masked = hours.map((hour, index) => (index === 24 ? { ...hour, seaLevelM: null } : hour));
    expect(feedCoversWindow(masked, time, ring)).toBe(true);
    // With the series' first 8 levels missing the feed's residual starts at the 21st hour: before that it is no hole.
    const lateStart = hours.map((hour, index) => (index < 8 ? { ...hour, seaLevelM: null } : hour));
    expect(feedCoversWindow(lateStart, hours[19].time, ring)).toBe(false);
    expect(feedCoversWindow(lateStart, hours[30].time, ring)).toBe(true);
    // The window starts at index 24: a ring level that begins up to 2 hours later still counts, 3 hours does not.
    expect(feedCoversWindow(hours, time, ring.slice(25))).toBe(true);
    expect(feedCoversWindow(hours, time, ring.slice(26))).toBe(true);
    expect(feedCoversWindow(hours, time, ring.slice(27))).toBe(false);
    expect(feedCoversWindow(hours, time, [])).toBe(false);
    // A ring hour missing later in the window is one the past window would not fill either.
    expect(feedCoversWindow(hours, time, ring.filter((_, index) => index !== 33))).toBe(true);
    // A ring level that is not a number does not count.
    const blank = ring.map((item, index) => (index < 27 ? { ...item, levelM: Number.NaN } : item));
    expect(feedCoversWindow(hours, time, blank)).toBe(false);
  });

  it("drops another point's tide where it cannot work one out", () => {
    const tided = withHarmonicTide(4.2, 73.45, week());
    expect(tided.every((hour) => typeof hour.tideM === "number")).toBe(true);
    const unreadable = tided.map((hour, index) => (index === 5 ? { ...hour, time: "not a time" } : hour));
    expect(withHarmonicTide(4.2, 73.45, unreadable).some((hour) => hour.tideM !== undefined)).toBe(false);
  });

  it("keeps the tide hour by hour for a series with a repeated hour beside a missing one", () => {
    const whole = withHarmonicTide(4.2, 73.45, week());
    const broken = week();
    broken[11] = { ...broken[10] };
    const tided = withHarmonicTide(4.2, 73.45, broken);
    expect(tided[11].tideM).toBe(whole[10].tideM);
    expect(tided[12].tideM).toBe(whole[12].tideM);
  });

  it("does not share a series' tide with one whose last hour is off the hour", () => {
    const offEnd = week("2026-10-05T00:00", 2);
    offEnd[1] = { ...offEnd[1], time: "2026-10-05T01:20" };
    const off = withHarmonicTide(4.2, 73.45, offEnd)[1].tideM as number;
    const onHour = withHarmonicTide(4.2, 73.45, week("2026-10-05T00:00", 2))[1].tideM as number;
    // Within the nodal factors' change between a two-hour span and a week; 20 minutes off is centimetres.
    const expected = withHarmonicTide(4.2, 73.45, week())[1].tideM as number;
    expect(onHour).toBeCloseTo(expected, 3);
    expect(Math.abs(off - expected)).toBeGreaterThan(0.005);
  });

  it("falls back to the feed's sea level when any hour lacks the harmonic tide", () => {
    const hours = withHarmonicTide(MALE.lat, MALE.lon, week());
    const partial = hours.map((hour, index) => (index === 40 ? { ...hour, tideM: undefined } : hour));
    // The feed here is flat, so its tide is flat, and empty in the last 12 hours.
    expect(seaLevelSlopeAt(partial, partial[100].time)).toBeCloseTo(0, 9);
    expect(seaLevelSlopeAt(partial, partial[partial.length - 1].time)).toBeNull();
  });
});
