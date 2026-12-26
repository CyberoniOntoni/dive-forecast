import { describe, expect, it } from "vitest";
import { followMap, LAYER_NOW, layerHour, NOW, stepTo } from "./layer-hour";

const [one, two, three, four] = ["13", "14", "15", "16"].map((hour) => `2026-12-26T${hour}:00`);

describe("a layer's hour", () => {
  it("is now, and moves on with the clock", () => {
    expect(layerHour(LAYER_NOW)).toBeNull();
    const at = followMap(LAYER_NOW, null, one);
    expect(layerHour(at)).toBe(one);
    expect(layerHour(followMap(at, null, two))).toBe(two);
  });

  it("goes with the map's picked hour, until it is stepped, and again when the map's changes", () => {
    let at = followMap(followMap(LAYER_NOW, null, one), three, one);
    expect(layerHour(at)).toBe(three);
    at = stepTo(at, four);
    expect(layerHour(followMap(at, three, one))).toBe(four);
    expect(layerHour(followMap(at, two, one))).toBe(two);
    expect(layerHour(followMap(at, null, one))).toBe(one);
  });

  it("is now from when the clock reaches the hour stepped to", () => {
    let at = stepTo(followMap(LAYER_NOW, null, one), two);
    at = followMap(at, null, two);
    expect(layerHour(followMap(at, null, three))).toBe(three);
    // The app slept past it.
    expect(layerHour(followMap(stepTo(followMap(LAYER_NOW, null, one), two), null, four))).toBe(four);
  });

  it("stays on the hour stepped to when the map's own hour becomes now", () => {
    const at = stepTo(followMap(followMap(LAYER_NOW, null, one), two, one), four);
    expect(layerHour(followMap(at, null, two))).toBe(four);
    // Not stepped, it is now with the map.
    expect(layerHour(followMap(followMap(followMap(LAYER_NOW, null, one), two, one), null, three))).toBe(three);
  });

  it("keeps an hour already past that was stepped back to, and Now over the map's hour", () => {
    const past = stepTo(followMap(LAYER_NOW, null, three), one);
    expect(layerHour(followMap(past, null, four))).toBe(one);
    const now = stepTo(followMap(LAYER_NOW, four, one), NOW);
    expect(layerHour(followMap(now, four, two))).toBe(two);
  });
});
