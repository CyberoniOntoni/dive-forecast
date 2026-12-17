import { beforeEach, describe, expect, it, vi } from "vitest";

let readyAt: number | null = null;
const checkModelRun = vi.fn(async () => undefined);
vi.mock("./model-runs", () => ({
  latestRunReadyAt: () => readyAt,
  checkModelRun: (...args: unknown[]) => checkModelRun(...(args as [])),
}));

const { dataKey, seriesAsOf, seriesEpoch, stampOf, WARM_SETTLE_MS } = await import("./map-inputs");

const at = (utc: string) => Date.parse(`${utc}Z`);

beforeEach(() => {
  readyAt = null;
  checkModelRun.mockClear();
});

describe("stampOf", () => {
  it("gives equal parts the same stamp and tells apart parts split in other places", () => {
    expect(stampOf("site", "[]")).toBe(stampOf("site", "[]"));
    expect(stampOf("site", "[]")).toMatch(/^[0-9a-f]{16}$/);
    expect(stampOf("ab", "c")).not.toBe(stampOf("a", "bc"));
    expect(stampOf('{"id":"a"}', "[]")).not.toBe(stampOf('{"id":"a"}', '[{"id":"r1"}]'));
  });
});

describe("dataKey", () => {
  it("is the same while the data files are", () => {
    expect(dataKey()).toBe(dataKey());
  });
});

describe("seriesEpoch", () => {
  it("is null, and asks for the newest run, while it is not known", () => {
    expect(seriesEpoch(at("2026-11-26T11:30:00"))).toBeNull();
    expect(checkModelRun).toHaveBeenCalledWith("meteofrance_currents");
  });

  it("is the start of the first warm-up after the newest run, once that warm-up has had time to finish", () => {
    // A run ready at 10:20 UTC is fetched by the 10:50 warm-up.
    readyAt = at("2026-11-26T10:20:00");
    expect(seriesEpoch(at("2026-11-26T11:30:00"))).toBe(at("2026-11-26T10:50:00"));
    expect(seriesEpoch(at("2026-11-26T11:00:00"))).toBe(at("2026-11-26T10:50:00"));
    // Before then, the warm-up after the Maldives day began (00:00 there is 19:00 UTC).
    expect(seriesEpoch(at("2026-11-26T10:55:00"))).toBe(at("2026-11-25T19:50:00"));
    // A run ready on the minute the warm-up starts is fetched by it.
    readyAt = at("2026-11-26T10:50:00");
    expect(seriesEpoch(at("2026-11-26T11:00:00"))).toBe(at("2026-11-26T10:50:00"));
  });

  it("moves on when a Maldives day begins", () => {
    readyAt = at("2026-11-26T10:20:00");
    expect(seriesEpoch(at("2026-11-26T19:55:00"))).toBe(at("2026-11-26T10:50:00"));
    expect(seriesEpoch(at("2026-11-26T20:00:00"))).toBe(at("2026-11-26T19:50:00"));
  });
});

describe("seriesAsOf", () => {
  it("credits the warm-up with its start, and a map build with a warm-up that has finished", () => {
    const builtAt = at("2026-11-26T11:00:00");
    expect(seriesAsOf(builtAt, true)).toBe(builtAt);
    expect(seriesAsOf(builtAt, false)).toBe(builtAt - WARM_SETTLE_MS);
  });
});
