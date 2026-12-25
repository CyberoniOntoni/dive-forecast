import { describe, expect, it } from "vitest";
import { addWallHours, encodeWeek, wallHoursBetween, weekHour, weekLength } from "./nowcast-week";
import { STRENGTHS, type Confidence, type Direction, type HourForecast } from "./types";

const DIRECTIONS: Direction[] = ["incoming", "outgoing"];
const CONFIDENCES: Confidence[] = ["low", "medium", "high"];

describe("encodeWeek", () => {
  it("gives back every kind of hour as it was", () => {
    const hours: HourForecast[] = DIRECTIONS.flatMap((direction) =>
      STRENGTHS.flatMap((strength) => CONFIDENCES.map((confidence) => ({ direction, strength, confidence }))),
    ).map((hour, at) => ({ ...hour, time: addWallHours("2026-12-30T22:00", at), levelM: 0.1 }));
    const week = encodeWeek(hours);
    expect(week.from).toBe("2026-12-30T22:00");
    expect(week.codes).toHaveLength(24);
    for (const { time, direction, strength, confidence } of hours) {
      expect(weekHour(week, time)).toEqual({ direction, strength, confidence });
    }
  });

  it("has no forecast in a gap, before the first hour, after the last, or with no hours", () => {
    const hour = { direction: "incoming", strength: "mild", confidence: "low", levelM: 0 } as const;
    const week = encodeWeek([
      { ...hour, time: "2026-12-26T00:00" },
      { ...hour, time: "2026-12-26T03:00" },
    ]);
    expect(week.codes).toHaveLength(4);
    expect(weekHour(week, "2026-12-26T03:00")).toEqual({ direction: "incoming", strength: "mild", confidence: "low" });
    for (const wall of ["2026-12-25T23:00", "2026-12-26T01:00", "2026-12-26T04:00"]) expect(weekHour(week, wall)).toBeNull();
    expect(weekHour(encodeWeek([]), "2026-12-26T00:00")).toBeNull();
  });
});

describe("weekLength", () => {
  it("counts from the start of today to the last hour any site has", () => {
    const sites = [
      { from: "2026-12-25T00:00", codes: "a".repeat(48) },
      { from: "2026-12-26T00:00", codes: "a".repeat(30) },
      { from: null, codes: "" },
    ];
    expect(weekLength(sites, "2026-12-26")).toBe(30);
    expect(weekLength([], "2026-12-26")).toBe(0);
  });
});

describe("wall hours", () => {
  it("count across midnight and the year", () => {
    expect(addWallHours("2026-12-31T23:00", 1)).toBe("2027-01-01T00:00");
    expect(wallHoursBetween("2026-12-31T23:00", "2027-01-01T02:00")).toBe(3);
  });
});
