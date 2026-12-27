import { describe, expect, it } from "vitest";
import { arcTouches, isCountedMouth, openingsFromCrestArcs } from "./openings";

const perimeter = 20_000;

describe("reef-crest openings", () => {
  it("keeps a 400 m mouth between two crest arcs", () => {
    const gaps = openingsFromCrestArcs(
      [
        { startM: 0, endM: 1000 },
        { startM: 1400, endM: 5000 },
      ],
      perimeter,
    );
    expect(gaps.find((gap) => gap.kind === "opening")).toMatchObject({ alongM: 400, startM: 1000, endM: 1400 });
  });

  it("drops a 40 m crack", () => {
    const gaps = openingsFromCrestArcs(
      [
        { startM: 0, endM: 1000 },
        { startM: 1040, endM: 5000 },
      ],
      perimeter,
    );
    expect(gaps.some((gap) => gap.kind === "opening")).toBe(false);
  });

  it("joins mouths separated by a 40 m crest sliver", () => {
    const gaps = openingsFromCrestArcs(
      [
        { startM: 0, endM: 1000 },
        { startM: 1040, endM: 1100 },
        { startM: 1500, endM: 4000 },
      ],
      perimeter,
    );
    expect(gaps.find((gap) => gap.kind === "opening")).toMatchObject({ alongM: 500, startM: 1000, endM: 1500 });
  });

  it("marks a 4 km bare arc as open coast", () => {
    const gaps = openingsFromCrestArcs(
      [
        { startM: 0, endM: 1000 },
        { startM: 5000, endM: 8000 },
      ],
      perimeter,
    );
    expect(gaps.find((gap) => gap.alongM === 4000)?.kind).toBe("open-coast");
  });

  it("counts a 400 m width and rejects 50 m and 4000 m", () => {
    expect(isCountedMouth({ widthM: 400 })).toBe(true);
    expect(isCountedMouth({ widthM: 50 })).toBe(false);
    expect(isCountedMouth({ widthM: 4000 })).toBe(false);
  });

  it("marks the 12 km bare rest of one crest as open coast", () => {
    const gaps = openingsFromCrestArcs([{ startM: 0, endM: 8000 }], perimeter);
    expect(gaps.find((gap) => gap.kind === "open-coast")).toMatchObject({ alongM: 12000 });
    expect(gaps.some((gap) => gap.kind === "opening")).toBe(false);
  });

  it("measures the same gaps wherever the walk starts, over a crest that crosses the start too", () => {
    const arcs = [
      { startM: 500, endM: 6000 },
      { startM: 6400, endM: 13_000 },
      { startM: 14_200, endM: 19_000 },
    ];
    for (let turn = 0; turn < perimeter; turn += 250) {
      const at = (m: number) => (m + turn) % perimeter;
      const gaps = openingsFromCrestArcs(arcs.map((arc) => ({ startM: at(arc.startM), endM: at(arc.endM) })), perimeter);
      const found = gaps.map((gap) => ({ kind: gap.kind, startM: gap.startM, endM: gap.endM, alongM: gap.alongM, wrapped: gap.wrapped }));
      const gap = (startM: number, endM: number, alongM: number) => ({
        kind: "opening", startM: at(startM), endM: at(endM), alongM, wrapped: at(startM) > at(endM),
      });
      expect(found, `turned by ${turn} m`).toHaveLength(3);
      expect(found, `turned by ${turn} m`).toEqual(expect.arrayContaining([gap(6000, 6400, 400), gap(13_000, 14_200, 1200), gap(19_000, 500, 1500)]));
    }
  });

  it("joins two crests either side of the start of the walk into one wall", () => {
    const gaps = openingsFromCrestArcs(
      [
        { startM: 20, endM: 3000 },
        { startM: 3400, endM: 12_000 },
        { startM: 12_500, endM: 19_990 },
      ],
      perimeter,
    );
    expect(gaps).toHaveLength(2);
    expect(gaps.find((gap) => gap.startM === 3000)).toMatchObject({ endM: 3400, alongM: 400 });
    expect(gaps.find((gap) => gap.startM === 12_000)).toMatchObject({ endM: 12_500, alongM: 500 });
  });

  it("finds the crest at either end of a gap over the start of the walk", () => {
    const over = { startM: 19_000, endM: 300 };
    expect(arcTouches(over, 19_000, perimeter)).toBe(true);
    expect(arcTouches(over, 300, perimeter)).toBe(true);
    expect(arcTouches(over, 0, perimeter)).toBe(false);
    expect(arcTouches({ startM: 15_000, endM: perimeter }, 50, perimeter)).toBe(true);
    expect(arcTouches({ startM: 1000, endM: 2000 }, 2200, perimeter)).toBe(false);
  });
});
