import { describe, expect, it } from "vitest";
import { CHANNEL_BANDS_MS, channelStrength, classifyReport, reportHead, forecastHours, headStartsBy, headWindowAt, residualSlopeWindow } from "./forecast";
import type { MarineHour, Report } from "./types";

const hours: MarineHour[] = Array.from({ length: 96 }, (_, index) => ({
  time: new Date(Date.UTC(2026, 11, 6, index)).toISOString().slice(0, 16),
  seaLevelM: 0.4 * Math.sin((2 * Math.PI * index) / 12.42),
  currentVelocityMs: 0.8,
  currentDirectionDeg: 270,
}));
const steady = (speed: number) => new Map(hours.map(({ time }) => [time, speed]));
const run = (speedsMs: Map<string, number>, reports: Report[] = []) =>
  forecastHours({ hours, inwardBearingDeg: 90, speedsMs, channelWidthM: 60, channelDepthM: 8, reports });

describe("a channel of a solved lagoon", () => {
  it("runs the way of its speed at its speed's band, whatever its own tide, push and section say", () => {
    for (const [speed, direction, strength] of [
      [0.05, "incoming", "slack"],
      [0.15, "incoming", "mild"],
      [-0.4, "outgoing", "strong"],
      [-0.8, "outgoing", "too_strong"],
    ] as const) {
      const shown = run(steady(speed)).filter((hour) => hour.time >= "2026-12-07T00" && hour.time < "2026-12-09T00");
      expect(shown.length).toBe(48);
      expect(new Set(shown.map((hour) => hour.strength))).toEqual(new Set([strength]));
      expect(new Set(shown.map((hour) => hour.direction))).toEqual(new Set([direction]));
    }
  });

  it("turns when its speed does", () => {
    const speeds = new Map(hours.map(({ time }, index) => [time, 0.6 * Math.sin((2 * Math.PI * index) / 12.42)]));
    for (const hour of run(speeds)) {
      const speed = speeds.get(hour.time)!;
      if (Math.abs(speed) > 0.2) expect(hour.direction).toBe(speed > 0 ? "incoming" : "outgoing");
    }
  });

  it("saves with a report a head that makes up its flow with the tide's own slope", () => {
    const time = "2026-12-08T03:00";
    const head = headWindowAt(hours, time, undefined, steady(0.8))!;
    const tide = residualSlopeWindow(hours, time)!;
    expect(head).toHaveLength(13);
    const net = head.map((value, index) => value + tide[index]!);
    for (const value of net) expect(value).toBeCloseTo(net[0], 9);
    expect(net[0]).toBeGreaterThan(0);
  });

  it("knows a report's flow only where the lagoon is solved from within two hours of its window's start", () => {
    // The window of a dive at 10:00 starts at 04:00.
    const from = (hour: string) => new Map([...steady(0.4)].filter(([time]) => time >= `2026-12-07T${hour}`));
    expect(headStartsBy("2026-12-07T10:00", from("06:00"))).toBe(true);
    expect(headStartsBy("2026-12-07T10:00", from("07:00"))).toBe(false);
  });

  it("is taught by a report as any channel is: stronger than forecast lifts the hours after it", () => {
    const report: Report = { id: "r", siteId: "s", time: "2026-12-08T03:00", direction: "incoming", strength: "too_strong", slopeM: null, userId: "u", filedAt: "2026-12-08T04:00:00Z" };
    const at = (list: ReturnType<typeof run>, time: string) => list.find((hour) => hour.time === time)!;
    expect(at(run(steady(0.15)), "2026-12-08T04:00").strength).toBe("mild");
    expect(["strong", "too_strong"]).toContain(at(run(steady(0.15), [report]), "2026-12-08T04:00").strength);
  });

  it("shows the first solved hour its own speed, not the next one's, and no hour without one", () => {
    const speeds = new Map([...steady(-0.3)].slice(30));
    speeds.set(hours[30].time, 0.3);
    const shown = run(speeds);
    expect(shown[0]).toMatchObject({ time: hours[30].time, direction: "incoming", strength: "strong" });
    expect(shown[1].direction).toBe("outgoing");
  });

  it("reads a report near the series' start with the flow saved with it, where the hours before have no speed", () => {
    // Ebbing all day; the saved head holds it so through the flood. Read on the bare tide slope, those hours turn.
    const speeds = new Map([...steady(-0.4)].slice(1));
    const time = hours[3].time;
    const slopes = Array.from({ length: 13 }, () => 0.15);
    const report = (id: string): Report => ({
      id, siteId: "s", time, direction: "outgoing", strength: "strong", userId: id, filedAt: `${time}:00Z`,
      slopeM: 0.15, slopeWindowM: slopes, headWindowM: slopes.map(() => -0.15 - 0.5), rangeM: 0.8, throughflowM: 0, solvedFlow: true,
    });
    const item = { ...classifyReport(report("a"), hours) };
    const unknown = new Set(hours.filter(({ time: at }) => !speeds.has(at)).map(({ time: at }) => at));
    expect(reportHead(item, hours, hours.map(() => -0.7), unknown).slice(0, 5)).toEqual([-0.65, -0.65, -0.65, -0.65, -0.7]);
    expect(new Set(run(speeds, [report("a"), report("b")]).map((hour) => hour.direction))).toEqual(new Set(["outgoing"]));
  });

  it("keeps its clock when old reports of the channel by itself fall where the lagoon is not solved yet", () => {
    // The channel's series starts a day before the ring's. Read on the slope and head they saved, they'd shift the week.
    const speeds = new Map(hours.slice(24).map(({ time }, index) => [time, 0.5 * Math.sin((2 * Math.PI * (index + 24)) / 12.42)]));
    const report = (id: string, index: number, direction: "incoming" | "outgoing"): Report => ({
      id, siteId: "s", time: hours[index].time, direction, strength: "strong", userId: id, filedAt: `${hours[index].time}:00Z`,
      slopeM: 0.1, slopeWindowM: Array.from({ length: 13 }, (_, slot) => (slot < 9 ? -0.1 : 0.1)), headWindowM: Array(13).fill(0), rangeM: 0.8, throughflowM: 0,
    });
    const reports = [report("a", 14, "incoming"), report("b", 15, "incoming")];
    expect(run(speeds, reports).map(({ time, direction }) => [time, direction])).toEqual(run(speeds).map(({ time, direction }) => [time, direction]));
    expect(run(speeds, reports.map((item) => ({ ...item, solvedFlow: true })))).not.toEqual(run(speeds));
  });

  it("learns no clock, size or confidence from old reports of the channel by itself, but does from solved ones", () => {
    // The steepest hour of a tide with a push of 0.2, from a week outside this series: strong on that day's envelope, as
    // it was seen, and very strong if read as a speed (over 0.9 m/s).
    const old = (id: string, solvedFlow?: true): Report => ({
      id, siteId: "s", time: "2026-11-20T10:00", direction: "incoming", strength: "strong", userId: id, filedAt: "2026-11-20T12:00:00Z",
      slopeM: 0.12, slopeWindowM: Array(13).fill(0.12), headWindowM: Array(13).fill(0), rangeM: 0.4, throughflowM: 0.2,
      predicted: { direction: "incoming", strength: "strong", confidence: "low", modelVersion: "tide/59", nudge: false },
      ...(solvedFlow ? { solvedFlow } : {}),
    } as unknown as Report);
    const bands = (reports: Report[]) => run(steady(0.4), reports).map((hour) => hour.strength);
    expect(bands([old("a"), old("b"), old("c")])).toEqual(bands([]));
    expect(bands([old("a", true), old("b", true), old("c", true)])).not.toEqual(bands([]));
  });

  it("is never highly confident against a diver's report of the last week, even one that teaches it nothing", () => {
    const report = (id: string, time: string, direction: "incoming" | "outgoing", solvedFlow?: true): Report => ({
      id, siteId: "s", time, direction, strength: "strong", userId: id, filedAt: `${time}:00Z`,
      slopeM: 0.12, slopeWindowM: Array(13).fill(0.12), headWindowM: Array(13).fill(solvedFlow ? 0.4 : 0), rangeM: 0.8, throughflowM: 0,
      ...(solvedFlow ? { solvedFlow } : {}),
    } as unknown as Report);
    const agreeing = ["a", "b", "c", "d", "e"].map((id, day) => report(id, `2026-12-0${day + 1}T10:00`, "incoming", true));
    const high = (reports: Report[]) => run(steady(0.4), reports).filter(({ confidence }) => confidence === "high").length;
    expect(high(agreeing)).toBeGreaterThan(50);
    expect(high([...agreeing, report("x", "2026-12-04T10:00", "outgoing")])).toBeLessThan(high(agreeing) / 2);
  });

  it("shows no slack where reports move the clock onto an hour with no speed", () => {
    // Divers find it turning two hours before the speeds do: every hour reads the flow two hours on.
    const speeds = new Map(hours.map(({ time }, index) => [time, 0.8 * Math.sin((2 * Math.PI * index) / 12.42)]));
    const seen = [5, 11, 17, 24, 30, 36].map((index): Report => {
      const speed = speeds.get(hours[index + 2].time)!;
      return { id: `r${index}`, siteId: "s", time: hours[index].time, direction: speed > 0 ? "incoming" : "outgoing", strength: "strong", slopeM: 0.1, slopeWindowM: Array(13).fill(0.1), userId: `u${index}`, filedAt: `${hours[index].time}:00Z` };
    });
    const whole = run(speeds, seen);
    const hole = 71;
    speeds.delete(hours[hole].time);
    const shown = run(speeds, seen);
    const lost = whole.filter(({ time }) => !shown.some((hour) => hour.time === time)).map(({ time }) => hours.findIndex((hour) => hour.time === time));
    expect(lost).toHaveLength(2);
    expect(lost).toContain(hole);
    expect(lost[0]).toBeLessThan(hole);
    for (const { time, strength } of shown.filter((hour) => hour.time > hours[60].time)) expect(strength).toBe(whole.find((hour) => hour.time === time)!.strength);
  });

  it("names a speed at each band's edge by the band above it", () => {
    expect([0, CHANNEL_BANDS_MS.slack, CHANNEL_BANDS_MS.mild, CHANNEL_BANDS_MS.strong].map(channelStrength)).toEqual(["slack", "mild", "strong", "too_strong"]);
  });
});
