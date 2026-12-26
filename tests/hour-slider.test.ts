import { describe, expect, it } from "vitest";
import { STRIP_HEIGHT, clampHourIndex, dayOpensOn, dayTurns, flowNextText, hourInDay, hourPastDay, nextFlowChange, shortTurnTarget, smoothPath, stripColor, tideTrend, tideTurns } from "@/components/HourSlider";
import type { HourForecast } from "@/lib/types";

describe("clampHourIndex", () => {
  it("keeps a slider index inside the hours", () => {
    // W7: Math.max(0, Math.min(index, hours.length - 1))
    expect(clampHourIndex(-1, 24)).toBe(0);
    expect(clampHourIndex(0, 24)).toBe(0);
    expect(clampHourIndex(23, 24)).toBe(23);
    expect(clampHourIndex(24, 24)).toBe(23);
    expect(clampHourIndex(99, 1)).toBe(0);
  });
});

describe("nextFlowChange", () => {
  const hour = (time: string, direction: HourForecast["direction"], strength: HourForecast["strength"] = "mild"): HourForecast => ({
    time,
    direction,
    strength,
    confidence: "medium",
    levelM: 0,
  });
  const hours = [
    hour("2026-10-06T20:00", "outgoing"),
    hour("2026-10-06T21:00", "outgoing", "strong"),
    hour("2026-10-06T22:00", "incoming", "strong"),
    hour("2026-10-06T23:00", "incoming", "strong"),
  ];

  it("counts a new strength as a change, not only a new way", () => {
    expect(nextFlowChange(hours, 0)).toBe(1);
    expect(nextFlowChange(hours, 1)).toBe(2);
  });

  it("is null when the flow holds to the end", () => {
    expect(nextFlowChange(hours, 2)).toBeNull();
    expect(nextFlowChange(hours, 3)).toBeNull();
    expect(nextFlowChange([], 0)).toBeNull();
  });
});

describe("STRIP_HEIGHT", () => {
  it("grows with strength and leaves slack a visible sliver", () => {
    expect(STRIP_HEIGHT.slack).toBeGreaterThan(0);
    expect(STRIP_HEIGHT.slack).toBeLessThan(STRIP_HEIGHT.mild);
    expect(STRIP_HEIGHT.mild).toBeLessThan(STRIP_HEIGHT.strong);
    expect(STRIP_HEIGHT.strong).toBeLessThan(STRIP_HEIGHT.too_strong);
  });
});

describe("flowNextText", () => {
  const hour = (time: string, direction: HourForecast["direction"], strength: HourForecast["strength"]): HourForecast => ({
    time,
    direction,
    strength,
    confidence: "medium",
    levelM: 0,
  });
  const hours = [
    hour("2026-10-06T20:00", "outgoing", "mild"),
    hour("2026-10-06T21:00", "outgoing", "strong"),
    hour("2026-10-07T02:00", "incoming", "slack"),
  ];
  const channelWord = (direction: HourForecast["direction"]) => (direction === "incoming" ? "Incoming" : "Outgoing");
  const compassWord = (direction: HourForecast["direction"]) => (direction === "incoming" ? "Running NE" : "Running SW");

  it("names only the strength while the way holds", () => {
    expect(flowNextText(1, hours, 0, "2026-10-06", channelWord)).toEqual({ title: "Strong", when: "at 21:00 · in 1 h" });
  });

  it("adds the way when it turns, by weekday on a later day", () => {
    expect(flowNextText(2, hours, 1, "2026-10-06", channelWord)).toEqual({ title: "Slack, incoming", when: "Wed 7 at 02:00 · in 5 h" });
    expect(flowNextText(2, hours, 1, "2026-10-06", compassWord).title).toBe("Slack, running NE");
  });

  it("says the flow holds when nothing changes", () => {
    expect(flowNextText(null, hours, 2, "2026-10-06", channelWord)).toEqual({ title: "Holds", when: "to the end of the forecast" });
  });
});

describe("stripColor", () => {
  const hour = (direction: HourForecast["direction"], strength: HourForecast["strength"]): HourForecast => ({
    time: "2026-10-06T20:00",
    direction,
    strength,
    confidence: "high",
    levelM: 0,
  });

  it("uses the stop token for very strong on every route", () => {
    expect(stripColor(hour("incoming", "too_strong"), false)).toBe("var(--stop)");
    expect(stripColor(hour("outgoing", "too_strong"), true)).toBe("var(--stop)");
  });

  it("uses foam where the way is a compass heading", () => {
    expect(stripColor(hour("incoming", "strong"), true)).toBe("var(--foam)");
    expect(stripColor(hour("outgoing", "mild"), true)).toBe("var(--foam)");
  });

  it("uses the in and out colours at a channel", () => {
    expect(stripColor(hour("incoming", "strong"), false)).toBe("var(--incoming)");
    expect(stripColor(hour("outgoing", "slack"), false)).toBe("var(--outgoing)");
  });
});

describe("tide and dial helpers", () => {
  it("finds highs and lows, a flat top once, never at the ends", () => {
    expect(tideTurns([0, 0.2, 0.2, 0.1, -0.3, -0.1, 0.4])).toEqual([
      { index: 1, high: true },
      { index: 4, high: false },
    ]);
    expect(tideTurns([1, 0, 1])).toEqual([{ index: 1, high: false }]);
    expect(tideTurns([0, 1])).toEqual([]);
  });

  it("reads rising and falling to the hour after, the last hour from the one before", () => {
    const levels = [0, 0.3, 0.3, 0.1];
    expect(tideTrend(levels, 0)).toBe("rising");
    expect(tideTrend(levels, 1)).toBeNull();
    expect(tideTrend(levels, 2)).toBe("falling");
    expect(tideTrend(levels, 3)).toBe("falling");
    expect(tideTrend([0.1], 0)).toBeNull();
    // At a high it falls to the low named beside it; at a low it rises.
    expect(tideTrend([0, 0.3, 0.1], 1)).toBe("falling");
    expect(tideTrend([0.3, 0, 0.1], 1)).toBe("rising");
  });

  it("turns the arrow the short way round", () => {
    expect(shortTurnTarget(350, 10)).toBe(370);
    expect(shortTurnTarget(10, 350)).toBe(-10);
    expect(shortTurnTarget(370, 180)).toBe(540);
    // A half turn either way is as short; it goes back.
    expect(shortTurnTarget(90, 270)).toBe(-90);
  });

  it("draws a smooth path through every point", () => {
    expect(smoothPath([])).toBe("");
    expect(smoothPath([[0, 50]])).toBe("M0,50");
    const d = smoothPath([[0, 50], [1, 10], [2, 50]]);
    expect(d.startsWith("M0,50 C")).toBe(true);
    expect(d.match(/C/g)).toHaveLength(2);
    expect(d.endsWith(" 2,50")).toBe(true);
  });
});

describe("dayTurns", () => {
  const hour = (time: string, direction: HourForecast["direction"]): HourForecast => ({
    time,
    direction,
    strength: "mild",
    confidence: "low",
    levelM: 0,
  });
  const hours = [
    hour("2026-10-06T22:00", "outgoing"),
    hour("2026-10-06T23:00", "incoming"),
    hour("2026-10-07T00:00", "outgoing"),
    hour("2026-10-07T01:00", "outgoing"),
    hour("2026-10-07T02:00", "incoming"),
    hour("2026-10-08T00:00", "incoming"),
  ];

  it("lists only the picked day's turns, counting one at midnight against the hour before", () => {
    expect(dayTurns(hours, 3)).toEqual([2, 4]);
    expect(dayTurns(hours, 0)).toEqual([1]);
  });

  it("is empty on a day that runs one way", () => {
    expect(dayTurns(hours, 5)).toEqual([]);
  });

  it("claims no turn across a missing hour", () => {
    const gap = [hour("2026-10-07T12:00", "incoming"), hour("2026-10-07T14:00", "outgoing"), hour("2026-10-07T15:00", "incoming")];
    expect(dayTurns(gap, 0)).toEqual([2]);
  });
});

describe("the picked day", () => {
  const day = (date: string, from: number, strengths: HourForecast["strength"][]): HourForecast[] =>
    strengths.map((strength, offset) => ({
      time: `${date}T${String(from + offset).padStart(2, "0")}:00`,
      direction: "incoming",
      strength,
      confidence: "low",
      levelM: 0,
    }));
  const strong = (count: number) => Array.from({ length: count }, () => "strong" as const);

  it("finds the hour in the day, or the nearest one the day has", () => {
    const hours = [...day("2026-10-06", 20, strong(4)), ...day("2026-10-07", 0, strong(24))];
    const first = { date: "2026-10-06", start: 0, end: 3 };
    expect(hourInDay(hours, first, 22)).toBe(2);
    expect(hourInDay(hours, first, 8)).toBe(0);
    expect(hourInDay(hours, { date: "2026-10-07", start: 4, end: 27 }, 8)).toBe(12);
    expect(hourInDay(hours, { date: "2026-10-07", start: 4, end: 27 }, 22.6)).toBe(27);
  });

  it("opens today on now, and another day on the hour already picked", () => {
    const hours = [...day("2026-10-06", 0, strong(24)), ...day("2026-10-07", 0, strong(24))];
    const today = { date: "2026-10-06", start: 0, end: 23 };
    const tomorrow = { date: "2026-10-07", start: 24, end: 47 };
    expect(dayOpensOn(hours, today, "2026-10-06", 9, 38)).toBe(9);
    expect(dayOpensOn(hours, tomorrow, "2026-10-06", 9, 15)).toBe(39);
  });

  it("still opens today just before midnight, when the nearest hour is tomorrow's", () => {
    const hours = [...day("2026-10-06", 0, strong(24)), ...day("2026-10-07", 0, strong(24))];
    expect(dayOpensOn(hours, { date: "2026-10-06", start: 0, end: 23 }, "2026-10-06", 24, 24)).toBe(23);
  });

  it("takes the arrow keys over midnight, and leaves them to the slider inside the day", () => {
    const span = { date: "2026-10-07", start: 24, end: 47 };
    expect(hourPastDay({ key: "ArrowRight" }, 47, span, 72)).toBe(48);
    expect(hourPastDay({ key: "ArrowLeft" }, 24, span, 72)).toBe(23);
    expect(hourPastDay({ key: "ArrowRight" }, 30, span, 72)).toBeNull();
    expect(hourPastDay({ key: "ArrowRight" }, 47, span, 48)).toBeNull();
    expect(hourPastDay({ key: "ArrowLeft" }, 0, { date: "2026-10-06", start: 0, end: 23 }, 72)).toBeNull();
    expect(hourPastDay({ key: "ArrowLeft", altKey: true }, 24, span, 72)).toBeNull();
    expect(hourPastDay({ key: "Tab" }, 47, span, 72)).toBeNull();
  });
});
