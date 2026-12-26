import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIELD_LAND, FIELD_NONE, FIELD_OTHER, FIELD_OUTSIDE, FIELD_UNKNOWN } from "./shelter-field";
import type { Offshore } from "./sea-state";

let made = 0;
let offshore: Offshore | null = null;
vi.mock("./sea-state", async (actual) => {
  const real = await actual<typeof import("./sea-state")>();
  return {
    ...real,
    loadOffshore: async () => offshore,
    seaStateHours: (input: Parameters<typeof real.seaStateHours>[0]) => {
      made += 1;
      return real.seaStateHours(input);
    },
  };
});

const { shelterView } = await import("./shelter-grid");

/** Waves from every side for two days, but for the hours in `gaps`. */
function waves(key: string, gaps: string[] = []): Offshore {
  const times = Array.from({ length: 48 }, (_, hour) => new Date(Date.UTC(2026, 11, 26, hour)).toISOString().slice(0, 13) + ":00").filter((time) => !gaps.includes(time));
  const hours = (fromDeg: number) => times.map((time) => ({ time, swell: { heightM: 1, fromDeg, periodS: 10 }, secondarySwell: null, windWave: null }));
  return {
    key,
    sides: [0, 45, 90, 135, 180, 225, 270, 315].map((sideDeg) => ({ sideDeg, hours: hours(sideDeg) })),
    wind: times.map((time) => ({ time, speedMs: 5, fromDeg: 90 })),
    fetchedAt: 1,
    stale: false,
  };
}

// Wide enough that only the 500 m cells are sent.
const view = { south: 3.6, west: 73.2, north: 4.4, east: 73.8 };

describe("shelterView", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 14:40 in the Maldives: the pins show 15:00.
    vi.setSystemTime(new Date("2026-12-26T09:40:00Z"));
    made = 0;
  });
  afterEach(() => vi.useRealTimers());

  it("shows the pins' hour, and offers today's hours to the end of the waves", async () => {
    offshore = waves("a");
    const now = await shelterView(view);
    expect(now.time).toBe("2026-12-26T15:00");
    expect(now.hours[0]).toBe("2026-12-26T00:00");
    expect(now.hours.at(-1)).toBe("2026-12-27T23:00");
    expect((await shelterView(view, "2026-12-26T09:00")).time).toBe("2026-12-26T09:00");
    expect((await shelterView(view, "2027-01-20T09:00")).time).toBe("2026-12-26T15:00");
  });

  it("keeps now among the hours when the waves have a gap there, and reads it as unknown", async () => {
    offshore = waves("gap", ["2026-12-26T15:00"]);
    const now = await shelterView(view);
    expect(now.time).toBe("2026-12-26T15:00");
    expect(now.hours.slice(14, 17)).toEqual(["2026-12-26T14:00", "2026-12-26T15:00", "2026-12-26T16:00"]);
    const water = now.atolls.flatMap(({ values }) => [...Buffer.from(values, "base64")]).filter((cell) => ![FIELD_LAND, FIELD_NONE, FIELD_OTHER].includes(cell));
    expect(water.length).toBeGreaterThan(0);
    expect(water.every((cell) => (cell & ~FIELD_OUTSIDE) === FIELD_UNKNOWN)).toBe(true);
  });

  it("works an atoll out once per hour and series", async () => {
    offshore = waves("b");
    const first = await shelterView(view);
    expect(first.atolls.length).toBeGreaterThan(0);
    const once = made;
    expect(once).toBeGreaterThan(0);
    expect(await shelterView(view)).toEqual(first);
    expect(made).toBe(once);
    offshore = waves("c");
    await shelterView(view);
    expect(made).toBe(2 * once);
  });
});
