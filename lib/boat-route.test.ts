import { describe, expect, it } from "vitest";
import { pointInRing, type RimRing } from "./rim";
import { forCellsOnLine, planRoute, type RouteShapes } from "./boat-route";

/** A closed box ring, [lat, lon]. */
function box(south: number, west: number, north: number, east: number): RimRing {
  return [
    [south, west],
    [north, west],
    [north, east],
    [south, east],
    [south, west],
  ];
}

const NONE: RouteShapes = { blockers: [], rims: [], gaps: [] };
/** An atoll outline 11 km a side; its east edge runs along 73.5. */
const ATOLL = box(4.0, 73.4, 4.1, 73.5);
const EAST_GAP = { lat: 4.05, lon: 73.5, widthM: 400, shallow: false };

/** True when a leg of the route passes through the ring (sampled every ~10 m). */
function crosses(points: readonly [number, number][], ring: RimRing): boolean {
  for (let index = 0; index + 1 < points.length; index += 1) {
    const [lat1, lon1] = points[index];
    const [lat2, lon2] = points[index + 1];
    const steps = Math.ceil(Math.hypot(lat2 - lat1, lon2 - lon1) / 0.0001);
    for (let step = 0; step <= steps; step += 1) {
      if (pointInRing(lat1 + ((lat2 - lat1) * step) / steps, lon1 + ((lon2 - lon1) * step) / steps, ring)) return true;
    }
  }
  return false;
}

describe("planRoute", () => {
  it("goes straight across open water", () => {
    const route = planRoute({ lat: 4.0, lon: 73.4 }, { lat: 4.03, lon: 73.43 }, NONE);
    expect(route.routed).toBe(true);
    expect(route.points).toHaveLength(2);
    expect(route.lengthKm).toBeCloseTo(route.directKm, 6);
  });

  it("goes round an island in the way and keeps off it", () => {
    const island = box(4.01, 73.41, 4.02, 73.42);
    const route = planRoute({ lat: 4.015, lon: 73.40 }, { lat: 4.015, lon: 73.43 }, { ...NONE, islands: [island] });
    expect(route.routed).toBe(true);
    expect(crosses(route.points, island)).toBe(false);
    expect(route.lengthKm).toBeGreaterThan(route.directKm);
    expect(route.lengthKm).toBeLessThan(route.directKm * 1.5);
  });

  it("goes round an island to a site right against its far shore", () => {
    // 220 m wide and 2.2 km long: from the east, the short way to a pin 20 m off the west shore is over the beach.
    const island = box(4.01, 73.418, 4.03, 73.42);
    const site = { lat: 4.02, lon: 73.4178 };
    for (const [from, to] of [[{ lat: 4.02, lon: 73.43 }, site], [site, { lat: 4.02, lon: 73.43 }]]) {
      const route = planRoute(from, to, { ...NONE, islands: [island] });
      expect(route.routed).toBe(true);
      expect(crosses(route.points, island)).toBe(false);
    }
  });

  it("leaves a harbour through its mouth when the mouth is narrower than the grid", () => {
    // A 330 m basin open to the west by 15 m; the boat lies nearer the east quay.
    const island: RimRing = [
      [4.01, 73.41], [4.02, 73.41], [4.02, 73.42], [4.01, 73.42], [4.01, 73.41],
    ];
    const basin: RimRing = [
      [4.01, 73.41], [4.01493, 73.41], [4.01493, 73.4102], [4.0135, 73.4102], [4.0135, 73.4132], [4.0165, 73.4132],
      [4.0165, 73.4102], [4.01507, 73.4102], [4.01507, 73.41], [4.02, 73.41], [4.02, 73.42], [4.01, 73.42], [4.01, 73.41],
    ];
    const boat = { lat: 4.015, lon: 73.4125 };
    expect(pointInRing(boat.lat, boat.lon, island)).toBe(true);
    expect(pointInRing(boat.lat, boat.lon, basin)).toBe(false);
    const route = planRoute(boat, { lat: 4.015, lon: 73.43 }, { ...NONE, islands: [basin] });
    expect(route.routed).toBe(true);
    // Out west by the mouth, not over the 750 m of land to the east; a grid leg may clip the quay beside the mouth.
    expect(route.points.some(([, lon]) => lon < 73.41)).toBe(true);
    expect(crosses(route.points, box(4.01, 73.4132, 4.02, 73.42))).toBe(false);
    // The same from the quay itself, or a GPS fix a few metres ashore: the mouth is over 300 m off.
    const quay = planRoute({ lat: 4.015, lon: 73.4133 }, { lat: 4.015, lon: 73.43 }, { ...NONE, islands: [basin] });
    expect(quay.routed).toBe(true);
    expect(quay.points.some(([, lon]) => lon < 73.41)).toBe(true);
  });

  it("gets out of a pool closed by an island and a shoal the shortest way over land", () => {
    // The boat is afloat between a thin island to its east and a ring of reef over 300 m off on every other side.
    const island = box(4.0, 73.4205, 4.03, 73.421);
    const reef: RimRing = [
      [4.0, 73.4204], [4.0, 73.41], [4.03, 73.41], [4.03, 73.4204], [4.028, 73.4204], [4.028, 73.412], [4.002, 73.412],
      [4.002, 73.4204], [4.0, 73.4204],
    ];
    const boat = { lat: 4.015, lon: 73.4195 };
    const route = planRoute(boat, { lat: 4.015, lon: 73.44 }, { ...NONE, islands: [island], blockers: [{ rings: [reef] }] });
    expect(route.routed).toBe(true);
  });

  it("joins two ends in one small closed lagoon inside it", () => {
    // An island with a ring of reef closing a pool 1.1 km across on its west side; the pin is against the island's shore.
    const island = box(4.005, 73.421, 4.025, 73.424);
    const reef: RimRing = [
      [4.008, 73.4209], [4.008, 73.409], [4.022, 73.409], [4.022, 73.4209], [4.02, 73.4209], [4.02, 73.411], [4.01, 73.411],
      [4.01, 73.4209], [4.008, 73.4209],
    ];
    const route = planRoute({ lat: 4.015, lon: 73.4165 }, { lat: 4.015, lon: 73.4209 }, { ...NONE, islands: [island], blockers: [{ rings: [reef] }] });
    expect(route.routed).toBe(true);
    expect(crosses(route.points, island)).toBe(false);
    expect(route.lengthKm).toBeLessThan(0.8);
  });

  it("leaves a strip of island on the side that leads to the other end", () => {
    // The end is ashore, nearer the west beach, whose water is a 6 km channel closed by reef; the site lies to the east.
    const island = box(4.0, 73.41, 4.06, 73.413);
    const reef: RimRing = [
      [3.998, 73.4101], [3.998, 73.402], [4.062, 73.402], [4.062, 73.4101], [4.0595, 73.4101], [4.0595, 73.404], [4.0005, 73.404],
      [4.0005, 73.4101], [3.998, 73.4101],
    ];
    const route = planRoute({ lat: 4.03, lon: 73.4112 }, { lat: 4.03, lon: 73.43 }, { ...NONE, islands: [island], blockers: [{ rings: [reef] }] });
    expect(route.routed).toBe(true);
    expect(route.points.every(([, lon]) => lon > 73.41)).toBe(true);
  });

  it("goes round an island narrower than a grid cell from a boat right beside it", () => {
    for (const widthM of [15, 25, 40]) {
      for (let shift = 0; shift < 60; shift += 5) {
        const west = 73.41 + shift / 111_000;
        const east = west + widthM / 111_000;
        const island = box(4.0, west, 4.03, east);
        const boat = { lat: 4.015, lon: east + 8 / 111_000 };
        const out = planRoute(boat, { lat: 4.016, lon: 73.39 }, { ...NONE, islands: [island] });
        const back = planRoute({ lat: 4.016, lon: 73.39 }, boat, { ...NONE, islands: [island] });
        for (const route of [out, back]) {
          expect(route.routed).toBe(true);
          expect(route.lengthKm).toBeGreaterThan(3);
        }
      }
    }
  });

  it("crosses the reef, not the island beside it, where the map closes a pool between them", () => {
    // The pool of the test above against an island 330 m wide. A real pool has a way out, so the map has drawn it shut.
    const island = box(4.0, 73.4205, 4.03, 73.4235);
    const reef: RimRing = [
      [4.0, 73.4204], [4.0, 73.41], [4.03, 73.41], [4.03, 73.4204], [4.028, 73.4204], [4.028, 73.412], [4.002, 73.412],
      [4.002, 73.4204], [4.0, 73.4204],
    ];
    const route = planRoute({ lat: 4.015, lon: 73.4195 }, { lat: 4.015, lon: 73.44 }, { ...NONE, islands: [island], blockers: [{ rings: [reef] }] });
    expect(route).toMatchObject({ routed: true, crossesReef: true });
    expect(crosses(route.points, island)).toBe(false);
  });

  it("says when its line crosses land, but not for the land an end stands on", () => {
    // Water 440 m across, closed by a wall of land 33 m wide on its east side.
    const land: RimRing = [
      [4.0, 73.4], [4.01, 73.4], [4.01, 73.4073], [4.0, 73.4073], [4.0, 73.403], [4.003, 73.403], [4.003, 73.407], [4.007, 73.407],
      [4.007, 73.403], [4.0, 73.403], [4.0, 73.4],
    ];
    const site = { lat: 4.005, lon: 73.43 };
    const shut = planRoute({ lat: 4.005, lon: 73.405 }, site, { ...NONE, islands: [land] });
    expect(shut).toMatchObject({ routed: true, crossesReef: false, crossesLand: true });
    // On the wall itself: only the walk to the water beside it.
    const quay = planRoute({ lat: 4.005, lon: 73.40715 }, site, { ...NONE, islands: [land] });
    expect(quay).toMatchObject({ routed: true, crossesLand: false });
    // Afloat, a metre off the wall: the line's first step is already on it.
    expect(planRoute({ lat: 4.005, lon: 73.40699 }, site, { ...NONE, islands: [land] })).toMatchObject({ routed: true, crossesLand: true });
    // A wall 5 m thick is still a wall; the line over it from water to water, or from a berth against it.
    const thin = land.map(([lat, lon]): [number, number] => [lat, lon === 73.4073 ? 73.407045 : lon]);
    for (const lon of [73.405, 73.40699]) expect(planRoute({ lat: 4.005, lon }, site, { ...NONE, islands: [thin] })).toMatchObject({ routed: true, crossesLand: true });
    // The same berth with the fix 2 m onto a wall 55 m wide.
    const wall = land.map(([lat, lon]): [number, number] => [lat, lon === 73.4073 ? 73.4075 : lon]);
    expect(planRoute({ lat: 4.005, lon: 73.40702 }, site, { ...NONE, islands: [wall] })).toMatchObject({ routed: true, crossesLand: true });
    // A wall 333 m wide with the fix 3 m into it from the closed water: the line goes over the rest of it.
    const wide = land.map(([lat, lon]): [number, number] => [lat, lon === 73.4073 ? 73.41 : lon]);
    const ashore = { lat: 4.005, lon: 73.40703 };
    expect(planRoute(ashore, site, { ...NONE, islands: [wide] })).toMatchObject({ routed: true, crossesLand: true });
    expect(planRoute(site, ashore, { ...NONE, islands: [wide] })).toMatchObject({ routed: true, crossesLand: true });
    expect(planRoute({ lat: 4.005, lon: 73.409 }, site, { ...NONE, islands: [land] }).crossesLand).toBe(false);
  });

  it("does not take the walk from a beach for land on the way, nor a corner of shore it clips", () => {
    // 21 m from the west beach and 290 m from the east one, where the site is; the way round is by the open sea.
    const island = box(4.0, 73.41, 4.006, 73.4128);
    const beach = { lat: 4.003, lon: 73.41019 };
    const route = planRoute(beach, { lat: 4.003, lon: 73.43 }, { ...NONE, islands: [island] });
    expect(route).toMatchObject({ routed: true, crossesLand: false });
    expect(route.points[0]).toEqual([beach.lat, beach.lon]);
    expect(crosses(route.points.slice(1), island)).toBe(false);
  });

  it("takes the short walk over a narrow island to the side with clear water, but not out of a closed harbour", () => {
    // 50 m wide; the end is 23 m from the west shore and 27 m from the east one, where the site is.
    const island = box(4.0, 73.41, 4.006, 73.41045);
    const beach = { lat: 4.003, lon: 73.41021 };
    const site = { lat: 4.003, lon: 73.43 };
    const reef = [box(3.98, 73.4, 4.03, 73.4095)];
    const ring = [box(3.999, 73.4095, 4.0, 73.4104), box(4.006, 73.4095, 4.007, 73.4104)];
    expect(planRoute(beach, site, { ...NONE, islands: [island], reefs: [[reef[0]], ...ring.map((part) => [part])] })).toMatchObject({ routed: true, crossesReef: false, crossesLand: false });
    const harbour = [island, box(3.999, 73.409, 4.0, 73.41045), box(4.006, 73.409, 4.007, 73.41045), box(3.999, 73.4085, 4.007, 73.409)];
    expect(planRoute(beach, site, { ...NONE, islands: harbour })).toMatchObject({ routed: true, crossesLand: true });
  });

  it("takes islands drawn against each other as one piece of land", () => {
    // 200 m of land in two outlines that touch, or overlap; the end is 10 m from the joint and 20 m from the sea.
    const site = { lat: 4.001, lon: 73.43 };
    const end = { lat: 4.00109, lon: 73.41182 };
    for (const south of [4.001, 4.0009]) {
      const islands = [box(4.0, 73.41, 4.001, 73.412), box(south, 73.41, 4.002, 73.412)];
      expect(planRoute(end, site, { ...NONE, islands })).toMatchObject({ routed: true, crossesLand: false });
    }
  });

  it("warns over a small island that closes a harbour mouth between its walls, not over one with open water beside it", () => {
    // Two walls 60 m apart shut in by land to the west; a strip 20 m thick, its own outline, fills the mouth or only part of it.
    const walls = [box(4.0, 73.4, 4.005, 73.407), box(4.00554, 73.4, 4.01, 73.407), box(4.0, 73.4, 4.01, 73.4055)];
    const boat = { lat: 4.00527, lon: 73.4062 };
    const site = { lat: 4.00527, lon: 73.43 };
    const strip = (south: number, north: number) => [...walls, box(south, 73.4068, north, 73.40698)];
    for (const islands of [strip(4.005, 4.00554), strip(4.00503, 4.00551), strip(4.0049, 4.0056)]) {
      expect(planRoute(boat, site, { ...NONE, islands })).toMatchObject({ routed: true, crossesLand: true });
    }
    expect(planRoute(boat, site, { ...NONE, islands: strip(4.00515, 4.00535) })).toMatchObject({ routed: true, crossesLand: false });
  });

  it("leaves a long harbour by its mouth when the mouth is narrower than the grid and far from the boat", () => {
    // Land on every side of water 3 km by 330 m, but for a 40 m mouth in the north side, 2.2 km from the boat.
    const mouth = 73.427;
    const land: RimRing = [
      [4.0, 73.4], [4.009, 73.4], [4.009, mouth], [4.006, mouth], [4.006, 73.403], [4.003, 73.403], [4.003, 73.43], [4.006, 73.43],
      [4.006, mouth + 0.00036], [4.009, mouth + 0.00036], [4.009, 73.433], [4.0, 73.433], [4.0, 73.4],
    ];
    const route = planRoute({ lat: 4.0045, lon: 73.407 }, { lat: 4.05, lon: 73.407 }, { ...NONE, islands: [land] });
    expect(route.routed).toBe(true);
    expect(route.points.some(([lat, lon]) => lat < 4.01 && Math.abs(lon - mouth) < 0.0012)).toBe(true);
  });

  it("leaves a ring reef by its mouth when that is narrower than a grid cell", () => {
    // A closed ring of reef 220 m wide round a pool 2 km across, but for a 40 m mouth in its south side; the site is north.
    const mouth = 73.42;
    const reef: RimRing = [
      [4.0, mouth], [4.0, 73.41], [4.022, 73.41], [4.022, 73.432], [4.0, 73.432], [4.0, mouth + 0.00036], [4.002, mouth + 0.00036],
      [4.002, 73.43], [4.02, 73.43], [4.02, 73.412], [4.002, 73.412], [4.002, mouth], [4.0, mouth],
    ];
    const shapes = { ...NONE, blockers: [{ rings: [reef] }] };
    const route = planRoute({ lat: 4.011, lon: 73.421 }, { lat: 4.05, lon: 73.421 }, shapes);
    expect(route.routed).toBe(true);
    expect(Math.min(...route.points.map(([lat]) => lat))).toBeLessThan(4.0);
  });

  it("leaves a small pool by its mouth too, and warns when it has none", () => {
    // The pool is 330 m across, so its reef is all within the free reach of the boat.
    const [south, west] = [4.0, 73.42];
    const at = (north: number, east: number) => [south + north / 110_574, west + east / 111_050] as const;
    const mouth: RimRing = [
      at(0, 250), at(0, 0), at(530, 0), at(530, 530), at(0, 530), at(0, 290), at(100, 290), at(100, 430), at(430, 430), at(430, 100),
      at(100, 100), at(100, 250), at(0, 250),
    ];
    const [boatLat, boatLon] = at(265, 265);
    const boat = { lat: boatLat, lon: boatLon };
    const site = { lat: 4.03, lon: boatLon };
    const open = planRoute(boat, site, { ...NONE, blockers: [{ rings: [mouth] }] });
    expect(open.routed).toBe(true);
    expect(Math.min(...open.points.map(([lat]) => lat))).toBeLessThan(south);
    const shut = planRoute(boat, site, { ...NONE, blockers: [{ rings: [[at(0, 0), at(530, 0), at(530, 530), at(0, 530), at(0, 0)], [at(100, 100), at(430, 100), at(430, 430), at(100, 430), at(100, 100)]] }] });
    expect(shut).toMatchObject({ routed: true, crossesReef: true });
  });

  it("leaves a pool inside a reef top over the thin side of it, and over sand before reef", () => {
    const outer = box(4.0, 73.41, 4.022, 73.432);
    const pool = box(4.002, 73.412, 4.02, 73.4315);
    const boat = { lat: 4.011, lon: 73.418 };
    const site = { lat: 4.011, lon: 73.39 };
    const thin = planRoute(boat, site, { ...NONE, blockers: [{ rings: [outer, pool] }] });
    expect(thin.crossesReef).toBe(true);
    expect(Math.max(...thin.points.map(([, lon]) => lon))).toBeGreaterThan(73.4315);
    const sand = planRoute(boat, site, { ...NONE, blockers: [{ rings: [outer, pool], sand: true }] });
    expect(sand.lengthKm).toBeLessThan(thin.lengthKm);
  });

  it("gives no route to a spot far inland", () => {
    const island = box(4.01, 73.41, 4.03, 73.43);
    const route = planRoute({ lat: 4.02, lon: 73.40 }, { lat: 4.02, lon: 73.42 }, { ...NONE, islands: [island] });
    expect(route.routed).toBe(false);
  });

  it("enters an atoll only through a gap in its outline", () => {
    const route = planRoute({ lat: 4.02, lon: 73.52 }, { lat: 4.02, lon: 73.47 }, { blockers: [], rims: [ATOLL], gaps: [EAST_GAP] });
    expect(route.routed).toBe(true);
    expect(route.gaps).toEqual([EAST_GAP]);
    const nearGap = route.points.some(([lat, lon]) => Math.abs(lat - 4.05) < 0.003 && Math.abs(lon - 73.5) < 0.003);
    expect(nearGap).toBe(true);
  });

  it("falls back to the straight line when the outline has no way in", () => {
    const route = planRoute({ lat: 4.02, lon: 73.52 }, { lat: 4.02, lon: 73.47 }, { blockers: [], rims: [ATOLL], gaps: [] });
    expect(route.routed).toBe(false);
    expect(route.points).toEqual([
      [4.02, 73.52],
      [4.02, 73.47],
    ]);
  });

  it("takes a deep gap over a nearer reef-flat sill", () => {
    const sill = { lat: 4.02, lon: 73.5, widthM: 400, shallow: true };
    const route = planRoute({ lat: 4.02, lon: 73.52 }, { lat: 4.02, lon: 73.47 }, { blockers: [], rims: [ATOLL], gaps: [sill, EAST_GAP] });
    expect(route.gaps).toEqual([EAST_GAP]);
  });

  it("never crosses a reef-flat sill, even with no other way through", () => {
    const sill = { lat: 4.02, lon: 73.5, widthM: 400, shallow: true };
    const route = planRoute({ lat: 4.02, lon: 73.52 }, { lat: 4.02, lon: 73.47 }, { blockers: [], rims: [ATOLL], gaps: [sill] });
    expect(route.routed).toBe(false);
  });

  it("reaches a site that sits on its own reef", () => {
    const thila = box(4.049, 73.449, 4.051, 73.451);
    const route = planRoute({ lat: 4.05, lon: 73.43 }, { lat: 4.05, lon: 73.45 }, { ...NONE, blockers: [{ rings: [thila] }] });
    expect(route).toMatchObject({ routed: true, crossesReef: false });
    expect(route.points[route.points.length - 1]).toEqual([4.05, 73.45]);
  });

  it("never straightens a leg through a thin diagonal reef", () => {
    // A sliver a few metres wide from SW to NE: the grid sees it only as a chain of cells touching at their corners.
    const sliver: RimRing = [
      [4.0, 73.4],
      [4.03, 73.43],
      [4.03, 73.43003],
      [4.0, 73.40003],
      [4.0, 73.4],
    ];
    const route = planRoute({ lat: 4.02, lon: 73.405 }, { lat: 4.005, lon: 73.425 }, { ...NONE, blockers: [{ rings: [sliver] }] });
    expect(route.routed).toBe(true);
    expect(crosses(route.points, sliver)).toBe(false);
  });

  it("goes round a rim reef top beside both ends", () => {
    const reef = box(4.0, 73.45, 4.04, 73.455);
    const from = { lat: 4.02, lon: 73.4485 };
    const to = { lat: 4.02, lon: 73.4565 };
    const route = planRoute(from, to, { ...NONE, reefs: [[reef]] });
    expect(route.routed).toBe(true);
    expect(crosses(route.points, reef)).toBe(false);
  });

  it("goes round a thin reef top whichever way it lies to the grid", () => {
    // 40 m thick, 2.4 km long, level and then turned 45 degrees; the ends 400 m either side of its middle.
    for (const turn of [0, 45]) {
      const at = (alongKm: number, acrossKm: number): [number, number] => {
        const rad = (turn * Math.PI) / 180;
        return [4 + (acrossKm * Math.cos(rad) + alongKm * Math.sin(rad)) / 110.6, 73.4 + (alongKm * Math.cos(rad) - acrossKm * Math.sin(rad)) / 111];
      };
      const strip: RimRing = [at(-1.2, -0.02), at(1.2, -0.02), at(1.2, 0.02), at(-1.2, 0.02), at(-1.2, -0.02)];
      const [from, to] = [at(0, -0.4), at(0, 0.4)].map(([lat, lon]) => ({ lat, lon }));
      expect(crosses(planRoute(from, to, { ...NONE, reefs: [[strip]] }).points, strip)).toBe(false);
    }
  });

  it("takes a cut narrower than a grid cell between two reef tops", () => {
    const south = box(3.9, 73.45, 4.0199, 73.455);
    const north = box(4.0202, 73.45, 4.14, 73.455);
    const route = planRoute({ lat: 4.01, lon: 73.44 }, { lat: 4.01, lon: 73.465 }, { ...NONE, reefs: [[south], [north]] });
    expect(Math.max(...route.points.map(([lat]) => lat))).toBeLessThan(4.025);
    expect(route.lengthKm).toBeLessThan(5);
  });

  it("crosses a reef top only where there is no other way, and as little of it as it can", () => {
    // The only gap is closed by reef: 550 m thick, 110 m at one place.
    const thick: RimRing = [
      [4.04, 73.495], [4.06, 73.495], [4.06, 73.5], [4.0515, 73.5], [4.0515, 73.496], [4.0505, 73.496], [4.0505, 73.5], [4.04, 73.5], [4.04, 73.495],
    ];
    const route = planRoute({ lat: 4.045, lon: 73.51 }, { lat: 4.045, lon: 73.485 }, { ...NONE, rims: [ATOLL], reefs: [[thick]], gaps: [{ ...EAST_GAP, widthM: 1000 }] });
    expect(route.routed).toBe(true);
    const inNotch = route.points.some(([lat, lon]) => lat > 4.0503 && lat < 4.0517 && lon > 73.495 && lon < 73.5005);
    expect(inNotch).toBe(true);
  });

  it("follows a traced cut through reef, shoal and land the map draws over it, and does not leave it over the land", () => {
    // A slanting 40 m cut through 1.1 km of reef, with a strip of land along its south side for the grid to clip.
    const line: [number, number][] = [[4.052, 73.503], [4.05, 73.4975], [4.0485, 73.488]];
    const reef = box(4.0, 73.49, 4.1, 73.5);
    const bank = box(4.03, 73.489, 4.0485, 73.495);
    const dike: RimRing = [[4.0498, 73.4985], [4.0499, 73.4985], [4.0486, 73.4905], [4.0485, 73.4905], [4.0498, 73.4985]];
    const cut = { ...EAST_GAP, widthM: 40, line };
    const shapes: RouteShapes = { islands: [dike], blockers: [{ rings: [bank] }], rims: [ATOLL], reefs: [[reef]], gaps: [cut] };
    const offLineM = (lat: number, lon: number) =>
      Math.min(...line.slice(1).map(([lat2, lon2], index) => {
        const [lat1, lon1] = line[index];
        const share = Math.min(1, Math.max(0, ((lat - lat1) * (lat2 - lat1) + (lon - lon1) * (lon2 - lon1)) / ((lat2 - lat1) ** 2 + (lon2 - lon1) ** 2)));
        return Math.hypot(lat - lat1 - (lat2 - lat1) * share, lon - lon1 - (lon2 - lon1) * share) * 111_000;
      }));
    const sea = { lat: 4.053, lon: 73.52 };
    // The second lagoon end is south of the dike, right across it from the cut.
    for (const lagoon of [{ lat: 4.047, lon: 73.47 }, { lat: 4.02, lon: 73.485 }]) {
      for (const [from, to] of [[sea, lagoon], [lagoon, sea]]) {
        const route = planRoute(from, to, shapes);
        expect(route).toMatchObject({ routed: true, crossesReef: false, gaps: [cut] });
        expect(route.points[0]).toEqual([from.lat, from.lon]);
        expect(route.points.at(-1)).toEqual([to.lat, to.lon]);
        for (let index = 0; index + 1 < route.points.length; index += 1) {
          const [[lat1, lon1], [lat2, lon2]] = [route.points[index], route.points[index + 1]];
          for (let step = 0; step <= 200; step += 1) {
            const [lat, lon] = [lat1 + ((lat2 - lat1) * step) / 200, lon1 + ((lon2 - lon1) * step) / 200];
            if (lon > 73.491 && lon < 73.4995) expect(offLineM(lat, lon)).toBeLessThan(10);
          }
        }
      }
    }
  });

  it("goes out by a traced cut when a strip of land lies between and the boat's own water leads nowhere else", () => {
    // Moored 20 m south of the cut behind a 5 m strip, in a lagoon with no other opening.
    const cut = { lat: 4.05, lon: 73.5, widthM: 40, shallow: false, line: [[4.05, 73.503], [4.05, 73.488]] as [number, number][] };
    const strip = box(4.04985, 73.4805, 4.0499, 73.5005);
    const [boat, sea] = [{ lat: 4.04982, lon: 73.4949 }, { lat: 4.05, lon: 73.52 }];
    for (const [from, to] of [[boat, sea], [sea, boat]]) {
      const route = planRoute(from, to, { ...NONE, islands: [strip], rims: [ATOLL], gaps: [cut] });
      expect(route).toMatchObject({ routed: true, gaps: [cut] });
      expect(route.lengthKm).toBeLessThan(5);
    }
  });

  it("goes to a clear gap past the near water rather than over the reef in a near one", () => {
    // Outline 44 km tall; the near gap is closed by 550 m of reef, the clear one is 9 km north, past the first search.
    const tall = box(3.9, 73.4, 4.3, 73.5);
    const reef = box(4.04, 73.495, 4.06, 73.5);
    const clear = { lat: 4.13, lon: 73.5, widthM: 400, shallow: false };
    const route = planRoute({ lat: 4.05, lon: 73.51 }, { lat: 4.05, lon: 73.485 }, { ...NONE, rims: [tall], reefs: [[reef]], gaps: [EAST_GAP, clear] });
    expect(route.gaps).toEqual([clear]);
    expect(crosses(route.points, reef)).toBe(false);
  });

  it("looks past the near water for a way round a reef right beside both ends", () => {
    // A wall 9 km tall and 250 m thick, the ends 200 m off it: the way round is past the first search's 3 km.
    const wall = box(4.0, 73.45, 4.081, 73.45225);
    const route = planRoute({ lat: 4.045, lon: 73.4482 }, { lat: 4.045, lon: 73.45405 }, { ...NONE, reefs: [[wall]] });
    expect(route.routed).toBe(true);
    expect(crosses(route.points, wall)).toBe(false);
  });

  it("leaves a thin reef beside the start in one straight leg", () => {
    const strip = box(4.02, 73.4504, 4.04, 73.4506);
    const route = planRoute({ lat: 4.03, lon: 73.4502 }, { lat: 4.05, lon: 73.4 }, { ...NONE, reefs: [[strip]] });
    expect(route.points.length).toBeLessThanOrEqual(3);
  });

  it("keeps a margin from a reef narrower than a cell", () => {
    // 22 m wide, its edge 17 m east of the straight line.
    const strip = box(4.02, 73.4505, 4.06, 73.4507);
    const route = planRoute({ lat: 4.0, lon: 73.45035 }, { lat: 4.08, lon: 73.45035 }, { ...NONE, reefs: [[strip]] });
    const beside = route.points.flatMap(([lat, lon], index) => {
      const [lat2, lon2] = route.points[index + 1] ?? [lat, lon];
      return lat <= 4.04 && lat2 >= 4.04 ? [lon + ((lon2 - lon) * (4.04 - lat)) / (lat2 - lat || 1)] : [];
    });
    expect(beside.length).toBeGreaterThan(0);
    for (const lon of beside) expect(Math.min(Math.abs(lon - 73.4505), Math.abs(lon - 73.4507)) * 111000).toBeGreaterThan(100);
  });

  it("opens the outline where a gap whose middle lies inside it meets it", () => {
    const inner = { lat: 4.05, lon: 73.492, widthM: 200, shallow: false };
    const from = { lat: 4.05, lon: 73.51 };
    const to = { lat: 4.05, lon: 73.48 };
    expect(planRoute(from, to, { ...NONE, rims: [ATOLL], gaps: [inner] }).routed).toBe(false);
    const cut = { ...inner, rim: { lat: 4.05, lon: 73.5 } };
    const route = planRoute(from, to, { ...NONE, rims: [ATOLL], gaps: [cut] });
    expect(route.routed).toBe(true);
    // The gap is given where the route crosses the outline, not at its middle inside, for the map to mark it there.
    expect(route.gaps).toEqual([{ ...cut, lat: 4.05, lon: 73.5 }]);
    const narrower = { ...inner, rim: { lat: 4.05, lon: 73.5, widthM: 150 } };
    expect(planRoute(from, to, { ...NONE, rims: [ATOLL], gaps: [narrower] }).gaps).toMatchObject([{ lat: 4.05, lon: 73.5, widthM: 150 }]);
  });

  it("says at once that a spot deep inside an island has no way by boat", () => {
    // About 5 km across: its middle is far past the reach of an end ashore.
    const island: RimRing = [[4.0, 73.4], [4.05, 73.4], [4.05, 73.45], [4.0, 73.45], [4.0, 73.4]];
    const boat = { lat: 4.2, lon: 73.6 };
    const shapes = { ...NONE, islands: [island] };
    const started = performance.now();
    const inland = planRoute(boat, { lat: 4.025, lon: 73.425 }, shapes);
    expect(inland.routed).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
    // Just behind the beach still gets its way out.
    expect(planRoute(boat, { lat: 4.025, lon: 73.4485 }, shapes).routed).toBe(true);
  });
});

describe("forCellsOnLine", () => {
  const grid = { width: 5, height: 3 };
  const cells = (from: [number, number], to: [number, number]) => {
    const seen: [number, number][] = [];
    forCellsOnLine(grid, from, to, (cell) => seen.push([cell % grid.width, Math.floor(cell / grid.width)]));
    return seen;
  };

  it("visits a cell the line only clips at its corner", () => {
    // Crosses y = 1 at x = 1.95, so it spends 0.05 of a cell in (1, 1).
    expect(cells([0, 0.5], [4, 0.5 + (0.5 / 1.95) * 4])).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
      [2, 1],
      [3, 1],
      [4, 1],
    ]);
  });

  it("counts both side cells when the line runs exactly through a corner", () => {
    expect(cells([0.5, 0.5], [2.5, 2.5])).toEqual([
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [1, 2],
      [2, 2],
    ]);
  });
});
