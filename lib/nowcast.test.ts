import { describe, expect, it } from "vitest";
import {
  nearestForecastHour,
  nowcastHourWall,
  nowcastInputs,
  nowcastsFor,
  nowcastSites,
  type SiteNowcast,
} from "./nowcast";
import { UNSEEDED_ATOLL_ID, type HourForecast } from "./types";

const hours: HourForecast[] = [
  {
    time: "2026-09-23T10:00",
    direction: "incoming",
    strength: "mild",
    confidence: "low",
    levelM: 0.1,
  },
  {
    time: "2026-09-23T11:00",
    direction: "outgoing",
    strength: "strong",
    confidence: "low",
    levelM: -0.1,
  },
];

describe("nearestForecastHour", () => {
  it("returns null when there are no hours", () => {
    expect(nearestForecastHour([], "2026-09-23T10:20")).toBeNull();
  });

  it("picks 10:00 at 10:20 and 11:00 at 10:40", () => {
    expect(nearestForecastHour(hours, "2026-09-23T10:20")?.time).toBe("2026-09-23T10:00");
    expect(nearestForecastHour(hours, "2026-09-23T10:40")?.time).toBe("2026-09-23T11:00");
  });

  // W8
  it("returns null when a lone hour is 3 hours away", () => {
    expect(nearestForecastHour(hours.slice(0, 1), "2026-09-23T13:00")).toBeNull();
  });
});

describe("nowcastHourWall", () => {
  it("gives the hour a nowcast shows: the nearest, the earlier at half past", () => {
    expect(nowcastHourWall("2026-09-23T10:20")).toBe("2026-09-23T10:00");
    expect(nowcastHourWall("2026-09-23T10:30")).toBe("2026-09-23T10:00");
    expect(nowcastHourWall("2026-09-23T10:31")).toBe("2026-09-23T11:00");
    expect(nowcastHourWall("2026-09-23T23:45")).toBe("2026-09-24T00:00");
  });

  it("picks the same hour as nearestForecastHour where the series holds every hour", () => {
    for (const wall of ["2026-09-23T10:05", "2026-09-23T10:30", "2026-09-23T10:50"]) {
      expect(nearestForecastHour(hours, nowcastHourWall(wall))?.time).toBe(nearestForecastHour(hours, wall)?.time);
    }
  });
});

describe("nowcastSites", () => {
  it("gives a site with no atoll no bearing and no forecast", async () => {
    const pin = { id: "pin", name: "Pin", atollId: UNSEEDED_ATOLL_ID, lat: 5.2, lon: 72.95, sourceUrl: "user" };
    const [nowcast] = await nowcastSites([pin], [], "2026-09-23T10:00");
    expect(nowcast.inwardBearingDeg).toBeNull();
    expect(nowcast.bearingSource).toBeNull();
    expect(nowcast.unavailable).toBe(true);
    expect(nowcast.hour).toBeNull();
  });
});

describe("nowcastsFor", () => {
  const pin = { id: "pin", name: "Pin", atollId: UNSEEDED_ATOLL_ID, lat: 5.2, lon: 72.95, sourceUrl: "user" };

  it("hands back a kept nowcast as it is, and makes the rest", async () => {
    const other = { ...pin, id: "other" };
    const kept = { siteId: "pin", unavailable: false } as SiteNowcast;
    const [first, second] = await nowcastsFor(nowcastInputs([pin, other]), [], "2026-09-23T10:00", {}, new Map([["pin", kept]]));
    expect(first).toEqual({ nowcast: kept, week: null, reads: null });
    expect(first.nowcast).toBe(kept);
    expect(second.nowcast.siteId).toBe("other");
    expect(second.nowcast.unavailable).toBe(true);
    // A made one comes with what its load read: a site with no atoll reads nothing.
    expect(second.reads).toEqual({ oldest: Number.POSITIVE_INFINITY, incomplete: false });
  });

  it("stamps a site by itself and its reports: an edit to what the forecast reads changes the stamp", () => {
    const [same] = nowcastInputs([pin]);
    expect(nowcastInputs([pin])[0].stamp).toBe(same.stamp);
    expect(nowcastInputs([{ ...pin, lat: 5.21 }])[0].stamp).not.toBe(same.stamp);
    expect(nowcastInputs([{ ...pin, sourceUrl: "https://example.org" }])[0].stamp).not.toBe(same.stamp);
    // The dive depth sizes a channel measured on the Atlas or a reef gap (sectionInput), so it is a forecast input.
    expect(nowcastInputs([{ ...pin, diveMaxM: 18 }])[0].stamp).not.toBe(same.stamp);
  });

  it("leaves what only the site page shows out of the stamp", () => {
    const [same] = nowcastInputs([pin]);
    const edited = { ...pin, name: "Pin, renamed", description: "A new text", photos: [], diveTopM: 5 };
    expect(nowcastInputs([edited])[0].stamp).toBe(same.stamp);
  });
});
