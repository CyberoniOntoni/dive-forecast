import { describe, expect, it } from "vitest";
import { combineDrives, forecastHours, netFlowSeries, sharedByDiver } from "./forecast";
import { balancedSources, type LagoonSource } from "./lagoon-flow";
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

describe("the lagoon's water budget", () => {
  const times = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2026, 11, 6, i)).toISOString().slice(0, 16));
  const source = (weightKm: number, flow: (i: number) => number): LagoonSource => ({
    lat: 4,
    lon: 73,
    weightKm,
    flow: new Map(times.map((time, i) => [time, flow(i)])),
  });

  it("takes a steady net inflow back out evenly per km of rim and leaves the tide's exchange alone", () => {
    const tide = (i: number) => 0.2 * Math.sin((2 * Math.PI * i) / 12.42);
    const sources = [source(2, (i) => tide(i) + 0.3), source(6, tide), source(0, () => 0.5)];
    const balanced = balancedSources(sources);
    // 2 km × 0.3 of inflow over 8 km of openings: 0.075 taken from each.
    expect(balanced[1].flow.get(times[30])! - tide(30)).toBeCloseTo(-0.075, 2);
    expect(balanced[0].flow.get(times[30])! - tide(30)).toBeCloseTo(0.3 - 0.075, 2);
    // A 25-hour window round any hour now carries no net exchange (to the tide's leftover over 25 hours).
    const net = (list: LagoonSource[], at: number) =>
      list.reduce((sum, item) => sum + item.flow.get(times[at])! * item.weightKm, 0);
    let window = 0;
    for (let at = 18; at <= 42; at += 1) window += net(balanced, at);
    expect(Math.abs(window / 25)).toBeLessThan(0.05);
  });

  it("holds the nearest full window's correction at the series ends, so a short window takes none of the tide out", () => {
    // A diurnal tide does not cancel over the last 13 hours; a full 25-hour window nearly does.
    const tide = (i: number) => 0.2 * Math.sin((2 * Math.PI * i) / 24.8);
    const balanced = balancedSources([source(2, (i) => tide(i) + 0.3), source(6, tide)]);
    const offset = (at: number) => tide(at) - balanced[1].flow.get(times[at])!;
    expect(offset(59)).toBeCloseTo(offset(47), 12);
    expect(offset(0)).toBeCloseTo(offset(12), 12);
  });

  it("does not take a channel's inflow out of the others once that channel's series has ended", () => {
    const tide = (i: number) => 0.2 * Math.sin((2 * Math.PI * i) / 12.42);
    const channel: LagoonSource = {
      lat: 4,
      lon: 73,
      weightKm: 2,
      siteId: "some-kandu",
      flow: new Map(times.slice(0, 40).map((time, i) => [time, tide(i) + 0.3])),
    };
    const balanced = balancedSources([channel, source(6, tide)]);
    // While it runs, the channel keeps its own flow and the rim gives its inflow back (2 × 0.3 / 6).
    expect(balanced[0].flow.get(times[20])).toBe(channel.flow.get(times[20]));
    expect(balanced[1].flow.get(times[20])! - tide(20)).toBeCloseTo(-0.1, 2);
    // Hour 45: the channel has ended, the rim alone nets about nothing over its window, so it keeps its own flow.
    expect(Math.abs(balanced[1].flow.get(times[45])! - tide(45))).toBeLessThan(0.02);
    // Ending within the last 12 hours: the borrowed window is read over the rim alone too.
    const late: LagoonSource = { ...channel, flow: new Map(times.slice(0, 55).map((time, i) => [time, tide(i) + 0.3])) };
    const lateBalanced = balancedSources([late, source(6, tide)]);
    for (const at of [56, 59]) expect(Math.abs(lateBalanced[1].flow.get(times[at])! - tide(at))).toBeLessThan(0.02);
  });

  it("lets the rim give the water back and leaves a channel's own forecast as it is", () => {
    const tide = (i: number) => 0.2 * Math.sin((2 * Math.PI * i) / 12.42);
    const channel = { ...source(2, (i) => tide(i) + 0.3), siteId: "some-kandu" };
    const [kept, rim] = balancedSources([channel, source(6, tide)]);
    expect(kept.flow.get(times[30])).toBe(channel.flow.get(times[30]));
    // 2 km × 0.3 of inflow, given back over the 6 km of rim: 0.1 out of each.
    expect(rim.flow.get(times[30])! - tide(30)).toBeCloseTo(-0.1, 2);
    // With no rim present, the channels take it among themselves.
    const [alone] = balancedSources([channel]);
    expect(alone.flow.get(times[30])! - tide(30)).toBeCloseTo(0, 1);
  });

  it("gives back the right amount when the rim's series ends before a channel's", () => {
    const tide = (i: number) => 0.2 * Math.sin((2 * Math.PI * i) / 12.42);
    const channel = { ...source(2, (i) => tide(i) + 0.3), siteId: "some-kandu" };
    const rim: LagoonSource = { lat: 4, lon: 73, weightKm: 6, flow: new Map(times.slice(0, 52).map((time, i) => [time, tide(i)])) };
    const [, given] = balancedSources([channel, rim]);
    // 2 km × 0.3 over 6 km of rim is 0.1, also in the hours whose window runs past the rim's end.
    for (const at of [44, 48, 51]) expect(given.flow.get(times[at])! - tide(at)).toBeCloseTo(-0.1, 2);
  });

  it("changes nothing with no weight", () => {
    const sources = [source(0, () => 1)];
    expect(balancedSources(sources)[0].flow.get(times[0])).toBe(1);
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
