import fs from "fs";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { approachPoints, atollRing, clearRingMemo, ringSamples, RING_POINTS } from "./atoll-ring";
import { marineCacheDir, newSeriesReads } from "./marine";
import { channelPushBearing, readChannels } from "./channels";
import { kmBetween } from "./gap-distance";
import { pointInRing, rimEdgeKm, rimForAtoll } from "./rim";
import type { Atoll, MarineHour } from "./types";

const catalog = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "sites.json"), "utf8")) as {
  atolls: Atoll[];
};
const atoll = catalog.atolls.find((item) => rimForAtoll(item) != null) as Atoll;

const HOURS: MarineHour[] = Array.from({ length: 72 }, (_, index) => ({
  time: `2026-09-${String(1 + Math.floor(index / 24)).padStart(2, "0")}T${String(index % 24).padStart(2, "0")}:00`,
  seaLevelM: 0.4 * Math.sin((2 * Math.PI * index) / 12.42),
  currentVelocityMs: 0,
  currentDirectionDeg: 0,
}));

function cacheFile(lat: number, lon: number): string {
  const name = `${lat.toFixed(4)}_${lon.toFixed(4)}.json`.replace(/[^0-9.+_-]/g, "");
  return path.join(marineCacheDir(), name);
}

function cachePoint(point: { lat: number; lon: number }): void {
  fs.mkdirSync(marineCacheDir(), { recursive: true });
  fs.writeFileSync(cacheFile(point.lat, point.lon), JSON.stringify({ fetchedAt: Date.now(), hours: HOURS }));
}

describe("atollRing", () => {
  afterEach(() => {
    clearRingMemo();
    for (const sample of ringSamples(rimForAtoll(atoll)!)) fs.rmSync(cacheFile(sample.seaward.lat, sample.seaward.lon), { force: true });
  });

  it("does not keep a ring whose points are still pending their first fetch", async () => {
    const samples = ringSamples(rimForAtoll(atoll)!);
    expect(samples).toHaveLength(RING_POINTS);
    samples.slice(0, 10).forEach((sample) => cachePoint(sample.seaward));

    const partial = await atollRing(atoll, { wait: false });
    expect(partial.pending).toBe(2);
    expect(partial.level.length).toBeGreaterThan(0);
    expect(partial.series.filter((series) => series == null)).toHaveLength(2);

    // The next load picks up the points that have arrived since, instead of the lopsided ring.
    samples.slice(10).forEach((sample) => cachePoint(sample.seaward));
    const full = await atollRing(atoll, { wait: false });
    expect(full.pending).toBe(0);
    expect(full.series.every((series) => series != null)).toBe(true);

    // A complete ring is kept.
    fs.rmSync(cacheFile(samples[0].seaward.lat, samples[0].seaward.lon));
    expect(await atollRing(atoll, { wait: false })).toBe(full);
  });

  it("tells every caller what the ring read: one that finds it in flight, or kept, as well as the one that loaded it", async () => {
    ringSamples(rimForAtoll(atoll)!).forEach((sample) => cachePoint(sample.seaward));
    const first = newSeriesReads();
    const joiner = newSeriesReads();
    await Promise.all([atollRing(atoll, { wait: false, reads: first }), atollRing(atoll, { wait: false, reads: joiner })]);
    expect(first.incomplete).toBe(false);
    expect(first.oldest).toBeLessThanOrEqual(Date.now());
    expect(joiner).toEqual(first);
    const kept = newSeriesReads();
    await atollRing(atoll, { wait: false, reads: kept });
    expect(kept).toEqual(first);
  });
});

describe("ringSamples", () => {
  it("push the open rim as the channel beside it is pushed", () => {
    // Every channel within 1 km of a ring point, on every outline: the gap and the rim must not run opposite ways.
    let compared = 0;
    for (const item of catalog.atolls) {
      const ring = rimForAtoll(item);
      if (!ring) continue;
      for (const sample of ringSamples(ring)) {
        for (const channel of readChannels()) {
          if (!channel.atollIds.includes(item.id) || kmBetween(channel, sample.on) > 1) continue;
          compared += 1;
          expect(Math.abs(((channelPushBearing(channel, ring)! - sample.pushDeg + 540) % 360) - 180), channel.id).toBeLessThan(25);
        }
      }
    }
    expect(compared).toBeGreaterThan(20);
  });

  it("puts the opening between two samples on the outline halfway round it, not on the chord across a bend", () => {
    // An L-shaped outline: going round the corner, the chord between the samples either side cuts across the inside.
    const ring: [number, number][] = [
      [0, 0],
      [0, 0.3],
      [0.1, 0.3],
      [0.1, 0.1],
      [0.3, 0.1],
      [0.3, 0],
      [0, 0],
    ];
    const samples = ringSamples(ring);
    expect(samples.length).toBe(RING_POINTS);
    const onOutline = (point: { lat: number; lon: number }) =>
      ring.slice(1).some(([lat2, lon2], index) => {
        const [lat1, lon1] = ring[index];
        const cross = (lat2 - lat1) * (point.lon - lon1) - (lon2 - lon1) * (point.lat - lat1);
        const within = Math.min(lat1, lat2) - 1e-9 <= point.lat && point.lat <= Math.max(lat1, lat2) + 1e-9 && Math.min(lon1, lon2) - 1e-9 <= point.lon && point.lon <= Math.max(lon1, lon2) + 1e-9;
        return Math.abs(cross) < 1e-9 && within;
      });
    for (const sample of samples) expect(onOutline(sample.between)).toBe(true);
    // At least one chord midpoint is off the outline: the case this guards.
    const chordOff = samples.some((sample, index) => {
      const next = samples[(index + 1) % samples.length].on;
      return !onOutline({ lat: (sample.on.lat + next.lat) / 2, lon: (sample.on.lon + next.lon) / 2 });
    });
    expect(chordOff).toBe(true);
  });
});

it("reads the current an atoll stands in 15 km off its outline, all round it, never at another atoll", () => {
  const outlined = catalog.atolls.filter((item) => rimForAtoll(item) != null);
  for (const item of outlined) {
    const ring = rimForAtoll(item)!;
    const points = approachPoints(ring);
    expect(points.length).toBeGreaterThanOrEqual(3);
    for (const point of points) {
      expect(rimEdgeKm(point, ring)).toBeGreaterThan(14);
      expect(rimEdgeKm(point, ring)).toBeLessThan(16);
      for (const other of outlined) expect(pointInRing(point.lat, point.lon, rimForAtoll(other)!)).toBe(false);
    }
  }
});
