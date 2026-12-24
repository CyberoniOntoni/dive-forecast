import fs from "fs";
import path from "path";
import { describe, expect, it, vi } from "vitest";
import type { ReplayResult } from "../lib/replay";
import { RANGE_BANDS_M } from "../lib/forecast";
import {
  BENCHMARK_CACHE_DIR,
  BENCHMARK_DATASET_PATH,
  BENCHMARK_MIN_ACCURACY_PCT,
  combineReplayResults,
  parseCliArgs,
  REPLAY_OUT_PATH,
  runBenchmarkSuite,
  writeResults,
} from "../scripts/replay";

// The benchmark runner behind `npm run replay`, run in process: these never write data/replay.json or
// data/benchmark-results.json (only main() does), so `npm test` leaves the tree clean.
describe("benchmark replay runner", () => {
  it("passes on the fixture reports and scores only the site asked for", () => {
    const all = runBenchmarkSuite(parseCliArgs(["--benchmark"]));
    expect(all.ok).toBe(true);
    expect(all.failures).toBe(0);
    expect(all.metrics.totalReports).toBe(40);
    expect(all.problems).toEqual([]);
    // Moving water the forecast calls slack stays rare.
    expect(all.metrics.flowReports).toBe(35);
    expect(all.metrics.missedFlowReports).toBeLessThan(6);

    const one = runBenchmarkSuite(parseCliArgs(["--benchmark", "--site", "miyaru-kandu"]));
    expect(one.siteResults.map((site) => site.siteId)).toEqual(["miyaru-kandu"]);
    expect(one.metrics.totalReports).toBe(9);
  });

  it("fails when the reports ran the other way from the forecast, or there is nothing to score", () => {
    const readFile = fs.readFileSync;
    const dataset = JSON.parse(readFile(BENCHMARK_DATASET_PATH, "utf8")) as { reports: { direction: string }[] };
    const benchmarkWith = (reports: unknown[]) => {
      const spy = vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, options?: never) =>
        file === BENCHMARK_DATASET_PATH ? JSON.stringify({ reports }) : readFile(file, options)) as typeof fs.readFileSync);
      try {
        return runBenchmarkSuite(parseCliArgs(["--benchmark"]));
      } finally {
        spy.mockRestore();
      }
    };
    expect(benchmarkWith(dataset.reports).ok).toBe(true);

    const turned = dataset.reports.map((report) => ({ ...report, direction: report.direction === "incoming" ? "outgoing" : "incoming" }));
    const backwards = benchmarkWith(turned);
    expect(backwards.metrics.totalReports).toBe(40);
    // No report comes out at high confidence, so only the accuracy floor can catch it.
    expect(backwards.failures).toBe(0);
    expect(backwards.metrics.directionalAccuracyPct).toBeLessThan(BENCHMARK_MIN_ACCURACY_PCT);
    expect(backwards.problems).toEqual(["direction accuracy under 80%"]);
    expect(backwards.ok).toBe(false);

    expect(benchmarkWith([])).toMatchObject({ ok: false, failures: 0, problems: ["no report could be scored"] });
  });

  it("fails when some of its reports can no longer be scored, however well the rest do", () => {
    const readFile = fs.readFileSync;
    const lost = path.join(BENCHMARK_CACHE_DIR, "3.8966_73.5015.json");
    const spy = vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, options?: never) => {
      if (file === lost) throw new Error("ENOENT");
      return readFile(file, options);
    }) as typeof fs.readFileSync);
    try {
      const partial = runBenchmarkSuite(parseCliArgs(["--benchmark"]));
      expect(partial.metrics.directionalAccuracyPct).toBeGreaterThanOrEqual(BENCHMARK_MIN_ACCURACY_PCT);
      expect(partial).toMatchObject({ ok: false, problems: ["only 30 of 40 reports scored"] });
    } finally {
      spy.mockRestore();
    }
  });

  it("refuses an option whose value was forgotten", () => {
    expect(() => parseCliArgs(["--out", "--benchmark"])).toThrow("--out needs a value.");
    expect(() => parseCliArgs(["--site"])).toThrow("--site needs a value.");
    expect(parseCliArgs(["--site", "miyaru-kandu", "--out", "x.json"])).toEqual({ mode: "benchmark", siteId: "miyaru-kandu", outPath: "x.json" });
  });

  it("fails when the forecast calls everything slack, which has no direction to get wrong", () => {
    const { slack } = RANGE_BANDS_M;
    RANGE_BANDS_M.slack = 99;
    try {
      const flat = runBenchmarkSuite(parseCliArgs(["--benchmark"]));
      expect(flat.metrics.directionalAccuracyPct).toBeGreaterThanOrEqual(BENCHMARK_MIN_ACCURACY_PCT);
      expect(flat).toMatchObject({ ok: false, failures: 0, problems: ["over 15% of moving water called slack"] });
    } finally {
      RANGE_BANDS_M.slack = slack;
    }
  });

  it("replays the benchmark unless told otherwise, and only the whole of it writes what the live app reads", () => {
    expect(parseCliArgs([]).mode).toBe("benchmark");
    const written: string[] = [];
    const write = vi.spyOn(fs, "writeFileSync").mockImplementation(() => undefined);
    const rename = vi.spyOn(fs, "renameSync").mockImplementation((_from, to) => void written.push(String(to)));
    try {
      const result = runBenchmarkSuite(parseCliArgs(["--site", "miyaru-kandu"]));
      for (const args of [["--site", "miyaru-kandu"], ["--store"], ["--dataset", "other.json"]]) {
        expect(writeResults(parseCliArgs(args), result), args[0]).toEqual([]);
      }
      expect(written).toEqual([]);
      expect(writeResults(parseCliArgs([]), result)).toEqual([REPLAY_OUT_PATH]);
      expect(written).toEqual([REPLAY_OUT_PATH]);
    } finally {
      write.mockRestore();
      rename.mockRestore();
    }
  });

  it("fails on a site that does not exist, so CI cannot pass on a typo", () => {
    const result = runBenchmarkSuite(parseCliArgs(["--benchmark", "--site", "non-existent-site-id"]));
    expect(result.siteResults).toHaveLength(0);
    expect(result.ok).toBe(false);
    expect(result.failures).toBe(1);
    expect(result.siteNotFound).toBe(true);
  });

  it("pools directional matches by report, not by averaging site accuracies", () => {
    const siteResult = (totalReports: number, directionalAccuracyPct: number): ReplayResult => ({
      ok: true,
      failures: 0,
      strengthMismatches: 0,
      metrics: {
        totalReports,
        directionalAccuracyPct,
        slackTimingDeviationMins: 0,
        slackReports: 0,
        falseHighConfidenceRatePct: 0,
        flowReports: totalReports,
        missedFlowReports: 0,
        confidenceBreakdown: {
          high: { count: 0, accuracyPct: 0 },
          medium: { count: 0, accuracyPct: 0 },
          low: { count: totalReports, accuracyPct: directionalAccuracyPct },
        },
      },
    });
    // Site A: 1 of 2 right (50%). Site B: 72 of 90 right (80%). By report 73 / 92; a mean of sites would be 65%.
    const combined = combineReplayResults([siteResult(2, 50), siteResult(90, 80)]);
    expect(combined.metrics.totalReports).toBe(92);
    expect(combined.metrics.directionalAccuracyPct).toBeCloseTo((73 / 92) * 100, 2);
    expect(combined.metrics.confidenceBreakdown.low.count).toBe(92);
  });
});
