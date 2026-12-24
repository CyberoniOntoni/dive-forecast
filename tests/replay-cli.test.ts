import fs from "fs";
import path from "path";
import { describe, expect, it, vi } from "vitest";
import type { ReplayResult } from "../lib/replay";
import { RANGE_BANDS_M } from "../lib/forecast";
import {
  BENCHMARK_CACHE_DIR,
  BENCHMARK_DATASET_PATH,
  BENCHMARK_MIN_ACCURACY_PCT,
  BENCHMARK_SCORED_REPORTS,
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
    expect(all.metrics.flowReports).toBe(35);
    // Every scored site is listed with all its reports, or losing one would pass.
    const scored = all.siteResults.filter((site) => site.evaluatedReports > 0);
    expect(Object.fromEntries(scored.map((site) => [site.siteId, site.evaluatedReports]))).toEqual(BENCHMARK_SCORED_REPORTS);

    const one = runBenchmarkSuite(parseCliArgs(["--benchmark", "--site", "miyaru-kandu"]));
    expect(one.siteResults.map((site) => site.siteId)).toEqual(["miyaru-kandu"]);
    expect(one.metrics.totalReports).toBe(9);
    // The benchmark's limits, such as the other sites' reports, are not for one site.
    expect(one.problems).toEqual([]);
  });

  type FixtureReport = { siteId: string; direction: string };
  const readFile = fs.readFileSync;
  const fixtureReports = (JSON.parse(readFile(BENCHMARK_DATASET_PATH, "utf8")) as { reports: FixtureReport[] }).reports;
  const benchmarkWith = (reports: readonly FixtureReport[]) => {
    const spy = vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, options?: never) =>
      file === BENCHMARK_DATASET_PATH ? JSON.stringify({ reports }) : readFile(file, options)) as typeof fs.readFileSync);
    try {
      return runBenchmarkSuite(parseCliArgs(["--benchmark"]));
    } finally {
      spy.mockRestore();
    }
  };
  const turned = (report: FixtureReport) => ({ ...report, direction: report.direction === "incoming" ? "outgoing" : "incoming" });

  it("fails when the reports ran the other way from the forecast, or there is nothing to score", () => {
    const backwards = benchmarkWith(fixtureReports.map(turned));
    expect(backwards.metrics.totalReports).toBe(40);
    // No report comes out at high confidence, so the confidence check cannot catch it.
    expect(backwards.failures).toBe(0);
    expect(backwards.ok).toBe(false);
    expect(backwards.problems).toContain("direction accuracy under 80%");

    expect(benchmarkWith([])).toMatchObject({ ok: false, failures: 0, problems: ["no report could be scored"] });
  });

  it("fails when they ran the other way at any one site, which the reports pulling each other hide from the total", () => {
    for (const siteId of Object.keys(BENCHMARK_SCORED_REPORTS)) {
      const run = benchmarkWith(fixtureReports.map((report) => (report.siteId === siteId ? turned(report) : report)));
      expect(run.ok, siteId).toBe(false);
      expect(run.problems, siteId).toEqual(expect.arrayContaining([expect.stringMatching(`^${siteId}: the model alone runs the reported way for [0-2] of`)]));
    }
  });

  it("fails when some of its reports can no longer be scored, however well the rest do", () => {
    const lost = path.join(BENCHMARK_CACHE_DIR, "3.8966_73.5015.json");
    const spy = vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, options?: never) => {
      if (file === lost) throw new Error("ENOENT");
      return readFile(file, options);
    }) as typeof fs.readFileSync);
    try {
      const partial = runBenchmarkSuite(parseCliArgs(["--benchmark"]));
      expect(partial.metrics.directionalAccuracyPct).toBeGreaterThanOrEqual(BENCHMARK_MIN_ACCURACY_PCT);
      expect(partial).toMatchObject({ ok: false, problems: ["kandooma-thila: only 0 of 10 reports scored"] });
    } finally {
      spy.mockRestore();
    }
  });

  it("refuses an option it does not know, and one whose value was forgotten", () => {
    expect(() => parseCliArgs(["--stroe"])).toThrow("Unknown option --stroe.");
    expect(() => parseCliArgs(["--dataset=mine.json"])).toThrow("Unknown option");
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
      expect(flat).toMatchObject({ ok: false, problems: ["over 15% of moving water called slack by the model alone"] });
    } finally {
      RANGE_BANDS_M.slack = slack;
    }
  });

  it("replays the benchmark unless told otherwise, and only the whole of it can pass what the live app reads", () => {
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
      // A wrong high-confidence hour in divers' own reports does count.
      expect(writeResults(parseCliArgs(["--store"]), { ...result, ok: false, failures: 1 })).toEqual([REPLAY_OUT_PATH]);
      written.length = 0;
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
        modelDirectionReports: totalReports,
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
