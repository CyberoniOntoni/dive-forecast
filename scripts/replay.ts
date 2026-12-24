import fs from "fs";
import path from "path";
import crypto from "crypto";
import { inwardBearingDeg } from "../lib/bearing";
import { sectionInput } from "../lib/forecast";
import { withHarmonicTide } from "../lib/harmonic-tide";
import { rimForAtoll } from "../lib/rim";
import { marineCacheDir, marineCacheName, marineFixtureName, parseMarineCache, seawardPoint } from "../lib/marine";
import { seawardKmFor } from "../lib/seaward-floor";
import { replayReports, type BenchmarkMetrics, type ReplayResult } from "../lib/replay";
import { flowSite } from "../lib/load-site";
import { siteRoute } from "../lib/site-type";
import { countedReports, listMergedSites, readCatalog, readStore } from "../lib/store";
import type { MarineHour, Report } from "../lib/types";

/** Committed fixture caches so CI can score benchmark reports without live Open-Meteo files. */
export const BENCHMARK_CACHE_DIR = path.join(process.cwd(), "data", "benchmark-marine-cache");
export const REPLAY_OUT_PATH = path.join(process.cwd(), "data", "replay.json");
export const BENCHMARK_OUT_PATH = path.join(process.cwd(), "data", "benchmark-results.json");
export const BENCHMARK_DATASET_PATH = path.join(process.cwd(), "data", "benchmark-reports.json");

/**
 * What the whole benchmark must score. The confidence check alone cannot fail while no benchmark report comes out at
 * high confidence, so a forecast that ran backwards would pass. The floor sits just under the lowest a model scored on
 * these 40 reports (82.5, model 39; data/benchmark-reports.json, modelNotes): the fixtures are scenarios, so an
 * ordinary model change may move a few of them. Slack counts as a right direction there, whichever side reports it.
 *
 * The reports before a dive pull its hour, so that figure hides a model that runs backwards at one site, or calls
 * everything slack. Two limits read the model alone instead: at each site it must run the reported way for at least
 * half the reports of moving water (at model 55 the lowest is 6 of 8, and turned round it is 2 of 9 at most), and it
 * may call only a few of them slack (1 of 35).
 *
 * Every report scored today must still be scored, so a site that loses its fixture or its route cannot take its misses
 * with it. Change any of these only on purpose, with the reason there.
 */
export const BENCHMARK_SCORED_REPORTS: Readonly<Record<string, number>> = {
  "rasdhoo-madivaru": 10,
  "miyaru-kandu": 9,
  "kandooma-thila": 10,
  "fotteyo-kandu": 9,
  "kuredu-express": 2,
};
export const BENCHMARK_MIN_SITE_MODEL_PCT = 50;
export const BENCHMARK_MIN_ACCURACY_PCT = 80;
export const BENCHMARK_MAX_MISSED_FLOW_PCT = 15;

export type SiteBenchmarkResult = {
  siteId: string;
  siteName: string;
  atollName: string;
  evaluatedReports: number;
  slackReports: number;
  slackDeviationSumMins: number;
  flowReports: number;
  modelDirectionReports: number;
  missedFlowReports: number;
  failures: number;
  strengthMismatches: number;
  directionalMatches: number;
  directionalAccuracyPct: number;
  slackTimingDeviationMins: number;
  falseHighConfidenceRatePct: number;
  ok: boolean;
};

export type BenchmarkRunResult = {
  ok: boolean;
  failures: number;
  strengthMismatches: number;
  metrics: BenchmarkMetrics;
  datasetName: string;
  evaluatedAt: string;
  siteResults: SiteBenchmarkResult[];
  /** Why the run fails, in words; empty when it passes. */
  problems: string[];
  siteNotFound?: boolean;
  error?: string;
};

export type ReplayCliOptions = {
  mode: "benchmark" | "store" | "custom";
  datasetPath?: string;
  outPath?: string;
  siteId?: string;
  quiet?: boolean;
  json?: boolean;
};

/** CLI entrypoint. `resultsPath`: where the full results go when no --out names a file. */
export async function main(args: string[] = process.argv.slice(2), resultsPath?: string): Promise<void> {
  const options = parseCliArgs(args);
  const result = runBenchmarkSuite(options);

  if (options.json) console.log(JSON.stringify(result, null, 2));
  if (result.siteNotFound) process.exit(1);
  if (!options.quiet && !options.json) printFormattedReport(result);

  for (const file of writeResults(options, result, resultsPath)) {
    if (!options.quiet && !options.json) console.log(`Written: ${path.relative(process.cwd(), file)}`);
  }
  process.exit(result.ok ? 0 : 1);
}

/**
 * Writes data/replay.json, which lib/load-site.ts reads, and the full results where asked; returns the files written.
 * Only the whole benchmark can pass the first: one site, divers' own reports or another dataset are not held to its
 * limits, so their pass must not overwrite its failure. Divers' own reports can fail it, by a wrong high-confidence hour.
 */
export function writeResults(options: ReplayCliOptions, result: BenchmarkRunResult, resultsPath?: string): string[] {
  const files: string[] = [];
  const write = (file: string, data: unknown) => {
    writeAtomicJson(file, data);
    files.push(file);
  };
  const wholeBenchmark = options.mode === "benchmark" && !options.siteId;
  if (wholeBenchmark || (options.mode === "store" && result.failures > 0)) {
    const { ok, failures, strengthMismatches, metrics, evaluatedAt } = result;
    write(REPLAY_OUT_PATH, { ok, failures, strengthMismatches, metrics, evaluatedAt });
  }
  const full = options.outPath ? path.resolve(options.outPath) : options.siteId ? undefined : resultsPath;
  if (full) write(full, result);
  return files;
}

/** The value after an option. Another option in its place means it was forgotten. */
function valueOf(option: string, value: string | undefined): string {
  if (value == null || value.startsWith("-")) throw new Error(`${option} needs a value.`);
  return value;
}

export function parseCliArgs(args: string[]): ReplayCliOptions {
  const options: ReplayCliOptions = { mode: "benchmark" };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--benchmark" || arg === "-b") {
      options.mode = "benchmark";
    } else if (arg === "--store" || arg === "-s") {
      options.mode = "store";
    } else if (arg === "--dataset") {
      options.mode = "custom";
      options.datasetPath = valueOf(arg, args[++i]);
    } else if (arg === "--out") {
      options.outPath = valueOf(arg, args[++i]);
    } else if (arg === "--site") {
      options.siteId = valueOf(arg, args[++i]);
    } else if (arg === "--quiet" || arg === "-q") {
      options.quiet = true;
    } else if (arg === "--json") {
      options.json = true;
    } else {
      throw new Error(`Unknown option ${arg}.`);
    }
  }
  return options;
}

/** Execute benchmark evaluation across sites */
export function runBenchmarkSuite(options: ReplayCliOptions): BenchmarkRunResult {
  const { reports, datasetName, benchmark } = loadReportsForMode(options);

  const catalog = readCatalog();
  const sites = listMergedSites();
  const siteById = new Map(sites.map((s) => [s.id, s]));
  const atollById = new Map(catalog.atolls.map((a) => [a.id, a]));

  const grouped = groupBySiteId(reports);

  if (options.siteId && (!siteById.has(options.siteId) || !grouped.has(options.siteId))) {
    const errorMsg = `Error: Site "${options.siteId}" was not found in catalog or dataset.`;
    console.error(errorMsg);
    return {
      ok: false,
      failures: 1,
      strengthMismatches: 0,
      metrics: {
        totalReports: 0,
        directionalAccuracyPct: 0,
        slackTimingDeviationMins: 0,
        slackReports: 0,
        falseHighConfidenceRatePct: 0,
        flowReports: 0,
        modelDirectionReports: 0,
        missedFlowReports: 0,
        confidenceBreakdown: {
          high: { count: 0, accuracyPct: 0 },
          medium: { count: 0, accuracyPct: 0 },
          low: { count: 0, accuracyPct: 0 },
        },
      },
      datasetName,
      evaluatedAt: new Date().toISOString(),
      siteResults: [],
      problems: [errorMsg],
      siteNotFound: true,
      error: errorMsg,
    };
  }

  const siteResults: SiteBenchmarkResult[] = [];
  const replays: ReplayResult[] = [];

  for (const [siteId, siteReports] of grouped.entries()) {
    if (options.siteId && siteId !== options.siteId) continue;

    const own = siteById.get(siteId);
    if (!own) continue;
    // A pin in a channel is replayed on that channel, as the live page shows it.
    const site = flowSite(own, catalog.sites);
    const atoll = atollById.get(site.atollId);
    if (!atoll) continue;

    const bearing = inwardBearingDeg(
      site,
      catalog.sites,
      { lat: atoll.oceanLat, lon: atoll.oceanLon },
      rimForAtoll(atoll),
    );
    // The route loadSite takes. A lagoon site is forecast from the flow through its atoll's rim and channels, which
    // replay has no data for, and its fixture reports were written as into or out of the atoll, not along its flow's
    // axis. A strait wall runs east or west through the strait, which the fixtures' in/out reports do not describe.
    const { route, axisDeg } = siteRoute(site, catalog.sites, bearing);
    if (route === "lagoon" || route === "strait") continue;
    const seaward = seawardPoint(site.lat, site.lon, bearing, seawardKmFor(site.id));
    const alongHeadingDeg = route === "along-reef" ? (axisDeg ?? undefined) : undefined;
    const feed =
      cachedHoursAt(seaward.lat, seaward.lon, benchmark) ??
      cachedHoursAt(atoll.oceanLat, atoll.oceanLon, benchmark);
    if (!feed) continue;
    // The harmonic tide at the site's own seaward point, whichever point's series was read, as siteMarineHours does.
    const hours = withHarmonicTide(seaward.lat, seaward.lon, feed);

    // Run replayReports for site with channel constriction support
    const res = replayReports({
      hours,
      inwardBearingDeg: bearing,
      reports: siteReports,
      ...sectionInput(site),
      alongHeadingDeg,
    });

    const m = res.metrics;
    replays.push(res);
    siteResults.push({
      siteId: own.id,
      siteName: own.name,
      atollName: atoll.name,
      evaluatedReports: m.totalReports,
      slackReports: m.slackReports,
      slackDeviationSumMins: m.slackTimingDeviationMins * m.slackReports,
      flowReports: m.flowReports,
      modelDirectionReports: m.modelDirectionReports,
      missedFlowReports: m.missedFlowReports,
      failures: res.failures,
      strengthMismatches: res.strengthMismatches,
      directionalMatches: matchesOf(m.directionalAccuracyPct, m.totalReports),
      directionalAccuracyPct: m.directionalAccuracyPct,
      slackTimingDeviationMins: m.slackTimingDeviationMins,
      falseHighConfidenceRatePct: m.falseHighConfidenceRatePct,
      ok: res.ok,
    });
  }

  const combined = combineReplayResults(replays);
  const problems = [
    ...(combined.metrics.totalReports === 0 ? ["no report could be scored"] : []),
    ...(combined.failures > 0 ? ["false-high-confidence failure detected"] : []),
    ...(benchmark && !options.siteId && combined.metrics.totalReports > 0 ? benchmarkProblems(combined.metrics, siteResults) : []),
  ];
  return {
    ok: problems.length === 0,
    failures: combined.failures,
    strengthMismatches: combined.strengthMismatches,
    metrics: combined.metrics,
    datasetName,
    evaluatedAt: new Date().toISOString(),
    siteResults,
    problems,
  };
}

/** What the whole benchmark falls short of. One site's few reports, or divers' own, are not held to these. */
function benchmarkProblems(metrics: BenchmarkMetrics, sites: readonly SiteBenchmarkResult[]): string[] {
  const problems: string[] = [];
  for (const [siteId, expected] of Object.entries(BENCHMARK_SCORED_REPORTS)) {
    const scored = sites.find((site) => site.siteId === siteId)?.evaluatedReports ?? 0;
    if (scored < expected) problems.push(`${siteId}: only ${scored} of ${expected} reports scored`);
  }
  for (const site of sites) {
    if (site.modelDirectionReports * 100 < site.flowReports * BENCHMARK_MIN_SITE_MODEL_PCT) {
      problems.push(`${site.siteId}: the model alone runs the reported way for ${site.modelDirectionReports} of ${site.flowReports} reports`);
    }
  }
  if (metrics.directionalAccuracyPct < BENCHMARK_MIN_ACCURACY_PCT) problems.push(`direction accuracy under ${BENCHMARK_MIN_ACCURACY_PCT}%`);
  if (metrics.missedFlowReports * 100 > metrics.flowReports * BENCHMARK_MAX_MISSED_FLOW_PCT) {
    problems.push(`over ${BENCHMARK_MAX_MISSED_FLOW_PCT}% of moving water called slack by the model alone`);
  }
  return problems;
}

/** Reports a percentage of a count stands for: the per-site results carry percentages, not tallies. */
function matchesOf(pct: number, count: number): number {
  return Math.round((pct / 100) * count);
}

/** Pools per-site replays by report: every rate is weighted by its site's report count, never a mean of site rates. */
export function combineReplayResults(
  replays: readonly ReplayResult[],
): { failures: number; strengthMismatches: number; metrics: BenchmarkMetrics } {
  let totalReports = 0;
  let totalDirectionalMatches = 0;
  let totalFailures = 0;
  let totalStrengthMismatches = 0;
  let totalSlackCount = 0;
  let flowReports = 0;
  let modelDirectionReports = 0;
  let missedFlowReports = 0;
  let totalSlackDeviationSumMins = 0;

  const tierCounts = { high: 0, medium: 0, low: 0 };
  const tierMatches = { high: 0, medium: 0, low: 0 };

  for (const res of replays) {
    const m = res.metrics;
    totalReports += m.totalReports;
    totalDirectionalMatches += matchesOf(m.directionalAccuracyPct, m.totalReports);
    totalFailures += res.failures;
    totalStrengthMismatches += res.strengthMismatches;
    totalSlackCount += m.slackReports;
    flowReports += m.flowReports;
    modelDirectionReports += m.modelDirectionReports;
    missedFlowReports += m.missedFlowReports;
    totalSlackDeviationSumMins += m.slackTimingDeviationMins * m.slackReports;

    for (const tier of ["high", "medium", "low"] as const) {
      const tc = m.confidenceBreakdown[tier].count;
      tierCounts[tier] += tc;
      tierMatches[tier] += matchesOf(m.confidenceBreakdown[tier].accuracyPct, tc);
    }
  }

  const overallAccuracy =
    totalReports > 0 ? round2((totalDirectionalMatches / totalReports) * 100) : 0;
  const overallFalseHigh =
    totalReports > 0 ? round2((totalFailures / totalReports) * 100) : 0;
  const overallSlackMae =
    totalSlackCount > 0 ? round2(totalSlackDeviationSumMins / totalSlackCount) : 0;

  const metrics: BenchmarkMetrics = {
    totalReports,
    directionalAccuracyPct: overallAccuracy,
    slackTimingDeviationMins: overallSlackMae,
    slackReports: totalSlackCount,
    falseHighConfidenceRatePct: overallFalseHigh,
    flowReports,
    modelDirectionReports,
    missedFlowReports,
    confidenceBreakdown: {
      high: {
        count: tierCounts.high,
        accuracyPct: tierCounts.high > 0 ? round2((tierMatches.high / tierCounts.high) * 100) : 0,
      },
      medium: {
        count: tierCounts.medium,
        accuracyPct: tierCounts.medium > 0 ? round2((tierMatches.medium / tierCounts.medium) * 100) : 0,
      },
      low: {
        count: tierCounts.low,
        accuracyPct: tierCounts.low > 0 ? round2((tierMatches.low / tierCounts.low) * 100) : 0,
      },
    },
  };

  return { failures: totalFailures, strengthMismatches: totalStrengthMismatches, metrics };
}

/** The reports to replay. `benchmark`: they are the curated fixtures. */
function loadReportsForMode(options: ReplayCliOptions): { reports: Report[]; datasetName: string; benchmark: boolean } {
  if (options.mode === "custom" && options.datasetPath) {
    return {
      reports: readReportsFromFile(options.datasetPath),
      datasetName: path.basename(options.datasetPath),
      benchmark: false,
    };
  }

  // A missing or unreadable file reads as no reports, which fails the run.
  if (options.mode === "benchmark") {
    return { reports: readReportsFromFile(BENCHMARK_DATASET_PATH), datasetName: "data/benchmark-reports.json", benchmark: true };
  }

  // The reports that teach the forecast: not the store-review account's, not those a moderator hid.
  const storeReports = countedReports(readStore());
  if (storeReports.length > 0) {
    return { reports: storeReports, datasetName: "data/store.json", benchmark: false };
  }

  // Fallback to benchmark reports if store is empty
  if (fs.existsSync(BENCHMARK_DATASET_PATH)) {
    return {
      reports: readReportsFromFile(BENCHMARK_DATASET_PATH),
      datasetName: "data/benchmark-reports.json (store empty fallback)",
      benchmark: true,
    };
  }

  return { reports: [], datasetName: "empty", benchmark: true };
}

function readReportsFromFile(filePath: string): Report[] {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed as Report[];
    if (parsed && typeof parsed === "object" && "reports" in parsed && Array.isArray((parsed as { reports: unknown }).reports)) {
      return (parsed as { reports: Report[] }).reports;
    }
  } catch (err) {
    console.error(`Failed to read reports from ${filePath}:`, err);
  }
  return [];
}

export function printFormattedReport(run: BenchmarkRunResult): void {
  const line = "=".repeat(80);
  const subline = "-".repeat(80);

  console.log(line);
  console.log("                    DIVE-CURRENT FORECAST BENCHMARK REPORT                      ");
  console.log(line);
  console.log(`Dataset: ${run.datasetName}`);
  console.log(`Evaluated: ${run.evaluatedAt}`);
  console.log("");
  console.log(
    "Site / Pass".padEnd(32) +
      "Reports".padStart(8) +
      "Accuracy".padStart(11) +
      "Model alone".padStart(13) +
      "Slack MAE".padStart(11) +
      "False-High".padStart(12),
  );
  console.log(subline);

  if (run.siteResults.length === 0) {
    console.log("  No site reports evaluated.".padEnd(80));
  } else {
    for (const s of run.siteResults) {
      const label = `${s.siteName} (${s.atollName})`.slice(0, 31);
      const acc = `${s.directionalAccuracyPct.toFixed(1)}%`;
      const slack = `${s.slackTimingDeviationMins.toFixed(1)}m`;
      const falseHigh = `${s.falseHighConfidenceRatePct.toFixed(1)}%`;
      const own = `${s.modelDirectionReports} of ${s.flowReports}`;
      if (s.evaluatedReports === 0) {
        console.log(label.padEnd(32) + "0".padStart(8) + "  not scored");
        continue;
      }

      console.log(
        label.padEnd(32) +
          String(s.evaluatedReports).padStart(8) +
          acc.padStart(11) +
          own.padStart(13) +
          slack.padStart(11) +
          falseHigh.padStart(12),
      );
    }
  }

  console.log(subline);
  console.log("OVERALL BENCHMARK SUMMARY");
  console.log(subline);
  console.log(`Total Evaluated Reports:        ${run.metrics.totalReports}`);
  console.log(`Directional Accuracy:           ${run.metrics.directionalAccuracyPct.toFixed(1)}%`);
  console.log(`Model Alone, Right Way:         ${run.metrics.modelDirectionReports} of ${run.metrics.flowReports} reports of moving water`);
  console.log(`Model Alone, Called Slack:      ${run.metrics.missedFlowReports} of ${run.metrics.flowReports}`);
  console.log(`Slack Timing Deviation (MAE):   ${run.metrics.slackTimingDeviationMins.toFixed(1)} mins`);
  console.log(`False-High-Confidence Rate:     ${run.metrics.falseHighConfidenceRatePct.toFixed(1)}%`);
  console.log(`Total Failures (High Conf):     ${run.failures}`);
  console.log(`Total Strength Mismatches:      ${run.strengthMismatches}`);
  console.log("");
  console.log("CONFIDENCE BREAKDOWN:");
  const h = run.metrics.confidenceBreakdown.high;
  const m = run.metrics.confidenceBreakdown.medium;
  const l = run.metrics.confidenceBreakdown.low;
  const tot = run.metrics.totalReports || 1;
  console.log(
    `  High Confidence:    ${String(h.count).padStart(3)} reports (${((h.count / tot) * 100).toFixed(1)}%) | Accuracy: ${h.accuracyPct.toFixed(1)}%`,
  );
  console.log(
    `  Medium Confidence:  ${String(m.count).padStart(3)} reports (${((m.count / tot) * 100).toFixed(1)}%) | Accuracy: ${m.accuracyPct.toFixed(1)}%`,
  );
  console.log(
    `  Low Confidence:     ${String(l.count).padStart(3)} reports (${((l.count / tot) * 100).toFixed(1)}%) | Accuracy: ${l.accuracyPct.toFixed(1)}%`,
  );
  console.log("");
  console.log(`RESULT: ${run.ok ? "PASS (ok: true)" : `FAIL (ok: false - ${run.problems.join("; ")})`}`);
  console.log(line);
}

function groupBySiteId(reports: readonly Report[]): Map<string, Report[]> {
  const grouped = new Map<string, Report[]>();
  for (const report of reports) {
    const list = grouped.get(report.siteId);
    if (list) list.push(report);
    else grouped.set(report.siteId, [report]);
  }
  return grouped;
}

/**
 * Benchmark mode reads only the pinned fixtures, so a live cache cannot change its numbers. The feed's hours as read:
 * the caller puts the harmonic tide on at the site's seaward point.
 */
function cachedHoursAt(lat: number, lon: number, benchmarkOnly = false): MarineHour[] | null {
  const names = [marineFixtureName(lat, lon), marineCacheName(lat, lon)];
  const dirs = benchmarkOnly ? [BENCHMARK_CACHE_DIR] : [marineCacheDir(), BENCHMARK_CACHE_DIR];

  for (const dir of dirs) {
    for (const candidate of names) {
      try {
        const parsed = parseMarineCache(fs.readFileSync(path.join(dir, candidate), "utf8"));
        if (parsed) return parsed.hours;
      } catch {
        // Continue to next candidate
      }
    }
  }
  return null;
}

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function writeAtomicJson(targetPath: string, data: unknown): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`);
    try {
      fs.renameSync(tmpPath, targetPath);
    } catch {
      fs.copyFileSync(tmpPath, targetPath);
      fs.rmSync(tmpPath, { force: true });
    }
  } catch (error) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup error
    }
    throw error;
  }
}


