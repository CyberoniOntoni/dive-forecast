import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeWeek, type WeekSite } from "@/lib/nowcast-week";
import type { HourForecast } from "@/lib/types";

let weeks: WeekSite[] | Error = [];
vi.mock("@/lib/actions", () => ({ listSites: async () => [] }));
vi.mock("@/lib/nowcast-cache", () => ({
  listedWeek: async () => {
    if (weeks instanceof Error) throw weeks;
    return weeks;
  },
}));

const { GET } = await import("@/app/api/v1/nowcast/week/route");
const { apiGlance } = await import("@/lib/api-v1");

const at = (time: string, direction: HourForecast["direction"], strength: HourForecast["strength"]): HourForecast => ({
  time,
  direction,
  strength,
  confidence: "low",
  levelM: 0,
});
const HOURS = [
  at("2026-12-26T00:00", "incoming", "mild"),
  at("2026-12-26T01:00", "outgoing", "too_strong"),
  // No 02:00.
  at("2026-12-26T03:00", "incoming", "mild"),
];
const site: WeekSite = {
  siteId: "kandu",
  inwardBearingDeg: 40,
  outgoingBearingDeg: 250,
  bearingSource: "rim-derived",
  forecastRoute: "channel",
  alongHeadingDeg: null,
  stale: false,
  fetchedAt: 5,
  ...encodeWeek(HOURS),
};

beforeEach(() => {
  weeks = [site];
});
afterEach(() => vi.restoreAllMocks());

describe("GET /api/v1/nowcast/week", () => {
  it("gives each hour the glance the forecast gives it, each different one once", async () => {
    const response = await GET();
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
    const [week] = (await response.json()).sites;
    expect(week).toMatchObject({ siteId: "kandu", from: "2026-12-26T00:00", stale: false, fetchedAt: 5, hours: [0, 1, -1, 0] });
    expect(week.looks).toHaveLength(2);
    expect(week.looks[0].glance).toEqual(apiGlance(HOURS[0], site));
    expect(week.looks[1]).toMatchObject({ strength: "too_strong", glance: { arrowBearing: 250, tone: "stop", label: "very strong" } });
  });

  it("draws no arrow where there is no bearing, and has no hours for a site with none", async () => {
    weeks = [
      { ...site, inwardBearingDeg: null },
      { ...site, siteId: "dry", from: null, codes: "" },
    ];
    const { sites } = await (await GET()).json();
    expect(sites[0]).toMatchObject({ looks: [], hours: [-1, -1, -1, -1] });
    expect(sites[1]).toMatchObject({ from: null, looks: [], hours: [] });
  });

  it("answers a failed build as an error that is not kept", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    weeks = new Error("R2 is down");
    const response = await GET();
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
