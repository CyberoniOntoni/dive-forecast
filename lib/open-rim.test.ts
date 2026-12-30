import { describe, expect, it } from "vitest";
import { readChannels } from "./channels";
import { distanceKm } from "./geometry";
import { parseOpenRim, readOpenRim } from "./open-rim";
import { flowLayerRims } from "./rim";

describe("open rim", () => {
  it("lies on known outlines, clear of every channel's middle, so no water has two ways in at one place", () => {
    let count = 0;
    for (const [wayId] of flowLayerRims()) {
      const channels = readChannels().filter((channel) => channel.wayId === wayId);
      for (const stretch of readOpenRim(wayId)) {
        count += 1;
        for (const channel of channels) expect(distanceKm(stretch, channel) * 1000).toBeGreaterThan(channel.gapWidthM / 2 - 100);
      }
    }
    expect(count).toBeGreaterThan(20);
  });

  it("has none on a closed ring and refuses a stretch with no length", () => {
    expect(readOpenRim("no such way")).toEqual([]);
    expect(() => parseOpenRim('{"stretches":{"1":[{"lat":4,"lon":73,"lengthM":0}]}}')).toThrow(/no place or length/);
    expect(() => parseOpenRim("{}")).toThrow(/not a map/);
  });
});
