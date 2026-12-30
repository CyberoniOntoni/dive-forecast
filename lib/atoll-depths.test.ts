import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { constrictionFactor, sectionInput } from "./forecast";
import type { Channel } from "./channels";
import { channelDepthM } from "./load-site";
import type { Catalog } from "./types";

const catalog = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "sites.json"), "utf8")) as Catalog;

describe("catalog depths", () => {
  it("keeps every lagoon mean between 10 and 120 m with an http source", () => {
    for (const atoll of catalog.atolls) {
      if (atoll.lagoonMeanDepthM == null) continue;
      expect(atoll.lagoonMeanDepthM).toBeGreaterThanOrEqual(10);
      expect(atoll.lagoonMeanDepthM).toBeLessThanOrEqual(120);
      expect(atoll.lagoonDepthSourceUrl).toMatch(/^https?:\/\//);
    }
  });

  it("gives every measured channel a positive width, a depth kind and an http source", () => {
    for (const site of catalog.sites) {
      if (site.channelDepthM == null) continue;
      expect(site.channelWidthM).toBeGreaterThan(0);
      expect(site.channelDepthKind).toBeDefined();
      expect(site.channelSourceUrl).toMatch(/^https?:\/\//);
    }
  });

  it("sizes a channel only from a mean or typical depth", () => {
    const maximum = { channelWidthM: 500, channelDepthM: 25, channelDepthKind: "max" as const };
    expect(sectionInput(maximum)).toEqual({});
    expect(sectionInput({ ...maximum, channelDepthKind: undefined })).toEqual({});
    expect(sectionInput({ ...maximum, channelDepthKind: "typical" })).toEqual({ channelWidthM: 500, channelDepthM: 25 });
  });

  it("sizes an unsized channel from its Atlas or reef-gap width and the dive depth, never the grid width", () => {
    const dive = { diveMaxM: 30, gridWidthM: 300, gridDepthMeanM: 12, gridDepthConfidence: "low" as const };
    expect(sectionInput(dive)).toEqual({});
    expect(sectionInput({ ...dive, gapWidthM: 480 })).toEqual({ channelWidthM: 480, channelDepthM: 30 });
    const atlas = { ...dive, gapWidthM: 480, atlasWidthM: 620 };
    expect(sectionInput({ ...atlas, atlasWidthConfidence: "checked" })).toEqual({ channelWidthM: 620, channelDepthM: 30 });
    expect(sectionInput({ ...atlas, atlasWidthConfidence: "low" })).toEqual({ channelWidthM: 480, channelDepthM: 30 });
    // No dive depth: as deep as a pass gets, so a narrow cut is still narrow and a wide one gets no boost.
    expect(sectionInput({ gapWidthM: 480 })).toEqual({ channelWidthM: 480, channelDepthM: 45 });
    const boost = (gapWidthM: number) => {
      const { channelWidthM, channelDepthM } = sectionInput({ gapWidthM });
      return constrictionFactor(channelWidthM, channelDepthM);
    };
    expect(boost(150)).toBe(1.5);
    expect(boost(220)).toBeCloseTo(1.5, 2);
    expect(boost(1044)).toBe(1);
    // A thila dived shallower than the grid's mean floor takes the floor, when the crossing is of its own channel.
    const thila = { diveMaxM: 14, gapWidthM: 1900, gridWidthM: 1720, gridDepthMeanM: 19, gridDepthMaxM: 25 };
    expect(sectionInput(thila)).toEqual({ channelWidthM: 1900, channelDepthM: 19 });
    // Not when the crossing ran onto the ocean slope, or across a different gap; the deepest point never counts.
    expect(sectionInput({ ...thila, gridDepthMaxM: 60 })).toEqual({ channelWidthM: 1900, channelDepthM: 14 });
    expect(sectionInput({ ...thila, gridWidthM: 2600 })).toEqual({ channelWidthM: 1900, channelDepthM: 14 });
    // A published hydraulic section and an ok grid crossing still come first.
    expect(sectionInput({ ...atlas, gridDepthConfidence: "ok" })).toEqual({ channelWidthM: 300, channelDepthM: 12 });
  });

  it("sizes a channel in a hand-traced cut by that cut, never by an older width that disagrees", () => {
    const sites = new Map(catalog.sites.map((site) => [site.id, site]));
    const file = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "openings.json"), "utf8")) as {
      openings: { widthM: number; sites: string[]; handTraced?: boolean }[];
    };
    const cuts = file.openings.filter((opening) => opening.handTraced);
    expect(cuts.length).toBeGreaterThan(50);
    for (const cut of cuts) {
      for (const id of cut.sites) {
        const width = sectionInput(sites.get(id)!).channelWidthM;
        // An ok grid crossing at the pin may read the same opening a little wider (Prisca Head, 760 m of 630).
        const agrees = width == null || Math.abs(width - cut.widthM) <= 0.35 * cut.widthM;
        expect([id, width, agrees]).toEqual([id, width, true]);
      }
    }
  });

  it("keeps every Atlas width between 100 m and 2.5 km with a confidence", () => {
    const measured = catalog.sites.filter((site) => site.atlasWidthM != null);
    expect(measured.length).toBeGreaterThan(0);
    for (const site of measured) {
      expect(site.atlasWidthM).toBeGreaterThanOrEqual(100);
      expect(site.atlasWidthM).toBeLessThanOrEqual(2500);
      expect(["checked", "low"]).toContain(site.atlasWidthConfidence);
    }
  });

  it("keeps every grid crossing whole: width, mean no deeper than its maximum, and a confidence", () => {
    const measured = catalog.sites.filter((site) => site.gridDepthMeanM != null);
    expect(measured.length).toBeGreaterThan(0);
    for (const site of measured) {
      expect(site.gridWidthM).toBeGreaterThanOrEqual(100);
      expect(site.gridDepthMeanM).toBeGreaterThan(0);
      expect(site.gridDepthMaxM).toBeGreaterThanOrEqual(site.gridDepthMeanM!);
      expect(["ok", "low"]).toContain(site.gridDepthConfidence);
    }
  });

  it("sizes a channel from an ok grid crossing only when it has no published hydraulic section", () => {
    const grid = { gridWidthM: 700, gridDepthMeanM: 25, gridDepthConfidence: "ok" as const };
    expect(sectionInput(grid)).toEqual({ channelWidthM: 700, channelDepthM: 25 });
    expect(sectionInput({ ...grid, gridDepthConfidence: "low" })).toEqual({});
    const published = { channelWidthM: 500, channelDepthM: 30, channelDepthKind: "typical" as const };
    expect(sectionInput({ ...grid, ...published })).toEqual({ channelWidthM: 500, channelDepthM: 30 });
    expect(sectionInput({ ...grid, ...published, channelDepthKind: "max" })).toEqual({ channelWidthM: 700, channelDepthM: 25 });
  });

  it("keeps each channel record once, with a size, a depth kind for any depth and an http source", () => {
    const records = catalog.channels ?? [];
    expect(new Set(records.map((record) => record.id)).size).toBe(records.length);
    for (const record of records) {
      expect(record.widthM ?? record.depthM).toBeGreaterThan(0);
      if (record.depthM != null) expect(record.depthKind).toBeDefined();
      expect(record.sourceUrl).toMatch(/^https?:\/\//);
    }
  });

  it("points every channel lead at a record that fits its basis", () => {
    const byId = new Map((catalog.channels ?? []).map((record) => [record.id, record]));
    for (const site of catalog.sites) {
      for (const lead of site.channelLeads ?? []) {
        const record = byId.get(lead.channel);
        expect(record, `${site.id} -> ${lead.channel}`).toBeDefined();
        if (lead.basis === "depth-only") expect(record?.widthM).toBeUndefined();
        if (lead.basis === "conflict") expect(site.channelWidthM).toBeDefined();
      }
    }
  });
});

it("takes a channel's dive depth as its floor only where it is deeper than channels run anyway", () => {
  const depth = (floorM: number | undefined, floorFrom: "dive" | "owner" | "grid" | "satellite" | undefined, widthM = 400) => channelDepthM({ widthM, floorM, floorFrom } as Channel);
  // A dive to 18 m says the floor is at least that deep, no more than a channel nobody has read.
  expect(depth(18, "dive")).toBe(depth(undefined, undefined));
  expect(depth(40, "dive")).toBeGreaterThan(depth(18, "dive"));
  expect(depth(18, "owner")).toBeLessThan(depth(18, "dive"));
  // A cut 35 m wide is no 30 m deep, unless it was read so.
  expect(depth(undefined, undefined, 35)).toBeLessThan(8);
  expect(depth(7.5, "satellite", 35)).toBe(depth(undefined, undefined, 35));
  expect(depth(30, "owner", 35)).toBe(depth(30, "owner"));
});
