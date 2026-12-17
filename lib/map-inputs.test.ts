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

  it("changes with the deploy's stamp, so a deploy that changes only code makes the builds again", async () => {
    vi.stubEnv("DEPLOY_STAMP", "another-build");
    vi.resetModules();
    try {
      const other = await import("./map-inputs");
      expect(other.dataKey()).not.toBe(dataKey());
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("seriesEpoch", () => {
  it("is null while the newest run is not known", () => {
    expect(seriesEpoch(at("2026-11-26T11:30:00"))).toBeNull();
  });

  it("asks for the newest run on every call, known or not, so a quiet isolate learns a new one", () => {
    seriesEpoch(at("2026-11-26T11:30:00"));
    readyAt = at("2026-11-26T10:20:00");
    seriesEpoch(at("2026-11-26T11:30:00"));
    expect(checkModelRun).toHaveBeenCalledTimes(2);
    expect(checkModelRun).toHaveBeenCalledWith("meteofrance_currents");
  });

  it("is the newest run's ready time, once the warm-up after it has had time to fetch it", () => {
    // A run ready at 10:20 UTC is fetched by the 10:50 warm-up.
    readyAt = at("2026-11-26T10:20:00");
    expect(seriesEpoch(at("2026-11-26T11:30:00"))).toBe(at("2026-11-26T10:20:00"));
    expect(seriesEpoch(at("2026-11-26T10:50:00") + WARM_SETTLE_MS)).toBe(at("2026-11-26T10:20:00"));
    // Before then, the start of the Maldives day (00:00 there is 19:00 UTC).
    expect(seriesEpoch(at("2026-11-26T10:55:00"))).toBe(at("2026-11-25T19:00:00"));
  });

  it("moves on to the Maldives day once its warm-up has had time", () => {
    readyAt = at("2026-11-26T10:20:00");
    expect(seriesEpoch(at("2026-11-26T19:55:00"))).toBe(at("2026-11-26T10:20:00"));
    expect(seriesEpoch(at("2026-11-26T20:00:00"))).toBe(at("2026-11-26T19:00:00"));
  });
});

describe("seriesAsOf", () => {
  it("is when the oldest series read was fetched, or the build time when none was read", () => {
    const builtAt = at("2026-11-26T11:00:00");
    expect(seriesAsOf({ oldest: at("2026-11-26T10:51:00"), incomplete: false }, builtAt)).toBe(at("2026-11-26T10:51:00"));
    expect(seriesAsOf({ oldest: Number.POSITIVE_INFINITY, incomplete: true }, builtAt)).toBe(builtAt);
  });
});
