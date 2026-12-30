import { describe, expect, it } from "vitest";
import { CHANNEL_BANDS_MS, channelStrength, forecastHours, headWindowAt, residualSlopeWindow } from "./forecast";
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

  it("is taught by a report as any channel is: stronger than forecast lifts the hours after it", () => {
    const report: Report = { id: "r", siteId: "s", time: "2026-12-08T03:00", direction: "incoming", strength: "too_strong", slopeM: null, userId: "u", filedAt: "2026-12-08T04:00:00Z" };
    const at = (list: ReturnType<typeof run>, time: string) => list.find((hour) => hour.time === time)!;
    expect(at(run(steady(0.15)), "2026-12-08T04:00").strength).toBe("mild");
    expect(["strong", "too_strong"]).toContain(at(run(steady(0.15), [report]), "2026-12-08T04:00").strength);
  });

  it("names a speed at each band's edge by the band above it", () => {
    expect([0, CHANNEL_BANDS_MS.slack, CHANNEL_BANDS_MS.mild, CHANNEL_BANDS_MS.strong].map(channelStrength)).toEqual(["slack", "mild", "strong", "too_strong"]);
  });
});
