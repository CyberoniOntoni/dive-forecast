import { describe, expect, it } from "vitest";
import { gapsAlong, ISLAND_ACROSS_KM, mostlyOnReefTop, opensThrough, ReefIndex, reefTopNotGap, rimMouth, trimToOpenWater, type LatLon } from "./outline-gaps";

const OUTLINE: LatLon[] = [
  [3.9, 73.4],
  [3.9, 73.6],
  [4.1, 73.6],
  [4.1, 73.4],
  [3.9, 73.4],
];

function box(south: number, west: number, north: number, east: number): LatLon[] {
  return [
    [south, west],
    [south, east],
    [north, east],
    [north, west],
    [south, west],
  ];
}

/** Reef all round the outline but for the east rim between `gapSouth` and `gapNorth`. */
function rimReef(gapSouth: number, gapNorth: number): ReefIndex {
  const reef = new ReefIndex(4.0);
  reef.add(box(3.898, 73.4, 3.902, 73.6));
  reef.add(box(4.098, 73.4, 4.102, 73.6));
  reef.add(box(3.9, 73.398, 4.1, 73.402));
  reef.add(box(3.9, 73.598, gapSouth, 73.602));
  reef.add(box(gapNorth, 73.598, 4.1, 73.602));
  return reef;
}

describe("gapsAlong", () => {
  it("finds a pass with a second reef 1 km behind it, measured between the reef on either side", () => {
    // About 1 km of open rim; a back reef 1 km inside spans the whole mouth, as at Rassag Place.
    const reef = rimReef(3.995, 4.004);
    reef.add(box(3.99, 73.588, 4.01, 73.591));
    const gaps = gapsAlong(OUTLINE, reef);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].lat).toBeCloseTo(3.9995, 3);
    expect(gaps[0].lon).toBeCloseTo(73.6, 2);
    expect(gaps[0].widthM).toBeGreaterThan(900);
    expect(gaps[0].widthM).toBeLessThan(1100);
  });

  it("finds a pass that bends between reefs inside, with reef 0.15 km off the line through its middle", () => {
    // As at Dhiggiri Kandu: a reef 0.4 km inside comes within 0.2 km of the straight line, not across it.
    const reef = rimReef(3.995, 4.004);
    reef.add(box(4.0009, 73.5955, 4.003, 73.5973));
    expect(gapsAlong(OUTLINE, reef)).toHaveLength(1);
  });

  it("finds none where reef crosses the mouth, or where it is narrower than open water either side", () => {
    const bridged = rimReef(3.995, 4.004);
    bridged.add(box(3.994, 73.599, 4.005, 73.6005));
    expect(gapsAlong(OUTLINE, bridged)).toHaveLength(0);
    // 300 m: no stretch of it is 200 m clear of both sides.
    expect(gapsAlong(OUTLINE, rimReef(3.9985, 4.0012))).toHaveLength(0);
  });
});

describe("rimMouth", () => {
  // The east rim is reef but for 1 km of clear water (3.995 to 4.004 N) and a gap measured between reefs 1.3 km inside it.
  const gap = { lat: 4.006, lon: 73.588, widthM: 600 };

  it("meets the outline at the clear water in front of a gap, not at the outline's nearest point on the reef beside it", () => {
    const mouth = rimMouth(gap, OUTLINE, rimReef(3.995, 4.004))!;
    expect(mouth.lon).toBeCloseTo(73.6, 3);
    // Half the mouth is clear either side: about 300 m from the reef's end at 4.004.
    expect(mouth.lat).toBeGreaterThan(4.0);
    expect(mouth.lat).toBeLessThan(4.0018);
    expect(mouth.widthM).toBe(600);
  });

  it("is no wider than the clear water on the outline", () => {
    const mouth = rimMouth({ ...gap, widthM: 2500 }, OUTLINE, rimReef(3.995, 4.004))!;
    expect(mouth.lat).toBeCloseTo(3.9995, 3);
    expect(mouth.widthM).toBeGreaterThan(850);
    expect(mouth.widthM).toBeLessThan(1050);
  });

  it("goes round a reef to the clear water that is nearest by boat", () => {
    // A second opening further south; a wall of reef inside shuts the nearer one off from the gap.
    const reef = new ReefIndex(4.0);
    reef.add(box(3.9, 73.598, 3.99, 73.602));
    reef.add(box(3.995, 73.598, 4.0, 73.602));
    reef.add(box(4.004, 73.598, 4.1, 73.602));
    reef.add(box(3.998, 73.592, 4.012, 73.594));
    reef.add(box(3.998, 73.592, 4.0, 73.602));
    reef.add(box(4.01, 73.592, 4.012, 73.602));
    const mouth = rimMouth({ lat: 4.002, lon: 73.588, widthM: 300 }, OUTLINE, reef)!;
    expect(mouth.lat).toBeGreaterThan(3.99);
    expect(mouth.lat).toBeLessThan(3.995);
  });

  it("is null where the outline is reef all along", () => {
    expect(rimMouth(gap, OUTLINE, rimReef(4.0, 4.0))).toBeNull();
  });
});

describe("trimToOpenWater", () => {
  // A 2 km crest-walk mouth on the east rim, centred at 4.0 N (lat ± 0.009).
  const mouth = { lat: 4.0, lon: 73.6, widthM: 2000 };

  it("keeps a mouth as it is when an island only reaches its shoulder", () => {
    const islands = new ReefIndex(4.0);
    islands.add(box(4.0095, 73.599, 4.02, 73.602));
    expect(trimToOpenWater(mouth, OUTLINE, islands, 100)).toBe(mouth);
  });

  it("keeps a mouth with no island on it as it is", () => {
    const islands = new ReefIndex(4.0);
    islands.add(box(4.05, 73.55, 4.06, 73.56));
    expect(trimToOpenWater(mouth, OUTLINE, islands, 100)).toBe(mouth);
  });

  it("cuts a mouth to the open water beside an island on its north half", () => {
    const islands = new ReefIndex(4.0);
    islands.add(box(3.995, 73.599, 4.02, 73.602));
    const open = trimToOpenWater(mouth, OUTLINE, islands, 100)!;
    // Open from the mouth's south end (3.991) to ISLAND_ACROSS_KM short of the island's south edge (3.995).
    const northKm = (3.995 - 3.991) * 110.57 - ISLAND_ACROSS_KM;
    expect(open.widthM).toBeGreaterThan(northKm * 1000 - 60);
    expect(open.widthM).toBeLessThan(northKm * 1000 + 30);
    expect(open.lat).toBeCloseTo(3.991 + northKm / 2 / 110.57, 3);
    expect(open.lon).toBeCloseTo(73.6, 4);
  });

  it("counts an island behind the mouth, on the path water takes through it, as on the mouth", () => {
    const islands = new ReefIndex(4.0);
    const behind = 0.3 / (111.32 * Math.cos((4 * Math.PI) / 180));
    islands.add(box(3.985, 73.6 - behind - 0.002, 4.015, 73.6 - behind));
    expect(trimToOpenWater(mouth, OUTLINE, islands, 100)).toBeNull();
  });
});

describe("trimToOpenWater with reef tops", () => {
  it("drops what is left between islands when it is mostly reef flat", () => {
    const mouth = { lat: 4.0, lon: 73.6, widthM: 2000 };
    const islands = new ReefIndex(4.0);
    islands.add(box(3.995, 73.599, 4.02, 73.602));
    const flat = new ReefIndex(4.0);
    flat.add(box(3.985, 73.598, 3.996, 73.602));
    expect(trimToOpenWater(mouth, OUTLINE, islands, 100)).not.toBeNull();
    expect(trimToOpenWater(mouth, OUTLINE, islands, 100, flat)).toBeNull();
    expect(trimToOpenWater(mouth, OUTLINE, islands, 100, new ReefIndex(4.0))).not.toBeNull();
  });
});

describe("mostlyOnReefTop", () => {
  // A 1 km crest-walk mouth on the east rim, centred at 4.0 N (lat ± 0.0045).
  const mouth = { lat: 4.0, lon: 73.6, widthM: 1000 };

  it("is true when reef top covers most of the mouth's line, and false when under half of it", () => {
    const most = new ReefIndex(4.0);
    most.add(box(3.995, 73.599, 4.002, 73.601));
    expect(mostlyOnReefTop(mouth, OUTLINE, most)).toBe(true);
    const less = new ReefIndex(4.0);
    less.add(box(3.995, 73.599, 3.999, 73.601));
    expect(mostlyOnReefTop(mouth, OUTLINE, less)).toBe(false);
  });

  it("reads reef along the mouth's line, not reef across the lagoon behind it", () => {
    const behind = new ReefIndex(4.0);
    behind.add(box(3.99, 73.59, 4.01, 73.595));
    expect(mostlyOnReefTop(mouth, OUTLINE, behind)).toBe(false);
  });
});

describe("reefTopNotGap", () => {
  const mouth = { lat: 4.0, lon: 73.6, widthM: 1000 };
  const reef = new ReefIndex(4.0);
  reef.add(box(3.995, 73.599, 4.002, 73.601));

  it("drops a mouth mostly on reef top, but not a sill or one holding a channel site", () => {
    expect(reefTopNotGap(mouth, [], OUTLINE, reef)).toBe(true);
    expect(reefTopNotGap({ ...mouth, reefFlatBridges: true }, [], OUTLINE, reef)).toBe(false);
    expect(reefTopNotGap(mouth, [{ lat: 4.006, lon: 73.6 }], OUTLINE, reef)).toBe(false);
  });

  it("does not count a channel site beyond half the mouth's width plus 0.3 km as in it", () => {
    // 0.9 km north of the middle: past 0.5 + 0.3 km.
    expect(reefTopNotGap(mouth, [{ lat: 4.0 + 0.9 / 110.57, lon: 73.6 }], OUTLINE, reef)).toBe(true);
  });
});

describe("opensThrough", () => {
  const mouth = { lat: 4.0, lon: 73.6, widthM: 1000 };
  // The east rim's reef flat, 0.7 km wide, whose crest breaks at the mouth; each cut is [south, west, north, east].
  const flat = (...boxes: [number, number, number, number][]) => {
    const reef = new ReefIndex(4.0);
    for (const at of boxes) reef.add(box(...at));
    return reef;
  };

  it("is shut by a reef flat behind a break in the crest", () => {
    // The mouth's own line is clear of reef, so reefTopNotGap lets it through.
    const reef = flat([3.95, 73.594, 4.05, 73.5985]);
    expect(reefTopNotGap(mouth, [], OUTLINE, reef)).toBe(false);
    expect(opensThrough(mouth, OUTLINE, reef)).toBe(false);
  });

  it("is open through a 100 m cut, straight or bent behind a second reef", () => {
    expect(opensThrough(mouth, OUTLINE, flat([3.95, 73.594, 3.9995, 73.6], [4.0005, 73.594, 4.05, 73.6]))).toBe(true);
    const bent = flat([3.95, 73.597, 3.9995, 73.6], [4.0005, 73.597, 4.05, 73.6], [3.9985, 73.5945, 4.0015, 73.5955]);
    expect(opensThrough(mouth, OUTLINE, bent)).toBe(true);
  });

  it("is open through a narrow channel 35 degrees off the rim's normal", () => {
    // Banks as strips 25 m tall, each shifted north as it goes in, leaving a 150 m channel through 0.7 km of reef flat.
    const reef = new ReefIndex(4.0);
    const [kmLat, kmLon] = [110.57, 111.32 * Math.cos((4 * Math.PI) / 180)];
    for (let inKm = 0; inKm < 0.7; inKm += 0.025) {
      const middle = inKm * Math.tan((35 * Math.PI) / 180);
      const [west, east] = [73.6 - (inKm + 0.026) / kmLon, 73.6 - inKm / kmLon];
      reef.add(box(3.95, west, 4.0 + (middle - 0.075) / kmLat, east));
      reef.add(box(4.0 + (middle + 0.075) / kmLat, west, 4.05, east));
    }
    expect(opensThrough({ ...mouth, widthM: 150 }, OUTLINE, reef)).toBe(true);
  });

  it("does not count a cut past the mouth's end, nor a hairline between two mapped shapes", () => {
    // 0.9 km north of the middle: past 0.5 + 0.1 km.
    expect(opensThrough(mouth, OUTLINE, flat([3.95, 73.594, 4.0077, 73.6], [4.0087, 73.594, 4.05, 73.6]))).toBe(false);
    expect(opensThrough(mouth, OUTLINE, flat([3.95, 73.594, 4.0, 73.6], [4.0001, 73.594, 4.05, 73.6]))).toBe(false);
  });

  it("asks for a way past a mouth that lies deep inside the outline", () => {
    // 1.05 km in, with unbroken reef from 0.9 to 1.2 km.
    const deep = { ...mouth, lon: 73.6 - 1.05 / 111.05 };
    const wall = (south: number, north: number): [number, number, number, number] => [south, 73.6 - 1.2 / 111.05, north, 73.6 - 0.9 / 111.05];
    expect(opensThrough(deep, OUTLINE, flat(wall(3.95, 4.05)))).toBe(false);
    expect(opensThrough(deep, OUTLINE, flat(wall(3.95, 3.999), wall(4.001, 4.05)))).toBe(true);
  });

  it("asks no more depth than a narrow arm of the atoll has", () => {
    // An outline 1.2 km across: nowhere in it is 0.7 km from the rim.
    const arm = box(3.9, 73.6 - 1.2 / 111.05, 4.1, 73.6);
    expect(opensThrough({ ...mouth, widthM: 500 }, arm, new ReefIndex(4.0))).toBe(true);
    expect(opensThrough({ ...mouth, widthM: 500 }, arm, flat([3.95, 73.597, 4.05, 73.599]))).toBe(false);
  });

  it("is closed at a blind cove in the reef, for a mouth that lies deep inside a narrow part", () => {
    // 2.5 km across, the mouth 1.14 km in, and water only to 0.67 km.
    const part = box(3.9, 73.6 - 2.5 / 111.05, 4.1, 73.6);
    const deep = { ...mouth, lon: 73.6 - 1.14 / 111.05, widthM: 230 };
    expect(opensThrough(deep, part, flat([3.95, 73.6 - 1.0 / 111.05, 4.05, 73.6 - 0.67 / 111.05]))).toBe(false);
  });

  it("is open past an island down the middle of a narrow arm, and closed where reef fills the arm", () => {
    const arm = box(3.9, 73.6 - 1.2 / 111.05, 4.1, 73.6);
    const strip = (from: number, to: number) => flat([3.98, 73.6 - to / 111.05, 4.02, 73.6 - from / 111.05]);
    expect(opensThrough({ ...mouth, widthM: 500 }, arm, strip(0.5, 0.7))).toBe(true);
    // A wide mouth, with water on the island's far side that it does not reach.
    expect(opensThrough({ ...mouth, widthM: 1600 }, arm, strip(0.35, 0.75))).toBe(true);
    // Water only in the 0.15 km between the outline and the reef.
    expect(opensThrough({ ...mouth, widthM: 500 }, arm, strip(0.15, 1.2))).toBe(false);
  });
});
