import { describe, expect, it } from "vitest";
import { parseWall, residualSlopeWindow, seaLevelSlopeAt, tideLevels } from "./forecast";
import { isTideTable, tideConstantsFor, tideTable, withHarmonicTide } from "./harmonic-tide";
import { tideResiduals } from "./tide";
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
    const noPlace = copy();
    (noPlace.gauges[0] as { lat: unknown }).lat = null;
    expect(isTideTable(noPlace)).toBe(false);
    const unsorted = copy();
    unsorted.grid.lats.reverse();
    expect(isTideTable(unsorted)).toBe(false);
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

  it("falls back to the feed's sea level when any hour lacks the harmonic tide", () => {
    const hours = withHarmonicTide(MALE.lat, MALE.lon, week());
    const partial = hours.map((hour, index) => (index === 40 ? { ...hour, tideM: undefined } : hour));
    // The feed here is flat, so its tide is flat, and empty in the last 12 hours.
    expect(seaLevelSlopeAt(partial, partial[100].time)).toBeCloseTo(0, 9);
    expect(seaLevelSlopeAt(partial, partial[partial.length - 1].time)).toBeNull();
  });
});
