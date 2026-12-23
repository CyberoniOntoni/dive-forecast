import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { inwardBearingDeg, resolveBearing } from "./bearing";
import { allRims, nearestRimWithin, parseRims, pointInRing, rimFilePresent, rimForAtoll, rimInwardBearing, rimSideBearing, type RimRing } from "./rim";
import type { Catalog, Site } from "./types";

// A 0.2 degree square centered on the origin, closed.
const SQUARE: RimRing = [
  [-0.1, -0.1],
  [-0.1, 0.1],
  [0.1, 0.1],
  [0.1, -0.1],
  [-0.1, -0.1],
];

function pin(lat: number, lon: number, extra: Partial<Site> = {}): Site {
  return { id: "pin", name: "pin", atollId: "square", lat, lon, sourceUrl: "https://example.com/seed", ...extra };
}

describe("rimInwardBearing", () => {
  it("points a west-rim pin east and an east-rim pin west", () => {
    expect(rimInwardBearing(pin(0, -0.099), SQUARE)).toBeCloseTo(90, 0);
    expect(rimInwardBearing(pin(0, 0.099), SQUARE)).toBeCloseTo(270, 0);
  });

  it("points a north-rim pin south and a south-rim pin north", () => {
    expect(rimInwardBearing(pin(0.099, 0), SQUARE)).toBeCloseTo(180, 0);
    expect(rimInwardBearing(pin(-0.099, 0), SQUARE)).toBeCloseTo(0, 0);
  });

  it("is the same on a reversed ring", () => {
    const reversed = [...SQUARE].reverse();
    expect(rimInwardBearing(pin(0, -0.099), reversed)).toBeCloseTo(90, 0);
  });

  it("returns null for a pin far from the rim", () => {
    expect(rimInwardBearing(pin(0, 0), SQUARE)).toBeNull();
  });
});

describe("resolveBearing with a rim", () => {
  const outside = { lat: 0, lon: 5 };

  it("prefers an override, then the rim, then the heuristic", () => {
    const onRim = pin(0, -0.099);
    expect(resolveBearing({ ...onRim, inwardBearingDeg: 12 }, [onRim], outside, SQUARE)).toEqual({
      deg: 12,
      source: "override",
    });
    const derived = resolveBearing(onRim, [onRim], outside, SQUARE);
    expect(derived.source).toBe("rim-derived");
    expect(derived.deg).toBeCloseTo(90, 0);
    const inland = pin(0, 0);
    expect(resolveBearing(inland, [inland], outside, SQUARE).source).toBe("fallback");
  });

  it("keeps the heuristic when no rim is given", () => {
    const onRim = pin(0, -0.099);
    expect(resolveBearing(onRim, [onRim], outside).source).toBe("fallback");
  });

  it("does not depend on which other sites are in the atoll", () => {
    const site = pin(0, -0.099);
    const alone = inwardBearingDeg(site, [site], outside, SQUARE);
    const crowded = inwardBearingDeg(site, [site, pin(0.05, 0.05, { id: "a" }), pin(-0.05, 0.05, { id: "b" })], outside, SQUARE);
    expect(crowded).toBeCloseTo(alone, 9);
  });
});

describe("parseRims", () => {
  const ring = (points: unknown) => JSON.stringify({ rims: { "1": points } });

  it("keeps closed rings of [lat, lon] pairs", () => {
    expect(parseRims(ring(SQUARE)).get("1")).toEqual(SQUARE);
    expect(parseRims(JSON.stringify({})).size).toBe(0);
  });

  it("throws on invalid JSON instead of passing for a missing file", () => {
    expect(() => parseRims("{ rims: ")).toThrow();
  });

  it("throws on a ring of the wrong shape", () => {
    // GeoJSON polygon coordinates nest one level deeper.
    expect(() => parseRims(ring([SQUARE]))).toThrow(/way 1/);
    expect(() => parseRims(ring({ type: "Polygon", coordinates: [SQUARE] }))).toThrow(/way 1/);
    expect(() => parseRims(ring(SQUARE.slice(0, -1)))).toThrow(/not closed/);
    expect(() => parseRims(ring([[0, 0], [0, 1], [0, 0]]))).toThrow(/fewer than four/);
    expect(() => parseRims(ring([[0, 0], [0, "1"], [1, 1], [0, 0]]))).toThrow(/point 1/);
    expect(() => parseRims(ring([[0, 0], [0, 200], [1, 1], [0, 0]]))).toThrow(/point 1/);
    expect(() => parseRims(JSON.stringify({ rims: [] }))).toThrow(/not an object/);
  });
});

describe("flow-only outlines", () => {
  it("are read apart, found for their atoll and left out of allRims", () => {
    const text = JSON.stringify({ rims: { "1": SQUARE }, flowRims: { "2": SQUARE } });
    expect([...parseRims(text).keys()]).toEqual(["1"]);
    expect([...parseRims(text, "flowRims").keys()]).toEqual(["2"]);
    // Thiladhunmathi is flow-only: its outline is there for the flow layer, not for the sea state or the boat route.
    const catalog = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "sites.json"), "utf8")) as Catalog;
    const north = catalog.atolls.find((atoll) => atoll.id === "thiladhunmathi")!;
    expect(north.flowOnly).toBe(true);
    expect(rimForAtoll(north)).not.toBeNull();
    expect(allRims().has("671807028")).toBe(false);
  });
});

describe("rimForAtoll", () => {
  it("throws for a ring far from its atoll, as swapped coordinates would be", () => {
    const atoll = { id: "far", rimSourceUrl: "https://www.openstreetmap.org/way/671807029", oceanLat: 73.5, oceanLon: 5.2 };
    expect(() => rimForAtoll(atoll as never)).toThrow(/swapped/);
  });

  it("finds the stored rim file", () => {
    expect(rimFilePresent()).toBe(true);
  });
});

// Fuvahmulah's outline is the island's coastline; the Farikede sites sit on the reef plateau that runs on 2 km south of
// it, outside the outline, with bearings measured on imagery.
const THIN_OUTLINE_SITES = new Set(["farikede-faru", "farikede-plateau", "kudhu-falhagando"]);

describe("seeded catalog bearings", () => {
  const catalog = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "data", "sites.json"), "utf8"),
  ) as Catalog;

  it("has a stored rim for every atoll", () => {
    for (const atoll of catalog.atolls) {
      expect(rimForAtoll(atoll), atoll.id).not.toBeNull();
    }
  });

  it("points every seeded site into its atoll, one km along the inward bearing", () => {
    for (const site of catalog.sites) {
      if (THIN_OUTLINE_SITES.has(site.id)) continue;
      const atoll = catalog.atolls.find((item) => item.id === site.atollId)!;
      const rim = rimForAtoll(atoll)!;
      const { deg } = resolveBearing(site, catalog.sites, { lat: atoll.oceanLat, lon: atoll.oceanLon }, rim);
      const radians = (deg * Math.PI) / 180;
      const lat = site.lat + (Math.cos(radians) * 1) / 110.57;
      const lon = site.lon + (Math.sin(radians) * 1) / (111.32 * Math.cos((site.lat * Math.PI) / 180));
      expect(pointInRing(lat, lon, rim), `${site.id} at ${deg.toFixed(0)} deg`).toBe(true);
    }
  });
});

describe("rimSideBearing", () => {
  it("points inward from every side, whichever way the ring is walked", () => {
    for (const ring of [SQUARE, [...SQUARE].reverse()]) {
      expect(rimSideBearing(pin(0, -0.099), ring)).toBeCloseTo(90, 0);
      expect(rimSideBearing(pin(-0.099, 0), ring)! % 360).toBeCloseTo(0, 0);
      // The corner where the ring starts and ends reads both its sides.
      expect(rimSideBearing(pin(-0.1, -0.1), ring)).toBeCloseTo(45, 0);
    }
  });

  it("hardly follows a short tilted line across a gap, which the normal at the pin does", () => {
    // 3.3 km of the south side, 28 degrees off it.
    const tilted: RimRing = [[-0.1, -0.1], [-0.108, -0.015], [-0.092, 0.015], [-0.1, 0.1], [0.1, 0.1], [0.1, -0.1], [-0.1, -0.1]];
    const off = (deg: number | null) => Math.min(deg!, 360 - deg!);
    expect(off(rimInwardBearing(pin(-0.1, 0), tilted))).toBeGreaterThan(20);
    expect(off(rimSideBearing(pin(-0.1, 0), tilted))).toBeLessThan(15);
  });
});

describe("nearestRimWithin", () => {
  const square: RimRing = [
    [4.0, 73.4],
    [4.1, 73.4],
    [4.1, 73.5],
    [4.0, 73.5],
    [4.0, 73.4],
  ];

  it("finds the nearest outline point inside the reach", () => {
    const foot = nearestRimWithin({ lat: 4.05, lon: 73.51 }, [square], 3);
    expect(foot?.lat).toBeCloseTo(4.05, 6);
    expect(foot?.lon).toBeCloseTo(73.5, 6);
    expect(foot?.km).toBeCloseTo(1.11, 2);
  });

  it("is null when every outline is out of reach", () => {
    expect(nearestRimWithin({ lat: 4.05, lon: 73.53 }, [square], 3)).toBeNull();
  });
});
