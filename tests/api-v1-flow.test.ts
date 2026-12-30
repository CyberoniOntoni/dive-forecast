import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlowLimited, type FlowFieldView } from "@/lib/flow-wire";

/** What the mocked actions answer, and the calls they had. */
let field: FlowFieldView = { time: "2026-11-28T15:00", atolls: [] };
let shapes: { outline: [number, number][]; islands: [number, number][][]; reefs?: number[][][] } | null = null;
const calls: unknown[][] = [];
let limited = false;
vi.mock("@/lib/actions", () => ({
  getFlowField: async (time: string) => {
    calls.push(["field", time]);
    if (limited) throw new FlowLimited();
    return field;
  },
  getFlowShapes: async (wayId: string) => {
    calls.push(["shapes", wayId]);
    return shapes;
  },
}));

const flowRoute = await import("@/app/api/v1/flow/route");
const shapesRoute = await import("@/app/api/v1/flow/shapes/[wayId]/route");

const WHOLE: FlowFieldView["atolls"][number] = { wayId: "42", atollId: "felidhoo", lagoon: null, ocean: [], channels: [], walls: [], gaps: [], reef: [] };

const ask = (path: string) => new Request(`https://50bar.app/api/v1/flow${path}`);

beforeEach(() => {
  calls.length = 0;
  limited = false;
  // One outline in and none missing: a whole field.
  field = { time: "2026-11-28T15:00", atolls: [WHOLE], missing: 0 };
  shapes = null;
  // 28 Nov 2026, 14:40 in the Maldives.
  vi.useFakeTimers({ now: Date.UTC(2026, 10, 28, 9, 40), toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/v1/flow", () => {
  it("gives the field's atolls allow-listed, with the old `walls` left out and missing parts as empty", async () => {
    field = {
      time: "2026-11-28T15:00",
      missing: 2,
      land: [{ south: 4, north: 4.01, west: 73, east: 73.01 }],
      atolls: [
        {
          wayId: "671807065",
          atollId: "south-male",
          box: { south: 3.8, north: 4.1, west: 73.3, east: 73.6 },
          lagoon: { south: 3.8, west: 73.3, stepLat: 0.01, stepLon: 0.01, rows: 1, columns: 2, vectors: "AQIDBA==" },
          ocean: [{ lat: 3.7, lon: 73.2, east: 0.4, north: -0.1 }],
          channels: [{ id: "kandooma-thila", widthM: 300 }],
          walls: ["cocoa-corner"],
          gaps: [{ lat: 3.9, lon: 73.5, widthM: 250, headingDeg: 270, knots: 1.6, siteIds: ["kandooma-thila"], areaM2: 6000, meanKnots: 0.6, inward: false }],
          reef: [{ lat: 3.95, lon: 73.55, knots: -0.8 }],
          rim: [{ lat: 3.85, lon: 73.4, lengthM: 900, depthM: 15, knots: -0.3 }],
        },
        {
          wayId: "42",
          atollId: "felidhoo",
          lagoon: null,
          ocean: [],
          channels: [],
          walls: [],
        },
      ],
    };
    const response = await flowRoute.GET(ask("?time=2026-11-28T15:00"));
    expect(response.status).toBe(200);
    expect(calls).toEqual([["field", "2026-11-28T15:00"]]);
    const body = await response.json();
    const first = field.atolls[0];
    expect(body).toEqual({
      apiVersion: 1,
      time: "2026-11-28T15:00",
      missing: 2,
      land: field.land,
      atolls: [first, { wayId: "42", atollId: "felidhoo", box: null, lagoon: null, ocean: [], channels: [], walls: [], gaps: [], reef: [] }],
    });
  });

  it("takes no time as the current Maldives hour, kept only a minute", async () => {
    const response = await flowRoute.GET(ask(""));
    expect(calls).toEqual([["field", "2026-11-28T14:00"]]);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=60");
  });

  it("asks a visitor at the limit to wait, and lets no cache keep that answer", async () => {
    limited = true;
    const response = await flowRoute.GET(ask("?time=2026-11-28T15:00"));
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("15");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect((await response.json()).error.code).toBe("too_many");
  });

  it("lets a cache keep a whole field for an asked hour, but not one with outlines left out", async () => {
    expect((await flowRoute.GET(ask("?time=2026-11-28T15:00"))).headers.get("Cache-Control")).toBe("public, max-age=300");
    field = { time: "2026-11-28T15:00", atolls: [], missing: 1 };
    expect((await flowRoute.GET(ask("?time=2026-11-28T15:00"))).headers.get("Cache-Control")).toBe("no-store");
    // A field saved before `missing` was counted, with no outline in yet, is partial too.
    field = { time: "2026-11-28T15:00", atolls: [] };
    expect((await flowRoute.GET(ask("?time=2026-11-28T15:00"))).headers.get("Cache-Control")).toBe("no-store");
  });

  it("refuses a malformed hour, and one outside a day back to the end of the forecast week", async () => {
    for (const query of ["?time=2026-11-28T15:30", "?time=tomorrow", "?time=2026-11-26T09:00", "?time=2026-12-08T09:00"]) {
      const response = await flowRoute.GET(ask(query));
      expect(response.status, query).toBe(400);
      expect((await response.json()).error.code).toBe("bad_request");
    }
    expect(calls).toEqual([]);
  });
});

describe("GET /api/v1/flow/shapes/{wayId}", () => {
  const get = (wayId: string) => shapesRoute.GET(ask(`/shapes/${wayId}`), { params: Promise.resolve({ wayId }) });

  it("gives the outline and islands rounded, the reef tops as encoded, kept for a day", async () => {
    shapes = {
      outline: [
        [4.123456789, 73.4],
        [4.2, 73.5],
        [4.1, 73.6],
      ],
      islands: [],
      reefs: [[[7340000, 412000, 10, 0, 0, 10, -10, -10]]],
    };
    const response = await get("671807065");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("max-age=86400");
    expect(await response.json()).toEqual({
      apiVersion: 1,
      wayId: "671807065",
      outline: [
        [4.12346, 73.4],
        [4.2, 73.5],
        [4.1, 73.6],
      ],
      islands: [],
      reefs: shapes.reefs,
    });
  });

  it("sends no reef tops as an empty list", async () => {
    shapes = { outline: [[4, 73], [4.1, 73.1], [4, 73.2]], islands: [] };
    expect((await (await get("1")).json()).reefs).toEqual([]);
  });

  it("is 404 for an unknown or malformed outline", async () => {
    expect((await get("42")).status).toBe(404);
    expect((await get("abc")).status).toBe(404);
    expect(calls).toEqual([["shapes", "42"]]);
  });
});
