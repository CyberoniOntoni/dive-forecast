import { reefFlows } from "./flow-gaps";
import { describe, expect, it } from "vitest";
import { ringSamples, type AtollRing } from "./atoll-ring";
import { alongReportReading } from "./forecast";
import { nowcastGlance } from "./nowcast-glance";
import {
  rimLessGaps,
  GRID_FLOOR_LIMIT_M,
  LAGOON_REF_DEPTH_M,
  lagoonDepthFactor,
  lagoonHours,
  lagoonSink,
  lagoonStrength,
  lagoonVelocity,
  mainAxisDeg,
  rimSources,
  type LagoonSource,
} from "./lagoon-flow";
import type { RimRing } from "./rim";
import type { MarineHour, Report } from "./types";

// A square atoll about 22 km across, centred on 4°N 73.5°E.
const RIM: RimRing = [
  [3.9, 73.4],
  [3.9, 73.6],
  [4.1, 73.6],
  [4.1, 73.4],
  [3.9, 73.4],
];
const TIME = "2026-09-01T00:00";
const centre = { lat: 4.0, lon: 73.5 };
const nearWest = { lat: 4.0, lon: 73.42 }; // about 2 km inside the west rim

/** A source at a point with one flow value at TIME. */
function source(lat: number, lon: number, q: number, weightKm = 1): LagoonSource {
  return { lat, lon, weightKm, flow: new Map([[TIME, q]]) };
}

/** Sources spaced evenly round the square rim, all with the same flow. */
function uniformRim(q: number): LagoonSource[] {
  return ringSamples(RIM).map((sample) => source(sample.on.lat, sample.on.lon, q, 7));
}

describe("lagoon flow from the rim's openings", () => {
  it("spreads the flood inward, away from the nearest rim, and draws it back on the ebb", () => {
    const sink = lagoonSink(nearWest, RIM);
    const flood = lagoonVelocity(nearWest, uniformRim(0.2), TIME, sink)!;
    const ebb = lagoonVelocity(nearWest, uniformRim(-0.2), TIME, sink)!;
    // Away from the west rim is east.
    expect(flood.east).toBeGreaterThan(0);
    expect(ebb.east).toBeLessThan(0);
  });

  it("has almost no filling flow at the centre of a symmetric lagoon", () => {
    const u = lagoonVelocity(centre, uniformRim(0.2), TIME, lagoonSink(centre, RIM))!;
    const off = lagoonVelocity(nearWest, uniformRim(0.2), TIME, lagoonSink(nearWest, RIM))!;
    expect(Math.hypot(u.east, u.north)).toBeLessThan(Math.hypot(off.east, off.north) / 3);
  });

  it("carries the water across from openings running in to openings running out", () => {
    const sources = ringSamples(RIM).map((sample) =>
      source(sample.on.lat, sample.on.lon, sample.on.lon < 73.5 ? 0.2 : sample.on.lon > 73.5 ? -0.2 : 0, 7),
    );
    const u = lagoonVelocity(centre, sources, TIME, lagoonSink(centre, RIM))!;
    expect(u.east).toBeGreaterThan(Math.abs(u.north));
  });

  it("lets a channel close by dominate", () => {
    const site = { lat: 3.92, lon: 73.5 };
    const channel = source(3.9, 73.5, 0.3, 2);
    const u = lagoonVelocity(site, [...uniformRim(0), channel], TIME, lagoonSink(site, RIM))!;
    // The channel runs in at the south rim, so the thila 2 km north of it runs north.
    expect(u.north).toBeGreaterThan(Math.abs(u.east));
  });

  it("has no hour when fewer than half the openings have it", () => {
    const sources = uniformRim(0.1).map((item, index) => (index % 3 === 0 ? item : { ...item, flow: new Map() }));
    expect(lagoonVelocity(centre, sources, TIME)).toBeNull();
  });

  it("counts the half on the rim, so many channel pins neither drop a rim-only hour nor stand in for the rim", () => {
    const rim = uniformRim(0.1);
    const channels = Array.from({ length: rim.length + 4 }, (_, index) => ({ ...source(3.9, 73.5, 0.3, 2), siteId: `c${index}` }));
    const quiet = channels.map((item) => ({ ...item, flow: new Map() }));
    expect(lagoonVelocity(centre, [...rim, ...quiet], TIME)).not.toBeNull();
    expect(lagoonVelocity(centre, [...rim.map((item) => ({ ...item, flow: new Map() })), ...channels], TIME)).toBeNull();
  });
});

describe("rimSources", () => {
  it("puts two openings per ring sample, each standing for its share of the perimeter", () => {
    const samples = ringSamples(RIM);
    const hours: MarineHour[] = Array.from({ length: 72 }, (_, index) => ({
      time: `2026-09-${String(1 + Math.floor(index / 24)).padStart(2, "0")}T${String(index % 24).padStart(2, "0")}:00`,
      seaLevelM: 0.4 * Math.sin((2 * Math.PI * index) / 12.42),
      currentVelocityMs: 0,
      currentDirectionDeg: 0,
    }));
    const ring: AtollRing = {
      samples,
      series: samples.map(() => hours),
      level: hours.map((hour) => ({ time: hour.time, levelM: 0 })),
    };
    const sources = rimSources(ring);
    expect(sources).toHaveLength(2 * samples.length);
    const total = sources.reduce((sum, item) => sum + item.weightKm, 0);
    // The square's perimeter is about 88 km.
    expect(total).toBeGreaterThan(80);
    expect(total).toBeLessThan(95);
  });

  it("pushes the rim the way its side of the atoll faces, not on the outline's normal at the point", () => {
    // A steady current no tide turns: across the normal it runs in, across the side it runs out.
    const samples = ringSamples(RIM).map((sample) => ({ ...sample, inwardDeg: 0, pushDeg: 180 }));
    const hours: MarineHour[] = Array.from({ length: 72 }, (_, index) => ({
      time: `2026-09-${String(1 + Math.floor(index / 24)).padStart(2, "0")}T${String(index % 24).padStart(2, "0")}:00`,
      seaLevelM: 0,
      currentVelocityMs: 0.5,
      currentDirectionDeg: 0,
    }));
    const ring: AtollRing = { samples, series: samples.map(() => hours), level: hours.map((hour) => ({ time: hour.time, levelM: 0 })) };
    const flows = rimSources(ring).flatMap((source) => [...source.flow.values()]);
    expect(flows.length).toBeGreaterThan(0);
    expect(flows.every((flow) => flow < 0)).toBe(true);
    const across = reefFlows(ring, hours[36].time).map((reef) => reef.across!);
    expect(across.length).toBe(samples.length);
    expect(across.every((knots) => knots < 0)).toBe(true);
  });
});

describe("lagoonHours", () => {
  it("projects on the flow's main axis and turns with the tide", () => {
    const times = Array.from({ length: 48 }, (_, index) => `2026-09-0${1 + Math.floor(index / 24)}T${String(index % 24).padStart(2, "0")}:00`);
    const flood = (index: number) => 0.2 * Math.sin((2 * Math.PI * index) / 12.42);
    const sources = ringSamples(RIM).map((sample) => ({
      lat: sample.on.lat,
      lon: sample.on.lon,
      weightKm: 7,
      flow: new Map(times.map((time, index) => [time, flood(index)])),
    }));
    const levels = times.map((time) => ({ time, levelM: 0 }));
    const result = lagoonHours(nearWest, sources, levels, lagoonSink(nearWest, RIM));
    expect(result.axisDeg).not.toBeNull();
    expect(result.axisDeg!).toBeGreaterThanOrEqual(0);
    expect(result.axisDeg!).toBeLessThan(180);
    // The flood spreads east from the west rim: the axis runs east-west.
    expect(Math.abs(result.axisDeg! - 90)).toBeLessThan(20);
    const directions = result.hours.map((hour) => hour.direction);
    expect(new Set(directions).size).toBe(2);
    expect(result.hours.every((hour) => hour.confidence === "low")).toBe(true);
  });

  it("projects on a fixed axis when the site sets one", () => {
    const times = Array.from({ length: 24 }, (_, index) => `2026-09-01T${String(index).padStart(2, "0")}:00`);
    const sources = ringSamples(RIM).map((sample) => ({
      lat: sample.on.lat,
      lon: sample.on.lon,
      weightKm: 7,
      flow: new Map(times.map((time, index) => [time, 0.2 * Math.sin((2 * Math.PI * index) / 12.42)])),
    }));
    const levels = times.map((time) => ({ time, levelM: 0 }));
    const free = lagoonHours(nearWest, sources, levels, lagoonSink(nearWest, RIM));
    const fixed = lagoonHours(nearWest, sources, levels, lagoonSink(nearWest, RIM), 0);
    expect(fixed.axisDeg).toBe(0);
    // The flow here runs east-west, so across it, on a north-south axis, it is weaker every hour.
    const rank = { slack: 0, mild: 1, strong: 2, too_strong: 3 } as const;
    expect(fixed.hours.every((hour, index) => rank[hour.strength] <= rank[free.hours[index].strength])).toBe(true);
    expect(fixed.hours.some((hour, index) => rank[hour.strength] < rank[free.hours[index].strength])).toBe(true);
  });
});

describe("lagoon direction on a site's axis", () => {
  // Water running in at the middle of one side of the atoll spreads straight across it, past the site near that side.
  const inFrom = (lat: number, lon: number, site: { lat: number; lon: number }, axisDeg: number) =>
    lagoonHours(site, [source(lat, lon, 0.2, 7)], [{ time: TIME, levelM: 0 }], undefined, axisDeg).hours.map((hour) => hour.direction);

  it("is incoming when the water runs toward the axis heading, on the compass", () => {
    const north = { lat: 4.08, lon: 73.5 };
    const south = { lat: 3.92, lon: 73.5 };
    const east = { lat: 4.0, lon: 73.58 };
    // From the south side the flow runs north, and so on round the compass.
    expect(inFrom(3.9, 73.5, south, 0)).toEqual(["incoming"]);
    expect(inFrom(4.1, 73.5, north, 0)).toEqual(["outgoing"]);
    expect(inFrom(4.0, 73.4, nearWest, 90)).toEqual(["incoming"]);
    expect(inFrom(4.0, 73.6, east, 90)).toEqual(["outgoing"]);
    // On an axis pointing north-east, north and east are both toward it.
    expect(inFrom(3.9, 73.5, south, 45)).toEqual(["incoming"]);
    expect(inFrom(4.0, 73.4, nearWest, 45)).toEqual(["incoming"]);
    expect(inFrom(4.1, 73.5, north, 45)).toEqual(["outgoing"]);
    // On one pointing south-east, a northward flow runs the other way.
    expect(inFrom(3.9, 73.5, south, 135)).toEqual(["outgoing"]);
    expect(inFrom(4.0, 73.4, nearWest, 135)).toEqual(["incoming"]);
  });

  it("counts only the part of the flow along the axis: a northward flow is very strong due north and slack nearly across", () => {
    const flow = [source(3.9, 73.5, 0.6, 7)];
    const strength = (axisDeg: number) => lagoonHours({ lat: 3.92, lon: 73.5 }, flow, [{ time: TIME, levelM: 0 }], undefined, axisDeg).hours[0].strength;
    expect(strength(0)).toBe("too_strong");
    expect(strength(89)).toBe("slack");
  });
});

describe("lagoon floor depth", () => {
  it("slows a deep floor, never below half, and keeps 1 with no reading", () => {
    expect(lagoonDepthFactor(undefined)).toBe(1);
    expect(lagoonDepthFactor(LAGOON_REF_DEPTH_M)).toBe(1);
    expect(lagoonDepthFactor(2 * LAGOON_REF_DEPTH_M)).toBeCloseTo(0.5);
    expect(lagoonDepthFactor(200)).toBe(0.5);
  });

  it("reads a floor under the grid's satellite limit as that limit, so a saturated reading never runs fast", () => {
    expect(lagoonDepthFactor(12)).toBe(lagoonDepthFactor(GRID_FLOOR_LIMIT_M));
    expect(lagoonDepthFactor(GRID_FLOOR_LIMIT_M)).toBeCloseTo(LAGOON_REF_DEPTH_M / GRID_FLOOR_LIMIT_M);
  });

  it("scales strength, not direction", () => {
    const times = Array.from({ length: 24 }, (_, index) => `2026-09-01T${String(index).padStart(2, "0")}:00`);
    const sources = ringSamples(RIM).map((sample) => ({
      lat: sample.on.lat,
      lon: sample.on.lon,
      weightKm: 7,
      flow: new Map(times.map((time, index) => [time, 0.2 * Math.sin((2 * Math.PI * index) / 12.42)])),
    }));
    const levels = times.map((time) => ({ time, levelM: 0 }));
    const sink = lagoonSink(nearWest, RIM);
    const plain = lagoonHours(nearWest, sources, levels, sink);
    const deep = lagoonHours(nearWest, sources, levels, sink, undefined, 0.5);
    const rank = { slack: 0, mild: 1, strong: 2, too_strong: 3 } as const;
    expect(deep.axisDeg).toBe(plain.axisDeg);
    expect(deep.hours.map((hour) => hour.direction)).toEqual(plain.hours.map((hour) => hour.direction));
    expect(deep.hours.every((hour, index) => rank[hour.strength] <= rank[plain.hours[index].strength])).toBe(true);
    expect(deep.hours.some((hour, index) => rank[hour.strength] < rank[plain.hours[index].strength])).toBe(true);
  });
});

describe("mainAxisDeg and lagoonStrength", () => {
  it("finds the axis of back-and-forth vectors, in [0, 180)", () => {
    expect(mainAxisDeg([{ east: 0, north: 1 }, { east: 0, north: -1 }])).toBeCloseTo(0, 6);
    expect(mainAxisDeg([{ east: 1, north: 0 }, { east: -1, north: 0 }])).toBeCloseTo(90, 6);
    expect(mainAxisDeg([{ east: 1, north: 1 }, { east: -1, north: -1 }])).toBeCloseTo(45, 6);
  });

  it("bands the lagoon flow index", () => {
    expect(lagoonStrength(0.01)).toBe("slack");
    expect(lagoonStrength(0.05)).toBe("mild");
    expect(lagoonStrength(0.12)).toBe("mild");
    expect(lagoonStrength(0.2)).toBe("strong");
    expect(lagoonStrength(0.3)).toBe("too_strong");
  });
});

describe("lagoon reports", () => {
  const base: Report = { id: "r", siteId: "thila", time: "2026-09-02T10:00", direction: "incoming", strength: "mild" };

  it("reads a report by its saved heading", () => {
    expect(alongReportReading({ ...base, alongHeadingDeg: 10 }, 10, "lagoon")).toEqual({ direction: "incoming", directionless: false });
    expect(alongReportReading({ ...base, alongHeadingDeg: 10 }, 170, "lagoon")).toEqual({ direction: "outgoing", directionless: false });
  });

  it("has no reading without one, even from an along-reef model's prediction", () => {
    const predicted: Report["predicted"] = {
      modelVersion: "tide+throughflow+head+alongreef/11",
      nudge: "drift",
      issuedAt: null,
      stale: false,
      bearingDeg: 270,
      bearingSource: "fallback",
      shown: { direction: "incoming", strength: "mild", confidence: "low" },
      modelOnly: null,
    };
    expect(alongReportReading({ ...base, predicted }, 0, "lagoon")).toBeNull();
    expect(alongReportReading({ ...base, predicted }, 0, "wall")).toEqual({ direction: "incoming", directionless: false });
  });
});

describe("lagoon glance", () => {
  it("says which way a lagoon site runs, without calling it a reef", () => {
    const glance = nowcastGlance(
      "Thila",
      {
        siteId: "thila",
        atollId: "a",
        inwardBearingDeg: 270,
        outgoingBearingDeg: null,
        alongHeadingDeg: 90,
        forecastRoute: "lagoon",
        unavailable: false,
        hour: { time: TIME, direction: "incoming", strength: "mild", confidence: "low", levelM: 0 },
      },
      true,
    );
    expect(glance.spoken).toBe("Thila, running E, mild, low confidence");
    expect(glance.arrowBearing).toBe(90);
  });
});

describe("rimLessGaps", () => {
  const at = (lat: number, lon: number, weightKm: number, siteId?: string) => ({ lat, lon, weightKm, flow: new Map<string, number>(), siteId });
  it("takes each gap's width off the nearest rim, spilling to the next, so a stretch counts once", () => {
    const rim = [at(4, 73, 1), at(4, 73.05, 3), at(4, 73.2, 3)];
    const kept = rimLessGaps(rim, [at(4, 73.001, 2.5, "pass"), at(4, 73.2, 0.5)]);
    expect(kept.map((source) => source.weightKm)).toEqual([0, 1.5, 2.5]);
    expect(kept.reduce((sum, source) => sum + source.weightKm, 0) + 3).toBeCloseTo(7);
  });
});
