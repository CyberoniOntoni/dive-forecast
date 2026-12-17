import { afterEach, describe, expect, it, vi } from "vitest";
import { checkModelRun, clearModelRuns, latestRunReadyAt, modelMetaUrl, runReadyAt } from "./model-runs";

const MINUTE = 60 * 1000;

afterEach(() => {
  vi.unstubAllGlobals();
  clearModelRuns();
});

describe("runReadyAt", () => {
  it("is the run's availability time plus the ten minutes Open-Meteo asks for", () => {
    expect(runReadyAt({ last_run_availability_time: 1_797_400_000, last_run_initialisation_time: 1_797_380_000 })).toBe(
      1_797_400_000_000 + 10 * MINUTE,
    );
  });

  it("is null for a body without a usable availability time", () => {
    for (const body of [null, "x", {}, { last_run_availability_time: "1797400000" }, { last_run_availability_time: 0 }]) {
      expect(runReadyAt(body)).toBeNull();
    }
  });
});

describe("checkModelRun", () => {
  it("reads the model's metadata at most once per ten minutes", async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ last_run_availability_time: 1_797_400_000 })));
    vi.stubGlobal("fetch", fetchSpy);
    const now = Date.now();
    expect(await checkModelRun("meteofrance_currents", now)).toBe(1_797_400_000_000 + 10 * MINUTE);
    expect(await checkModelRun("meteofrance_currents", now + 9 * MINUTE)).toBe(1_797_400_000_000 + 10 * MINUTE);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String((fetchSpy.mock.calls[0] as unknown[])[0])).toBe(modelMetaUrl("meteofrance_currents"));
    expect(latestRunReadyAt("meteofrance_currents")).toBe(1_797_400_000_000 + 10 * MINUTE);
    expect(latestRunReadyAt("meteofrance_wave")).toBeNull();
  });

  it("keeps the run it last learnt when a later read fails", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ last_run_availability_time: 1_797_400_000 })));
    const now = Date.now();
    await checkModelRun("meteofrance_wave", now - 20 * MINUTE);
    vi.stubGlobal("fetch", async () => new Response("busy", { status: 503 }));
    expect(await checkModelRun("meteofrance_wave", now)).toBe(1_797_400_000_000 + 10 * MINUTE);
  });

  it("is null when the metadata was never read", async () => {
    vi.stubGlobal("fetch", async () => new Response("busy", { status: 503 }));
    expect(await checkModelRun("meteofrance_currents")).toBeNull();
  });
});
