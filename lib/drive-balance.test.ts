import { describe, expect, it } from "vitest";
import { combineDrives, forecastHours, netFlowSeries, sharedByDiver } from "./forecast";
import type { HourForecast, MarineHour, Report } from "./types";

const hours = (pushMs: number): MarineHour[] =>
  Array.from({ length: 72 }, (_, i) => ({
    time: new Date(Date.UTC(2026, 11, 6, i)).toISOString().slice(0, 16),
    seaLevelM: 0.45 * Math.sin((2 * Math.PI * i) / 12.42),
    currentVelocityMs: pushMs,
    currentDirectionDeg: 90,
  }));

describe("tide and monsoon push add as heads", () => {
  it("keeps the sign of the plain sum and adds |speed| × speed", () => {
    for (const [tide, push] of [
      [0.2, 0.3],
      [-0.2, 0.3],
      [-0.3, 0.2],
      [0.1, -0.05],
    ]) {
      const net = combineDrives(tide, push);
      expect(Math.sign(net)).toBe(Math.sign(tide + push));
      expect(net * Math.abs(net)).toBeCloseTo(tide * Math.abs(tide) + push * Math.abs(push), 12);
    }
    expect(combineDrives(0.2, 0)).toBeCloseTo(0.2, 12);
  });

  it("turns a channel at the same hours as adding speeds did, with a lower peak and a stronger trough", () => {
    const tideOnly = netFlowSeries({ hours: hours(0), inwardBearingDeg: 90 }).slice(14, 58) as number[];
    const pushed = netFlowSeries({ hours: hours(0.3), inwardBearingDeg: 90 }).slice(14, 58) as number[];
    // The push alone: K × 0.3 m/s along the inward bearing, added to every hour when speeds were added.
    const push = pushed.reduce((sum, value, index) => sum + value - tideOnly[index], 0) / pushed.length;
    expect(push).toBeGreaterThan(0);
    const linear = tideOnly.map((tide) => tide + 0.7 * 0.3);
    pushed.forEach((value, index) => expect(Math.sign(value)).toBe(Math.sign(combineDrives(tideOnly[index], 0.7 * 0.3))));
    expect(Math.max(...pushed)).toBeLessThan(Math.max(...linear));
    expect(Math.min(...pushed.map(Math.abs))).toBeGreaterThanOrEqual(Math.min(...linear.map(Math.abs)) - 1e-9);
  });
});

describe("reports filed square across the axis (directionless)", () => {
  const series = hours(0);
  const at = (index: number, user: string, direction: Report["direction"], strength: Report["strength"], directionless = false): Report => ({
    id: `${user}-${index}`,
    siteId: "s",
    time: series[index].time,
    direction,
    strength,
    userId: user,
    ...(directionless ? { directionless: true } : {}),
  });

  it("do not lift confidence: one diver's direction stays low however many directionless reports agree in phase", () => {
    const base = forecastHours({ hours: series, inwardBearingDeg: 90 });
    const hourAt = (index: number) => base.find((hour) => hour.time === series[index].time)!;
    const pick = [24, 25, 37, 38, 49];
    const one = pick.slice(0, 1).map((index) => at(index, "a", hourAt(index).direction, hourAt(index).strength));
    const across = pick.slice(1).map((index) => at(index, "b", hourAt(index).direction, hourAt(index).strength, true));
    const shown = forecastHours({ hours: series, inwardBearingDeg: 90, reports: [...one, ...across] });
    expect(shown.filter((hour) => hour.confidence !== "low")).toEqual([]);
  });

  it("pull the hours after them but do not rescale the week", () => {
    const base = forecastHours({ hours: series, inwardBearingDeg: 90 });
    const across = [20, 21].flatMap((index) => [at(index, "a", "incoming", "too_strong", true), at(index, "b", "incoming", "too_strong", true)]);
    const shown = forecastHours({ hours: series, inwardBearingDeg: 90, reports: across });
    // Far from the reports nothing moves; with both divers training the speed factor every hour would rise.
    const later = (list: HourForecast[]) => list.filter((hour) => hour.time >= series[40].time).map((hour) => hour.strength);
    expect(later(shown)).toEqual(later(base));
    expect(shown.map((hour) => hour.direction)).toEqual(base.map((hour) => hour.direction));
  });
});

describe("a diver's directionless reports", () => {
  it("do not thin out the same diver's direction vote", () => {
    const report = (id: string, directionless: boolean): Report => ({
      id,
      siteId: "s",
      time: "2026-12-06T10:00",
      direction: "incoming",
      strength: "mild",
      userId: "a",
      ...(directionless ? { directionless: true } : {}),
    });
    const weights = sharedByDiver([report("1", false), report("2", true), report("3", true), report("4", true)].map((item) => ({ report: item, weight: 1 })));
    expect(weights[0]).toBe(1);
    expect(weights.slice(1).reduce((sum, weight) => sum + weight, 0)).toBeCloseTo(1, 12);
  });
});
