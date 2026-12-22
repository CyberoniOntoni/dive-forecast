import { describe, expect, it } from "vitest";
import { ringSamples, type AtollRing } from "./atoll-ring";
import { blendHours, gapFlows, gapPushBearing, reefFlows, wideGapShare } from "./flow-gaps";
import type { ReefOpening } from "./openings";
import type { RimRing } from "./rim";
import type { MarineHour, Site } from "./types";

// A square atoll about 22 km across round 4°N 73.5°E.
const RIM: RimRing = [
  [3.9, 73.4],
  [3.9, 73.6],
  [4.1, 73.6],
  [4.1, 73.4],
  [3.9, 73.4],
];

/** Four days of hours: a semi-diurnal tide and a steady current heading `currentDeg` at `currentMs`. */
function week(currentDeg: number, currentMs: number): MarineHour[] {
  return Array.from({ length: 96 }, (_, index) => {
    const day = 1 + Math.floor(index / 24);
    return {
      time: `2026-09-0${day}T${String(index % 24).padStart(2, "0")}:00`,
      seaLevelM: 0.4 * Math.sin((2 * Math.PI * index) / 12.42),
      currentVelocityMs: currentMs,
      currentDirectionDeg: currentDeg,
    };
  });
}

function ring(series: MarineHour[]): AtollRing {
  const samples = ringSamples(RIM);
  return { samples, series: samples.map(() => series), level: [] };
}

const EAST_GAP: ReefOpening = { lat: 4.0, lon: 73.6, widthM: 400, wayId: "1", atollIds: ["square"] };

describe("blendHours", () => {
  it("blends sea level as a mean and the current as a vector", () => {
    const a = [{ time: "t", seaLevelM: 1, currentVelocityMs: 1, currentDirectionDeg: 90 }];
    const b = [{ time: "t", seaLevelM: 0, currentVelocityMs: 1, currentDirectionDeg: 0 }];
    const [hour] = blendHours(a, b, 0.5);
    expect(hour.seaLevelM).toBeCloseTo(0.5, 9);
    expect(hour.currentDirectionDeg).toBeCloseTo(45, 6);
    expect(hour.currentVelocityMs).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it("leaves the harmonic tide out, to be worked out at the blend's own point", () => {
    const a = [{ time: "t", seaLevelM: 1, currentVelocityMs: 0, currentDirectionDeg: 0, tideM: 0.2 }];
    const b = [{ time: "t", seaLevelM: 0, currentVelocityMs: 0, currentDirectionDeg: 0, tideM: -0.2 }];
    expect(blendHours(a, b, 0.75)[0]).not.toHaveProperty("tideM");
  });
});

describe("gapFlows", () => {
  it("floods every gap along its inward normal or ebbs out along it, and names the catalog sites in it", () => {
    const series = week(0, 0);
    const site = { id: "east-pass", lat: 4.002, lon: 73.601 } as Site;
    const far = { id: "far", lat: 4.05, lon: 73.6 } as Site;
    const hours = series.slice(24, 72).map((hour) => hour.time);
    const headings = new Set<number>();
    for (const time of hours) {
      const [gap] = gapFlows([EAST_GAP], RIM, ring(series), [site, far], time);
      if (!gap) continue;
      headings.add(gap.headingDeg);
      expect(gap.siteIds).toEqual(["east-pass"]);
      expect(gap.widthM).toBe(400);
    }
    // West into the lagoon on the flood, east out on the ebb.
    expect([...headings].sort((a, b) => a - b)).toEqual([90, 270]);
  });

  it("names a pin on the side of a wide gap with that gap, and each pin with its nearest gap only", () => {
    const series = week(0, 0);
    const time = series[40].time;
    const wide = { ...EAST_GAP, widthM: 2000 };
    const north = { ...EAST_GAP, lat: 4.05, widthM: 200 };
    // 1.3 km from the wide gap's point, 0.3 km past its edge; 4.2 km from the narrow one.
    const side = { id: "side", lat: 4.0 + 1.3 / 110.57, lon: 73.601 } as Site;
    const [first, second] = gapFlows([wide, north], RIM, ring(series), [side], time);
    expect(first.siteIds).toEqual(["side"]);
    expect(second.siteIds).toEqual([]);
  });

  it("lists the pin nearest a wide gap's middle first, so a pin on its side does not turn the whole gap", () => {
    const series = week(0, 0);
    const time = series[40].time;
    const wide = { ...EAST_GAP, widthM: 3000 };
    // Catalog order puts the side pin (1.2 km from the middle) before the middle one (0.1 km).
    const side = { id: "side", lat: 4.0 + 1.2 / 110.57, lon: 73.6 } as Site;
    const middle = { id: "middle", lat: 4.0 + 0.1 / 110.57, lon: 73.6 } as Site;
    const [gap] = gapFlows([wide], RIM, ring(series), [side, middle], time);
    expect(gap.siteIds).toEqual(["middle", "side"]);
  });

  it("names a pin with the nearest gap that has a flow, not with one left out", () => {
    const series = week(0, 0);
    const time = series[40].time;
    // 1.6 km off the east rim and 2 km wide: too far out for an inward normal, so it has no flow and is left out.
    const offRim = { ...EAST_GAP, lon: 73.6 + 1.6 / 111, widthM: 2000 };
    // 0.44 km off the rim: 0.24 km past the east gap's edge, 0.16 km past the left-out one's.
    const pin = { id: "pin", lat: 4.0, lon: 73.6 + 0.44 / 111 } as Site;
    const gaps = gapFlows([EAST_GAP, offRim], RIM, ring(series), [pin], time);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].siteIds).toEqual(["pin"]);
  });

  it("leaves a pin in a sill out of the open gap beside it, so it keeps its own gate", () => {
    const series = week(270, 0.6);
    const time = series[40].time;
    // A 400 m sill 0.7 km north of the east gap, with a pin in it: 0.5 km past the gap's edge, inside the sill.
    const sill = { ...EAST_GAP, lat: 4.0 + 0.7 / 110.57, reefFlatBridges: true };
    const pin = { id: "pin", lat: 4.0 + 0.7 / 110.57, lon: 73.6 } as Site;
    const gaps = gapFlows([EAST_GAP, sill], RIM, ring(series), [pin], time);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].siteIds).toEqual([]);
  });

  it("still names a pin with the running gap when it is only nearer a sill's edge, not in it", () => {
    const series = week(270, 0.6);
    const time = series[40].time;
    // A sill 0.9 km north (edges 0.7 to 1.1 km); the pin 0.5 km north: 0.3 km past the gap's edge, 0.2 km short of the sill.
    const sill = { ...EAST_GAP, lat: 4.0 + 0.9 / 110.57, reefFlatBridges: true };
    const pin = { id: "pin", lat: 4.0 + 0.5 / 110.57, lon: 73.6 } as Site;
    const [gap] = gapFlows([EAST_GAP, sill], RIM, ring(series), [pin], time);
    expect(gap.siteIds).toEqual(["pin"]);
  });

  it("opens no gate at a gap a reef flat bridges, a shallow sill rather than a channel", () => {
    const series = week(270, 0.6);
    const time = series[40].time;
    expect(gapFlows([EAST_GAP], RIM, ring(series), [], time)).toHaveLength(1);
    expect(gapFlows([{ ...EAST_GAP, reefFlatBridges: true }], RIM, ring(series), [], time)).toEqual([]);
  });

  it("runs with no head across the atoll when told to, as on a flow-only outline", () => {
    const series = week(0, 0);
    // A lagoon level lagging the sea by about a quarter tide: a strong head through the gap.
    const lagged: AtollRing = {
      ...ring(series),
      level: series.map((hour, index) => ({ time: hour.time, levelM: 0.4 * Math.sin((2 * Math.PI * (index - 3)) / 12.42) })),
    };
    const times = series.slice(24, 72).map((hour) => hour.time);
    const flows = (from: AtollRing, head: boolean) => times.map((time) => gapFlows([EAST_GAP], RIM, from, [], time, head)[0]);
    expect(flows(lagged, false)).toEqual(flows(ring(series), true));
    expect(flows(lagged, true)).not.toEqual(flows(lagged, false));
  });

  it("turns an unpinned gap to the way of a channel pin near it on the same side of the rim", () => {
    const series = week(0, 0);
    const times = series.slice(24, 72).map((hour) => hour.time);
    // 1 km north of the east gap: past GAP_SITE_KM of its edge, so not in it, but within GAP_FOLLOW_KM.
    const pin = { id: "pin", lat: 4.0 + 1 / 110.57, lon: 73.6 } as Site;
    for (const time of times) {
      const [gapIn] = gapFlows([EAST_GAP], RIM, ring(series), [pin], time, true, new Map([["pin", 0.5]]));
      const [gapOut] = gapFlows([EAST_GAP], RIM, ring(series), [pin], time, true, new Map([["pin", -0.5]]));
      expect(gapIn.siteIds).toEqual([]);
      expect(gapIn.headingDeg).toBe(270);
      expect(gapOut.headingDeg).toBe(90);
    }
  });

  it("takes a channel pin further inside its pass as that pass, not as a gate of its own", () => {
    const series = week(0, 0);
    const time = series[40].time;
    // 1 km west of the east gap's middle, into the lagoon (edge 0.8 km): past GAP_SITE_KM, within GAP_LOOSE_KM.
    const inside = { id: "inside", lat: 4.0, lon: 73.6 - 1 / (111.32 * Math.cos((4 * Math.PI) / 180)) } as Site;
    const inPass = { id: "in-pass", lat: 4.0, lon: 73.599 } as Site;
    expect(gapFlows([EAST_GAP], RIM, ring(series), [inside], time)[0].siteIds).toEqual(["inside"]);
    // A pin in the gap itself still comes first, whatever the catalog order.
    expect(gapFlows([EAST_GAP], RIM, ring(series), [inside, inPass], time)[0].siteIds).toEqual(["in-pass", "inside"]);
    // Too far in, or out to sea: its own gate.
    const deep = { id: "deep", lat: 4.0, lon: 73.6 - 1.6 / (111.32 * Math.cos((4 * Math.PI) / 180)) } as Site;
    const outside = { id: "outside", lat: 4.0, lon: 73.6 + 1 / (111.32 * Math.cos((4 * Math.PI) / 180)) } as Site;
    // Just behind the rim and beside the gap along it (0.3 km in, 0.75 km north): a channel of its own.
    const beside = { id: "beside", lat: 4.0 + 0.75 / 110.57, lon: 73.6 - 0.3 / (111.32 * Math.cos((4 * Math.PI) / 180)) } as Site;
    expect(gapFlows([EAST_GAP], RIM, ring(series), [deep, outside, beside], time)[0].siteIds).toEqual([]);
  });

  it("heads a gap holding a channel site the way that site's forecast runs", () => {
    const series = week(0, 0);
    const site = { id: "east-pass", lat: 4.002, lon: 73.601 } as Site;
    for (const hour of series.slice(24, 72)) {
      const [gap] = gapFlows([EAST_GAP], RIM, ring(series), [site], hour.time, true, new Map([["east-pass", -0.5]]));
      expect(gap.siteIds).toEqual(["east-pass"]);
      expect(gap.headingDeg).toBe(90);
    }
  });

  it("does not take the way of a channel round a corner, facing another side", () => {
    const series = week(0, 0);
    const time = series[40].time;
    // A gap near the north-east corner and a pin on the north rim 1 km from it: inward normals 90 degrees apart.
    const gap = { ...EAST_GAP, lat: 4.09 };
    const pin = { id: "pin", lat: 4.1, lon: 73.6 - 0.9 / 111 } as Site;
    const [own] = gapFlows([gap], RIM, ring(series), [pin], time);
    for (const flow of [0.5, -0.5]) {
      expect(gapFlows([gap], RIM, ring(series), [pin], time, true, new Map([["pin", flow]]))[0].headingDeg).toBe(own.headingDeg);
    }
  });

  it("turns an unpinned gap with no channel near it to the way its wider neighbour runs", () => {
    const series = week(0, 0);
    const time = series.slice(24, 72).find((hour) => gapFlows([EAST_GAP], RIM, ring(series), [], hour.time)[0]?.headingDeg === 270)!.time;
    // A 2 km gap 2.5 km north holding a pin at its far side: 3.2 km from the narrow gap's edge, out of its reach.
    const wide = { ...EAST_GAP, lat: 4.0 + 2.5 / 110.57, widthM: 2000 };
    const pin = { id: "pin", lat: 4.0 + 3.4 / 110.57, lon: 73.6 } as Site;
    const [narrow, held] = gapFlows([EAST_GAP, wide], RIM, ring(series), [pin], time, true, new Map([["pin", -0.5]]));
    expect(held.siteIds).toEqual(["pin"]);
    expect(narrow.headingDeg).toBe(90);
    // Without the channel flows nothing is settled: the narrow gap floods as its own model says.
    expect(gapFlows([EAST_GAP, wide], RIM, ring(series), [pin], time)[0].headingDeg).toBe(270);
  });

  it("evens out the speeds of neighbouring gaps running one way, but not one a channel site sits in", () => {
    const samples = ringSamples(RIM);
    // A current pushing in over the north half of the rim only, so the two gaps' bands differ.
    const uneven: AtollRing = {
      samples,
      series: samples.map((sample) => week(270, sample.on.lat > 4 ? 0.8 : 0)),
      level: [],
    };
    const south = { ...EAST_GAP, lat: 3.98 };
    const north = { ...EAST_GAP, lat: 4.02 };
    const pin = { id: "pin", lat: 4.02, lon: 73.6 } as Site;
    const knots = (openings: ReefOpening[], sites: Site[], time: string) =>
      gapFlows(openings, RIM, uneven, sites, time, true, new Map([["pin", 0.5]])).map((gap) => gap.knots);
    const time = week(0, 0).slice(24, 72).map((hour) => hour.time).find((at) => {
      const [[slow], [fast]] = [knots([south], [], at), knots([north], [], at)];
      const [a, b] = gapFlows([south, north], RIM, uneven, [], at);
      return slow < fast && a.headingDeg === 270 && b.headingDeg === 270;
    })!;
    expect(time).toBeDefined();
    const [[slow], [fast]] = [knots([south], [], time), knots([north], [], time)];
    const [a, b] = knots([south, north], [], time);
    expect(a).toBeGreaterThan(slow);
    expect(b).toBeLessThan(fast);
    expect(a).toBeLessThan(b);
    expect(knots([south, north], [pin], time)[1]).toBe(fast);
  });

  it("takes no speed from a gap its channel site turned round", () => {
    const samples = ringSamples(RIM);
    // A current pushing out over the north half of the rim only.
    const uneven: AtollRing = { samples, series: samples.map((sample) => week(90, sample.on.lat > 4 ? 0.8 : 0)), level: [] };
    const south = { ...EAST_GAP, lat: 3.98 };
    const north = { ...EAST_GAP, lat: 4.02 };
    const pin = { id: "pin", lat: 4.02, lon: 73.6 } as Site;
    const alone = (opening: ReefOpening, time: string) => gapFlows([opening], RIM, uneven, [], time)[0];
    const time = week(0, 0).slice(24, 72).map((hour) => hour.time).find((at) => {
      const [slow, fast] = [alone(south, at), alone(north, at)];
      return slow.headingDeg === 270 && fast.headingDeg === 90 && slow.knots < fast.knots;
    })!;
    expect(time).toBeDefined();
    const [gap, turned] = gapFlows([south, north], RIM, uneven, [pin], time, true, new Map([["pin", 0.1]]));
    expect(turned.headingDeg).toBe(270);
    expect(gap.headingDeg).toBe(270);
    expect(gap.knots).toBe(alone(south, time).knots);
  });

  it("runs a very wide gap at open water's share of its band, but not one a channel site sits in", () => {
    const series = week(270, 0.3);
    const time = series.slice(24, 72).find((hour) => gapFlows([EAST_GAP], RIM, ring(series), [], hour.time)[0].knots === 3)!.time;
    const knots = (widthM: number, sites: Site[] = []) => gapFlows([{ ...EAST_GAP, widthM }], RIM, ring(series), sites, time)[0].knots;
    expect(knots(1500)).toBe(3);
    expect(knots(2000)).toBe(2.25);
    expect(knots(2500)).toBe(1.5);
    expect(knots(4500)).toBe(1.5);
    expect(knots(4500, [{ id: "pin", lat: 4.0, lon: 73.6 } as Site])).toBe(3);
    // A narrow gap beside it still reads its speed before it is lowered.
    const wide = { ...EAST_GAP, lat: 4.03, widthM: 3000 };
    const [narrow] = gapFlows([EAST_GAP, wide], RIM, ring(series), [], time, true, new Map());
    expect(narrow.knots).toBe(3);
    expect(wideGapShare(0)).toBe(1);
    // Its band's speed goes with a slowed gap only, for the open rim beside it and to tell whether it runs.
    const band = (widthM: number) => gapFlows([{ ...EAST_GAP, widthM }], RIM, ring(series), [], time)[0].bandKnots;
    expect([band(1500), band(4500)]).toEqual([undefined, 3]);
  });

  it("leaves out a gap with no series near it", () => {
    const samples = ringSamples(RIM);
    const empty: AtollRing = { samples, series: samples.map(() => null), level: [] };
    expect(gapFlows([EAST_GAP], RIM, empty, [], "2026-09-02T10:00")).toEqual([]);
  });
});

describe("reefFlows", () => {
  it("signs each ring point's along-reef current by which way round the atoll it runs", () => {
    // A steady 1 m/s current heading north: on the east rim that is the inward normal (west) turned clockwise.
    const north = reefFlows(ring(week(0, 1)), "2026-09-02T10:00");
    const south = reefFlows(ring(week(180, 1)), "2026-09-02T10:00");
    const samples = ringSamples(RIM);
    const eastIndex = samples.findIndex((sample) => sample.on.lon > 73.599 && Math.abs(sample.on.lat - 4) < 0.06);
    expect(eastIndex).toBeGreaterThanOrEqual(0);
    const east = (list: typeof north) => list.find((point) => point.lat === Math.round(samples[eastIndex].on.lat * 1e5) / 1e5)!;
    expect(east(north).knots).toBeGreaterThan(0);
    expect(east(south).knots).toBeLessThan(0);
  });
});

describe("gapPushBearing", () => {
  const gap = (lat: number, lon: number, inward: number) => ({ opening: { lat, lon }, inward });

  it("leans a gap's push bearing toward its neighbours, nearer ones more", () => {
    const own = gap(5.287, 73.128, 193);
    const near = gap(5.303, 73.104, 233);
    const far = gap(5.274, 73.159, 206);
    const shared = gapPushBearing(own.opening, own.inward, [own, near, far]);
    expect(shared).toBeGreaterThan(195);
    expect(shared).toBeLessThan(213);
  });

  it("keeps its own bearing with no neighbour in reach, and ignores gaps facing the other way", () => {
    const own = gap(4, 73, 90);
    expect(gapPushBearing(own.opening, own.inward, [own, gap(4.2, 73, 120)])).toBeCloseTo(90, 6);
    expect(gapPushBearing(own.opening, own.inward, [own, gap(4.005, 73, 270)])).toBeCloseTo(90, 6);
  });
});
