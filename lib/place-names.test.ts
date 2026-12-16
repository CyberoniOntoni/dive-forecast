import { describe, expect, it } from "vitest";
import placeNamesFile from "../public/overlays/place-names.json";
import {
  ISLAND_NAMES_FROM_ZOOM,
  drawableName,
  isAtollName,
  islandMinZoom,
  namesAtZoom,
  placeLabels,
  type PlaceNames,
} from "./place-names";
import { labelLines, labelSize } from "./place-names-layer";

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

  it("shows atoll names zoomed out and island names zoomed in, biggest first", () => {
    expect(namesAtZoom(names, 8)).toEqual(names.atolls);
    expect(namesAtZoom(names, 10.5)).toEqual(names.atolls);
    expect(namesAtZoom(names, 11).map((name) => name.name)).toEqual(["Malé"]);
    expect(namesAtZoom(names, 12).map((name) => name.name)).toEqual(["Malé", "Maafushi"]);
    expect(namesAtZoom(names, 16).map((name) => name.name)).toEqual(["Malé", "Maafushi", "Sandbank"]);
    expect(isAtollName(names.atolls[0])).toBe(true);
    expect(isAtollName(names.islands[0])).toBe(false);
  });

  it("keeps the atoll names at every zoom while the file has no island names, biggest first", () => {
    const atolls = [
      { name: "Small", lat: 4, lon: 73, areaHa: 10 },
      { name: "Big", lat: 3, lon: 73, areaHa: 1000 },
    ];
    expect(namesAtZoom({ atolls, islands: [] }, 8).map((name) => name.name)).toEqual(["Big", "Small"]);
    expect(namesAtZoom({ atolls, islands: [] }, 14).map((name) => name.name)).toEqual(["Big", "Small"]);
    expect(namesAtZoom({ atolls, islands: names.islands }, 14).every((name) => !isAtollName(name))).toBe(true);
    // Islands with only blank names count as none, as on Android.
    const blank = [{ name: " ", lat: 4, lon: 73, areaHa: 500, minZoom: 11 }];
    expect(namesAtZoom({ atolls, islands: blank }, 14).map((name) => name.name)).toEqual(["Big", "Small"]);
  });

  it("keeps an island's zoom to the three steps, as the Android app does", () => {
    const islands = [
      { name: "Early", lat: 4, lon: 73, areaHa: 1, minZoom: 3 },
      { name: "Late", lat: 4, lon: 73, areaHa: 1, minZoom: 15 },
    ];
    expect(namesAtZoom({ atolls: [], islands }, 11).map((name) => name.name)).toEqual(["Early"]);
    expect(namesAtZoom({ atolls: [], islands }, 13).map((name) => name.name)).toEqual(["Early", "Late"]);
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

  it("lays labels out in order, leaving out ones that touch a kept label or the screen's edge", () => {
    const items = [
      { id: "a", lat: 50, lon: 50 },
      { id: "b", lat: 54, lon: 50 }, // overlaps a
      { id: "c", lat: 50, lon: 90 },
      { id: "d", lat: 3, lon: 50 }, // hangs off the top
    ];
    const kept = placeLabels(
      items,
      (lat, lon) => ({ x: lon, y: lat }),
      () => ({ width: 20, height: 10 }),
      { width: 200, height: 200 },
    );
    expect(kept.map((item) => item.id)).toEqual(["a", "c"]);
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

  it("ships a names file the overlay can read", () => {
    const file = placeNamesFile as PlaceNames;
    expect(file.attribution).toContain("OpenStreetMap");
    expect(file.atolls.length).toBeGreaterThan(20);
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
