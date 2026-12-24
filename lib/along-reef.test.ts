import { describe, expect, it } from "vitest";
import {
  ALONG_REEF_TIDE_GAIN,
  alongReefHours,
  alongReefStrength,
  alongReportReading,
  axisReportsOnBearing,
  alongTideGain,
} from "./forecast";
import { replayReports } from "./replay";
import { compassWord, nowcastGlance } from "./nowcast-glance";
import type { SiteNowcast } from "./nowcast";
import { alongReefHeading, crossesRim, flowsAlongReef } from "./site-type";
import type { MarineHour, Report, Site } from "./types";

const M2 = 12.42;

/** Three days of hours: an M2 tide, and a current along north/south of `tide·sin + drift` m/s, plus an east part. */
function series(tideMs: number, driftMs: number, eastMs = 0): MarineHour[] {
  const hours: MarineHour[] = [];
  for (let index = 0; index < 72; index += 1) {
    const day = String(1 + Math.floor(index / 24)).padStart(2, "0");
    const clock = String(index % 24).padStart(2, "0");
    const phase = (2 * Math.PI * index) / M2;
    const north = tideMs * Math.sin(phase) + driftMs;
    hours.push({
      time: `2026-09-${day}T${clock}:00`,
      seaLevelM: 0.5 * Math.sin(phase),
      currentVelocityMs: Math.hypot(north, eastMs),
      currentDirectionDeg: ((Math.atan2(eastMs, north) * 180) / Math.PI + 360) % 360,
    });
  }
  return hours;
}

function turns(directions: readonly string[]): number {
  return directions.slice(1).filter((direction, index) => direction !== directions[index]).length;
}

describe("alongReefHours", () => {
  it("turns with a tidal stream along the reef: toward the heading, then the other way", () => {
    const hours = alongReefHours({ hours: series(0.1, 0), alongHeadingDeg: 0 });
    expect(hours.length).toBeGreaterThan(24);
    const directions = hours.map((hour) => hour.direction);
    expect(directions).toContain("incoming");
    expect(directions).toContain("outgoing");
    // An M2 stream turns about four times a day.
    expect(turns(directions) / (hours.length / 24)).toBeGreaterThan(3);
  });

  it("reads 'incoming' as toward the heading: a stream running south is incoming for a heading of 180", () => {
    const north = alongReefHours({ hours: series(0, 0.3), alongHeadingDeg: 0 });
    const south = alongReefHours({ hours: series(0, 0.3), alongHeadingDeg: 180 });
    expect(north.every((hour) => hour.direction === "incoming")).toBe(true);
    expect(south.every((hour) => hour.direction === "outgoing")).toBe(true);
  });

  it("gives slack for a current straight across the reef", () => {
    const hours = alongReefHours({ hours: series(0, 0, 0.8), alongHeadingDeg: 0 });
    expect(hours.length).toBeGreaterThan(0);
    expect(hours.every((hour) => hour.strength === "slack")).toBe(true);
  });

  it("scales the tide, not the drift: a drift larger than the raw stream still lets it turn", () => {
    // Raw tide 0.1 m/s against 0.2 m/s of drift never turns; scaled by the gain it outruns the drift.
    expect(ALONG_REEF_TIDE_GAIN * 0.1).toBeGreaterThan(0.2);
    const hours = alongReefHours({ hours: series(0.1, 0.2), alongHeadingDeg: 0 });
    const directions = hours.map((hour) => hour.direction);
    expect(turns(directions)).toBeGreaterThan(0);
    // The drift lengthens the way it runs.
    const incoming = directions.filter((direction) => direction === "incoming").length;
    expect(incoming).toBeGreaterThan(directions.length / 2);
  });

  it("keeps the full gain for a smoothed tide and cuts it where the cell already carries a strong stream", () => {
    expect(alongTideGain([0.1, -0.1, 0.1, -0.1])).toBe(3);
    // Once gained, the spread is held to 0.75 m/s: a spread of 0.5 is gained 1.5 times.
    expect(alongTideGain([0.5, -0.5, 0.5, -0.5])).toBeCloseTo(1.5, 9);
    // The spread is a standard deviation: a constant offset in the tidal part does not cut the gain.
    // (Root-mean-square about zero would read 0.51 here and cut it to about 1.5.)
    expect(alongTideGain([0.6, 0.4, 0.6, 0.4])).toBe(ALONG_REEF_TIDE_GAIN);
    // Never below 1: a stream already past the spread is left as it is.
    expect(alongTideGain([2, -2])).toBe(1);
    // Kudarah's cell: a 1.3 m/s tidal stream reads very strong only at its peaks. At ×3 it would be over 1.3 m/s
    // whenever the stream passes a third of its peak, about four hours in five.
    const hours = alongReefHours({ hours: series(1.3, 0), alongHeadingDeg: 0 });
    const veryStrong = hours.filter((hour) => hour.strength === "too_strong").length;
    expect(veryStrong).toBeLessThan(hours.length / 4);
  });

  it("lets a drift stronger than the scaled tide hold one way", () => {
    const hours = alongReefHours({ hours: series(0.05, 0.4), alongHeadingDeg: 0 });
    expect(hours.every((hour) => hour.direction === "incoming")).toBe(true);
  });

  it("is always low confidence and keeps the tide level", () => {
    const hours = alongReefHours({ hours: series(0.1, 0), alongHeadingDeg: 0 });
    expect(hours.every((hour) => hour.confidence === "low")).toBe(true);
    expect(hours.some((hour) => hour.levelM > 0.3)).toBe(true);
  });
});

describe("alongReefStrength", () => {
  it("bands the along-reef index", () => {
    expect(alongReefStrength(0.1)).toBe("slack");
    expect(alongReefStrength(0.3)).toBe("mild");
    expect(alongReefStrength(0.7)).toBe("strong");
    expect(alongReefStrength(1.2)).toBe("strong");
    expect(alongReefStrength(1.4)).toBe("too_strong");
  });
});

describe("flowsAlongReef", () => {
  const wall = { id: "wall", name: "Long Wall", siteType: "outer-reef" as const, atollId: "a", lat: 4, lon: 73.5 };
  const pass = (lat: number, atollId = "a"): Pick<Site, "id" | "siteType" | "atollId" | "lat" | "lon"> => ({
    id: `pass-${lat}-${atollId}`,
    siteType: "pass",
    atollId,
    lat,
    lon: 73.5,
  });

  it("takes outer walls, not corners, passes, thilas or lagoon sites", () => {
    expect(flowsAlongReef(wall)).toBe(true);
    // The type decides, not the name: a channel corner follows its channel, a wall named "Corner" runs along.
    expect(flowsAlongReef({ ...wall, siteType: "corner", name: "Cocoa Corner" })).toBe(false);
    expect(flowsAlongReef({ ...wall, name: "Cocoa Corner" })).toBe(true);
    expect(flowsAlongReef({ ...wall, siteType: "pass" })).toBe(false);
    expect(flowsAlongReef({ ...wall, siteType: "channel-thila" })).toBe(false);
    expect(flowsAlongReef({ ...wall, siteType: "lagoon" })).toBe(false);
    expect(flowsAlongReef({ ...wall, siteType: undefined })).toBe(false);
  });

  it("leaves a wall in a channel's funnel across the rim", () => {
    // 0.5 km from a pass in the same atoll: the channel's draw takes over.
    expect(flowsAlongReef(wall, [pass(4.0045)])).toBe(false);
    // 1.1 km away, or in another atoll, it is an open wall.
    expect(flowsAlongReef(wall, [pass(4.01)])).toBe(true);
    expect(flowsAlongReef(wall, [pass(4.0045, "b")])).toBe(true);
  });

  it("runs a wall the owner marks alongReef along the reef even in a channel's funnel, and nothing else", () => {
    expect(flowsAlongReef({ ...wall, alongReef: true }, [pass(4.0045)])).toBe(true);
    expect(crossesRim({ ...wall, alongReef: true }, [pass(4.0045)])).toBe(false);
    expect(flowsAlongReef({ ...wall, siteType: "pass", alongReef: true }, [pass(4.0045)])).toBe(false);
  });

  it("never lets a site that shows another's forecast cross the rim itself, unless the follow fails", () => {
    const channel = { ...pass(4.02), id: "kondey-kandu" };
    const follower = { ...wall, siteType: "pass" as const, flowFromSiteId: "kondey-kandu" };
    expect(crossesRim({ ...wall, siteType: "pass" })).toBe(true);
    expect(crossesRim(follower, [channel])).toBe(false);
    // A missing target, one in another atoll, an app pin or a follower itself is not followed: the pin stays a channel.
    expect(crossesRim(follower, [])).toBe(true);
    expect(crossesRim(follower, [{ ...channel, atollId: "b" }])).toBe(true);
    expect(crossesRim(follower, [{ ...channel, sourceUrl: "user" }])).toBe(true);
    expect(crossesRim(follower, [{ ...channel, flowFromSiteId: "other" }])).toBe(true);
    // Only a channel can be followed: not a lagoon site or a wall.
    expect(crossesRim(follower, [{ ...channel, siteType: "lagoon" }])).toBe(true);
    expect(crossesRim(follower, [{ ...channel, siteType: "outer-reef" }])).toBe(true);
  });

  it("adds no channel funnel for a pin that shows a pass's forecast", () => {
    const channel = { ...pass(4.02), id: "kondey-kandu" };
    const follower = { ...pass(4.0045), id: "garden", flowFromSiteId: "kondey-kandu" };
    expect(flowsAlongReef(wall, [channel, follower])).toBe(true);
    expect(flowsAlongReef(wall, [channel, { ...follower, flowFromSiteId: undefined }])).toBe(false);
  });

  it("turns the inward bearing 90° clockwise for the reef heading", () => {
    expect(alongReefHeading(0)).toBe(90);
    expect(alongReefHeading(300)).toBe(30);
  });
});

describe("along-reef glance", () => {
  function glance(direction: "incoming" | "outgoing", strength: "mild" | "too_strong" = "mild") {
    const nowcast: SiteNowcast = {
      siteId: "wall",
      atollId: "a",
      inwardBearingDeg: 270,
      outgoingBearingDeg: null,
      forecastRoute: "along-reef",
      alongHeadingDeg: 0,
      unavailable: false,
      hour: { time: "2026-09-23T10:00", direction, strength, confidence: "low", levelM: 0.1 },
    };
    return nowcastGlance("Wall", nowcast, true);
  }

  it("names compass points", () => {
    expect(compassWord(0)).toBe("N");
    expect(compassWord(44)).toBe("NE");
    expect(compassWord(200)).toBe("S");
    expect(compassWord(-30)).toBe("NW");
  });

  it("points along the reef and says which way, in a neutral colour", () => {
    expect(glance("incoming").arrowBearing).toBe(0);
    expect(glance("incoming").way).toBe("running N");
    expect(glance("outgoing").arrowBearing).toBe(180);
    expect(glance("outgoing").spoken).toBe("Wall, running S along the reef, mild, low confidence");
    expect(glance("incoming").color).toBe("var(--foam)");
    expect(glance("incoming", "too_strong").color).toBe("var(--stop)");
  });
});

describe("alongReportReading", () => {
  const base: Report = {
    id: "r",
    siteId: "wall",
    time: "2026-09-02T10:00",
    direction: "incoming",
    strength: "mild",
  };
  const predicted = (modelVersion: string, bearingDeg: number): Report["predicted"] => ({
    modelVersion,
    nudge: "drift",
    issuedAt: null,
    stale: false,
    bearingDeg,
    bearingSource: "rim-derived",
    shown: { direction: "incoming", strength: "mild", confidence: "low" },
    modelOnly: null,
  });

  it("keeps the direction while the saved heading still matches", () => {
    expect(alongReportReading({ ...base, alongHeadingDeg: 10 }, 350)).toEqual({ direction: "incoming", directionless: false });
  });

  it("flips it when the reef heading has turned round since the report", () => {
    expect(alongReportReading({ ...base, alongHeadingDeg: 0 }, 180)).toEqual({ direction: "outgoing", directionless: false });
    expect(alongReportReading({ ...base, alongHeadingDeg: 0 }, 135)).toEqual({ direction: "outgoing", directionless: false });
  });

  it("gives no direction for a heading square across today's axis, only strength", () => {
    // A wall report (heading = bearing + 90) read against the channel's inward bearing: 89°, 90° and 91° apart used to
    // read incoming, incoming and outgoing.
    for (const axis of [29, 30, 31]) {
      expect(alongReportReading({ ...base, alongHeadingDeg: 120 }, axis, "lagoon")).toEqual({ direction: "incoming", directionless: true });
    }
    expect(alongReportReading({ ...base, alongHeadingDeg: 0 }, 61)).toEqual({ direction: "incoming", directionless: true });
    expect(alongReportReading({ ...base, alongHeadingDeg: 0 }, 119)).toEqual({ direction: "incoming", directionless: true });
    // Up to 60° either side of the axis or its opposite still reads.
    expect(alongReportReading({ ...base, alongHeadingDeg: 0 }, 60)).toEqual({ direction: "incoming", directionless: false });
    expect(alongReportReading({ ...base, alongHeadingDeg: 0 }, 120)).toEqual({ direction: "outgoing", directionless: false });
    // No saved heading at all is no reading, not a directionless one.
    expect(alongReportReading(base, 0, "lagoon")).toBeNull();
  });

  it("keeps square-across reports on the channel model for their strength only", () => {
    const square = { ...base, strength: "too_strong" as const, alongHeadingDeg: 120 };
    expect(axisReportsOnBearing([square], 30)).toEqual([{ ...square, directionless: true }]);
    // No saved heading, or an unreadable one, was filed on the channel model: kept as filed.
    expect(axisReportsOnBearing([base], 30)).toEqual([base]);
    expect(axisReportsOnBearing([{ ...base, alongHeadingDeg: Number.NaN }], 30)).toEqual([{ ...base, alongHeadingDeg: Number.NaN }]);
    expect(axisReportsOnBearing([{ ...base, alongHeadingDeg: 210 }], 30)[0].direction).toBe("outgoing");
  });

  it("falls back to the bearing in an along-reef prediction", () => {
    // Bearing 270 means the reef heading was 0.
    expect(alongReportReading({ ...base, predicted: predicted("tide+throughflow+alongreef/8", 270) }, 0)).toEqual({ direction: "incoming", directionless: false });
    expect(alongReportReading({ ...base, predicted: predicted("tide+throughflow+alongreef/9", 270) }, 180)).toEqual({ direction: "outgoing", directionless: false });
  });

  it("has no reading for a report filed when walls were forecast into and out of the atoll", () => {
    expect(alongReportReading({ ...base, predicted: predicted("tide+throughflow/7", 270) }, 0)).toBeNull();
    expect(alongReportReading(base, 0)).toBeNull();
  });

  it("has no reading for an in/out report filed from model 21 on, when the site was still a channel", () => {
    // From 21 a wall report saves its heading, so a later one without was filed into or out of the atoll.
    expect(alongReportReading({ ...base, predicted: predicted("tide+throughflow+alongreef/20", 270) }, 0)).toEqual({ direction: "incoming", directionless: false });
    expect(alongReportReading({ ...base, predicted: predicted("tide+throughflow+head+alongreef+lagoon+strait/21", 270) }, 0)).toBeNull();
    expect(alongReportReading({ ...base, predicted: predicted("tide+throughflow+head+alongreef+lagoon+strait/28", 270) }, 0)).toBeNull();
  });
});

describe("replay at a wall", () => {
  it("scores reports with the along-reef forecast, read against the reef heading", () => {
    const hours = series(0, 0.3);
    const at = hours[30].time;
    const right: Report = { id: "a", siteId: "w", time: at, direction: "incoming", strength: "mild", alongHeadingDeg: 0 };
    // The same water reported against a heading that has since turned round.
    const turned: Report = { ...right, id: "b", direction: "outgoing", alongHeadingDeg: 180 };
    const old: Report = { ...right, id: "c", alongHeadingDeg: undefined };
    const result = replayReports({ hours, inwardBearingDeg: 270, reports: [right, turned, old], alongHeadingDeg: 0 });
    expect(result.metrics.totalReports).toBe(2);
    expect(result.metrics.directionalAccuracyPct).toBe(100);
    // Before any report pulls it, too: the wall's own model, not the channel's, which has no tide here to run on.
    expect(result.metrics).toMatchObject({ flowReports: 2, modelDirectionReports: 2, missedFlowReports: 0 });
  });
});
