import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYER_CHOICE,
  LAYER_STORAGE_KEY,
  OVERLAYS,
  formatGridLabel,
  gridStep,
  gridValues,
  parseLayerChoice,
  readLayerChoice,
  saveLayerChoice,
  type LayerChoice,
} from "./map-layers";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    data,
  };
}

describe("layer choice", () => {
  it("starts on satellite with seamarks, the current flow, the coordinate grid and both name layers on", () => {
    expect(DEFAULT_LAYER_CHOICE.base).toBe("satellite");
    expect(Object.entries(DEFAULT_LAYER_CHOICE.overlays).filter(([, on]) => on)).toEqual([
      ["seamarks", true],
      ["flow", true],
      ["grid", true],
      ["atollNames", true],
      ["islandNames", true],
    ]);
  });

  it("round-trips through storage", () => {
    const storage = memoryStorage();
    const choice: LayerChoice = {
      base: "none",
      overlays: {
        seamarks: false,
        reefOutline: true,
        reefZones: true,
        bottomTypes: false,
        shelter: true,
        flow: false,
        grid: true,
        atollNames: false,
        islandNames: true,
      },
    };
    saveLayerChoice(choice, storage);
    expect(storage.data.has(LAYER_STORAGE_KEY)).toBe(true);
    expect(readLayerChoice(storage)).toEqual(choice);
  });

  it("falls back to the defaults for missing, broken or unknown values", () => {
    expect(parseLayerChoice(null)).toEqual(DEFAULT_LAYER_CHOICE);
    expect(parseLayerChoice("{not json")).toEqual(DEFAULT_LAYER_CHOICE);
    expect(parseLayerChoice("42")).toEqual(DEFAULT_LAYER_CHOICE);
    // One base only: an unknown or list-valued base keeps the default.
    expect(parseLayerChoice(JSON.stringify({ base: ["satellite", "street"] })).base).toBe("satellite");
    const mixed = parseLayerChoice(JSON.stringify({ base: "moon", overlays: { grid: true, seamarks: "yes", radar: true } }));
    expect(mixed.base).toBe("satellite");
    expect(mixed.overlays).toEqual({ ...DEFAULT_LAYER_CHOICE.overlays, grid: true });
    // A choice saved before place names existed shows them, as the default.
    const older = parseLayerChoice(JSON.stringify({ base: "street", overlays: { grid: false } }));
    expect(older.overlays.atollNames).toBe(true);
    expect(older.overlays.islandNames).toBe(true);
  });

  it("carries the one Place names overlay's choice over to both name layers", () => {
    expect(parseLayerChoice(JSON.stringify({ overlays: { names: false } })).overlays).toMatchObject({ atollNames: false, islandNames: false });
    // Once a layer has its own choice, that one stands.
    const picked = parseLayerChoice(JSON.stringify({ overlays: { names: false, islandNames: true } }));
    expect(picked.overlays).toMatchObject({ atollNames: false, islandNames: true });
    expect("names" in picked.overlays).toBe(false);
  });

  it("keeps working when storage throws or is missing", () => {
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readLayerChoice(throwing)).toEqual(DEFAULT_LAYER_CHOICE);
    expect(() => saveLayerChoice(DEFAULT_LAYER_CHOICE, throwing)).not.toThrow();
    expect(readLayerChoice(undefined)).toEqual(DEFAULT_LAYER_CHOICE);
  });

  it("does not share the default object with a parsed choice", () => {
    const choice = parseLayerChoice(null);
    choice.overlays.shelter = true;
    expect(DEFAULT_LAYER_CHOICE.overlays.shelter).toBe(false);
  });
});

describe("coordinate grid", () => {
  it("picks the finest spacing with at most eight lines across the view", () => {
    expect(gridStep(8)).toBe(1); // the whole archipelago
    expect(gridStep(1.2)).toBeCloseTo(1 / 6); // an atoll: 10′
    expect(gridStep(0.1)).toBeCloseTo(1 / 60); // a pass: 1′
    expect(gridStep(80)).toBe(10);
    expect(gridStep(0)).toBe(10);
  });

  it("lists the multiples inside the view without float drift", () => {
    expect(gridValues(4.05, 4.4, 1 / 6)).toEqual([4 + 1 / 6, 4 + 2 / 6].map((value) => Math.round(value * 3600) / 3600));
    expect(gridValues(-0.7, 0.2, 0.5)).toEqual([-0.5, 0]);
  });

  it("labels in degrees and minutes with the hemisphere", () => {
    expect(formatGridLabel(4 + 10 / 60, "lat")).toBe("4°10′N");
    expect(formatGridLabel(-0.6, "lat")).toBe("0°36′S");
    expect(formatGridLabel(73.5, "lon")).toBe("73°30′E");
    expect(formatGridLabel(0, "lat")).toBe("0°00′");
  });
});


describe("layer menu groups", () => {
  it("keeps each group's overlays together at the end, so one heading above them covers just them", () => {
    const groups = OVERLAYS.map((item) => item.group ?? null);
    const firstGrouped = groups.findIndex((group) => group !== null);
    expect(OVERLAYS.filter((item) => item.group === "reef").map((item) => item.id)).toEqual(["reefOutline", "reefZones", "bottomTypes"]);
    expect(groups.slice(firstGrouped).every((group) => group !== null)).toBe(true);
    for (const group of new Set(groups.filter(Boolean))) {
      const at = groups.flatMap((g, i) => (g === group ? [i] : []));
      expect(at[at.length - 1] - at[0]).toBe(at.length - 1);
    }
  });
});
