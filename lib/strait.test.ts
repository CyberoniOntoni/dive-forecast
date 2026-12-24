import { describe, expect, it } from "vitest";
import { straitFlow, straitHours, straitStrength } from "./forecast";
import { crossesRim, straitHeading } from "./site-type";
import { readCatalog } from "./store";
import type { MarineHour } from "./types";

const M2 = 12.42;

/** Three days: an M2 tide of the given amplitude, and a steady drift toward `driftDeg` at `driftMs`. */
function series(tideAmplitudeM: number, driftMs: number, driftDeg = 90): MarineHour[] {
  return Array.from({ length: 72 }, (_, index) => ({
    time: `2026-09-${String(1 + Math.floor(index / 24)).padStart(2, "0")}T${String(index % 24).padStart(2, "0")}:00`,
    seaLevelM: tideAmplitudeM * Math.sin((2 * Math.PI * index) / M2),
    currentVelocityMs: driftMs,
    currentDirectionDeg: driftDeg,
  }));
}

describe("straitHeading", () => {
  it("points the strait's axis east, whichever side of the strait the wall is on", () => {
    // South wall (faces north, inward bearing ~180): the reef line runs west, flipped to east.
    expect(straitHeading(180)).toBe(90);
    // North wall (faces south, inward bearing ~0): the reef line already runs east.
    expect(straitHeading(0)).toBe(90);
    expect(straitHeading(171)).toBeCloseTo(81, 6);
  });
});

describe("strait flow", () => {
  it("runs east on the rising tide and west on the falling tide when there is no drift", () => {
    const flow = straitFlow({ hours: series(0.5, 0), axisDeg: 90 });
    const rising = flow.filter((hour) => hour.slope > 0.1);
    const falling = flow.filter((hour) => hour.slope < -0.1);
    expect(rising.length).toBeGreaterThan(0);
    expect(rising.every((hour) => hour.speedMs > 0)).toBe(true);
    expect(falling.every((hour) => hour.speedMs < 0)).toBe(true);
  });

  it("lets the SW monsoon drift hold it east through a neap ebb, and the NE drift west through a flood", () => {
    const sw = straitHours({ hours: series(0.2, 0.25, 90), axisDeg: 90 });
    expect(sw.every((hour) => hour.direction === "incoming")).toBe(true);
    const ne = straitHours({ hours: series(0.2, 0.25, 270), axisDeg: 90 });
    expect(ne.every((hour) => hour.direction === "outgoing")).toBe(true);
  });

  it("rips on a spring flood with the monsoon: very strong", () => {
    const spring = straitHours({ hours: series(0.55, 0.3, 90), axisDeg: 90 });
    expect(spring.some((hour) => hour.strength === "too_strong")).toBe(true);
  });

  it("adds 2.5 m/s per metre an hour of tide slope, by its eastward share, to 3.5 times the drift along the strait", () => {
    const along = straitFlow({ hours: series(0.5, 0.2), axisDeg: 90 });
    expect(along.length).toBeGreaterThan(24);
    for (const hour of along) expect(hour.speedMs).toBeCloseTo(2.5 * hour.slope + 0.7, 9);
    // An axis turned 60° from east takes half of each.
    for (const hour of straitFlow({ hours: series(0.5, 0.2), axisDeg: 30 })) expect(hour.speedMs).toBeCloseTo(1.25 * hour.slope + 0.35, 9);
  });

  it("bands real speeds in m/s: mild from 0.2, strong from 0.6, very strong from 1.3", () => {
    expect([0.19, 0.2, 0.59, 0.6, 1.29, 1.3].map(straitStrength)).toEqual(["slack", "mild", "mild", "strong", "strong", "too_strong"]);
  });

  it("is always low confidence", () => {
    expect(straitHours({ hours: series(0.4, 0.1), axisDeg: 90 }).every((hour) => hour.confidence === "low")).toBe(true);
  });
});

describe("the Vaadhoo Kandu walls", () => {
  const catalog = readCatalog();
  const strait = catalog.sites.filter((site) => site.siteType === "strait-wall").map((site) => site.id).sort();

  it("are the walls the owner named, set by hand", () => {
    // Coral Garden and Vaadhoo House Reef sit inside their own channels, so they are passes (lib/site-classes.test.ts).
    expect(strait).toEqual(
      ["cathedral", "embudhoo-canyon", "hans-hass-place", "lions-head", "old-shark-point", "vaadhoo-caves", "velassaru-caves"].sort(),
    );
    for (const site of catalog.sites.filter((item) => item.siteType === "strait-wall")) {
      expect(site.siteTypeSource).toBe("manual");
    }
  });

  it("do not count as channels or lagoon openings", () => {
    for (const site of catalog.sites.filter((item) => item.siteType === "strait-wall")) {
      expect(crossesRim(site, catalog.sites)).toBe(false);
    }
  });
});
