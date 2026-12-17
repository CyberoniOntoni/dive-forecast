import { describe, expect, it } from "vitest";
import placeNamesFile from "../public/overlays/place-names.json";
import {
  ISLAND_NAMES_FROM_ZOOM,
  drawableName,
  isAtollName,
  islandMinZoom,
  labelLines,
  namesAtZoom,
  placeLabels,
  type PlaceNames,
} from "./place-names";
import { brandName } from "./place-names-build";
import { labelSize } from "./place-names-layer";

const names: PlaceNames = {
  attribution: "test",
  atolls: [{ name: "North Male Atoll", lat: 4.43, lon: 73.5 }],
  islands: [
    { name: "Sandbank", lat: 4.2, lon: 73.4, areaHa: 2, minZoom: 13 },
    { name: "Malé", lat: 4.175, lon: 73.51, areaHa: 194, minZoom: 11 },
    { name: "Maafushi", lat: 3.94, lon: 73.49, areaHa: 30.7, minZoom: 12 },
  ],
};

describe("place names", () => {
  it("sizes islands into three zoom steps", () => {
    expect(islandMinZoom(500)).toBe(ISLAND_NAMES_FROM_ZOOM);
    expect(islandMinZoom(100)).toBe(ISLAND_NAMES_FROM_ZOOM);
    expect(islandMinZoom(30)).toBe(ISLAND_NAMES_FROM_ZOOM + 1);
    expect(islandMinZoom(0)).toBe(ISLAND_NAMES_FROM_ZOOM + 2);
  });

  it("shows atoll names zoomed out and island names zoomed in, each layer on its own, biggest first", () => {
    expect(namesAtZoom(names, "atolls", 8)).toEqual(names.atolls);
    expect(namesAtZoom(names, "atolls", 10.5)).toEqual(names.atolls);
    expect(namesAtZoom(names, "atolls", 11)).toEqual([]);
    expect(namesAtZoom(names, "islands", 10.5)).toEqual([]);
    expect(namesAtZoom(names, "islands", 11).map((name) => name.name)).toEqual(["Malé"]);
    expect(namesAtZoom(names, "islands", 12).map((name) => name.name)).toEqual(["Malé", "Maafushi"]);
    expect(namesAtZoom(names, "islands", 16).map((name) => name.name)).toEqual(["Malé", "Maafushi", "Sandbank"]);
    expect(isAtollName(names.atolls[0])).toBe(true);
    expect(isAtollName(names.islands[0])).toBe(false);
  });

  it("orders atoll names biggest first and leaves out blank names", () => {
    const atolls = [
      { name: "Small", lat: 4, lon: 73, areaHa: 10 },
      { name: "Big", lat: 3, lon: 73, areaHa: 1000 },
      { name: " ", lat: 3, lon: 73, areaHa: 5000 },
    ];
    const islands = [{ name: " ", lat: 4, lon: 73, areaHa: 500, minZoom: 11 }];
    expect(namesAtZoom({ atolls, islands }, "atolls", 8).map((name) => name.name)).toEqual(["Big", "Small"]);
    expect(namesAtZoom({ atolls, islands }, "islands", 14)).toEqual([]);
  });

  it("keeps an island's zoom to the three steps, as the Android app does", () => {
    const islands = [
      { name: "Early", lat: 4, lon: 73, areaHa: 1, minZoom: 3 },
      { name: "Late", lat: 4, lon: 73, areaHa: 1, minZoom: 15 },
    ];
    expect(namesAtZoom({ atolls: [], islands }, "islands", 11).map((name) => name.name)).toEqual(["Early"]);
    expect(namesAtZoom({ atolls: [], islands }, "islands", 13).map((name) => name.name)).toEqual(["Early", "Late"]);
  });

  it("keeps only names the app's map font can draw", () => {
    expect(drawableName("Malé")).toBe(true);
    expect(drawableName("Kuda–Bandos")).toBe(true);
    expect(drawableName("މާލެ")).toBe(false);
    expect(drawableName("  ")).toBe(false);
    expect(drawableName("a\nb")).toBe(false);
    expect(drawableName("a\u0085b")).toBe(false); // a control character past ASCII
    expect(drawableName("\u01c0")).toBe(false); // Latin Extended-B, past the font
    expect(drawableName("Kuda\u200bBandos")).toBe(false); // a zero-width space
    expect(drawableName("Kuda\u2011Bandos")).toBe(false); // a hyphen the font has no glyph for
    expect(drawableName("Kuda\u2013Bandos \u2019s")).toBe(true); // an en dash and a quote it has
  });

  it("lays labels out in order, moving or leaving out ones that touch a kept label or the screen's edge", () => {
    const items = [
      { id: "a", lat: 50, lon: 50 },
      { id: "b", lat: 54, lon: 50 }, // overlaps a, so moves
      { id: "c", lat: 50, lon: 90 },
      { id: "d", lat: 3, lon: 50 }, // hangs off the top
    ];
    const kept = placeLabels(
      items,
      (lat, lon) => ({ x: lon, y: lat }),
      () => ({ width: 20, height: 10 }),
      { width: 200, height: 200 },
    );
    // b moves above a, out of its way.
    expect(kept.map(({ item, dy }) => [item.id, dy])).toEqual([
      ["a", 0],
      ["b", -33],
      ["c", 0],
    ]);
  });

  it("moves a label off a pin, above it first, else below, else leaves it out", () => {
    const project = (lat: number, lon: number) => ({ x: lon, y: lat });
    const size = () => ({ width: 30, height: 10 });
    const pin = { left: 78, top: 78, right: 122, bottom: 122 }; // 44 px round (100, 100)
    const screen = { width: 200, height: 200 };
    // Above it: centred 33 px up (half its height and 28 px).
    expect(placeLabels([{ lat: 100, lon: 100 }], project, size, screen, [pin])).toEqual([{ item: { lat: 100, lon: 100 }, dy: -33 }]);
    // Something already there: below it.
    const above = { left: 70, top: 50, right: 130, bottom: 72 };
    expect(placeLabels([{ lat: 100, lon: 100 }], project, size, screen, [pin, above]).map(({ dy }) => dy)).toEqual([33]);
    // No room on any side: left out.
    const below = { left: 70, top: 128, right: 130, bottom: 160 };
    expect(placeLabels([{ lat: 100, lon: 100 }], project, size, screen, [pin, above, below])).toEqual([]);
    // Clear of every pin: on its point.
    expect(placeLabels([{ lat: 20, lon: 100 }], project, size, screen, [pin]).map(({ dy }) => dy)).toEqual([0]);
  });

  it("gives atoll labels more room per letter than island labels", () => {
    const atoll = labelSize({ name: "Baa Atoll", lat: 0, lon: 0 });
    const island = labelSize({ name: "Baa Atoll", lat: 0, lon: 0, areaHa: 1, minZoom: 13 });
    expect(atoll.width).toBeGreaterThan(island.width);
  });

  it("draws a long atoll name on two lines, so it fits on a phone", () => {
    const long = { name: "Thiladhunmathi and Miladhunmadulu", lat: 0, lon: 0 };
    expect(labelLines(long)).toEqual(["Thiladhunmathi and", "Miladhunmadulu"]);
    const size = labelSize(long);
    expect(size.height).toBe(36);
    expect(size.width).toBeLessThan(200);
    expect(labelLines({ name: "Baa Atoll", lat: 0, lon: 0 })).toEqual(["Baa Atoll"]);
    // Island names stay on one line.
    expect(labelLines({ ...long, areaHa: 1, minZoom: 13 })).toHaveLength(1);
  });

  it("ships a names file the layers can read, with island names and no resort brands", () => {
    const file = placeNamesFile as PlaceNames;
    expect(file.attribution).toContain("OpenStreetMap");
    expect(file.atolls.length).toBeGreaterThan(20);
    expect(file.islands.length).toBeGreaterThan(500);
    expect(file.islands.filter((island) => brandName(island.name)).map((island) => island.name)).toEqual([]);
    for (const name of [...file.atolls, ...file.islands]) {
      expect(drawableName(name.name)).toBe(true);
      expect(name.lat).toBeGreaterThan(-1.5);
      expect(name.lat).toBeLessThan(7.5);
      expect(name.lon).toBeGreaterThan(72);
      expect(name.lon).toBeLessThan(74.5);
    }
    for (const island of file.islands) expect(island.minZoom).toBe(islandMinZoom(island.areaHa));
  });
});
