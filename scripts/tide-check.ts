import { netFlowSeries, residualLevels, toMaldivesWall } from "../lib/forecast";
import { withHarmonicTide } from "../lib/harmonic-tide";
import type { MarineHour } from "../lib/types";
import { limited, longSeries } from "./long-series";
import { GAUGES, gaugeRecord, type Gauge } from "./tide-gauges";

/**
 * Checks the timing and size of the model's tide slope against the Maldives tide gauges (HYDRODYNAMICS_PLAN §4.13).
 *
 * For each UHSLC gauge it fetches the gauge's hourly levels (fast-delivery data, about one to two months behind) and
 * about 92 past days of Open-Meteo sea level at the gauge, and compares, over the hours both have:
 *
 * - the model's tide slope at each hour, exactly as the channel model computes it (netFlowSeries with no drift and no
 *   head, so only the tide part), against
 * - the gauge's real slope centred on the hour: half the change from the hour before to the hour after, of the
 *   gauge's residual (level less its 25 h mean, as the app does).
 *
 * It does this twice: with the harmonic tide from data/tide-constants.json, which the forecast uses since model 45,
 * and with the feed's own sea level, which it falls back to without the table. The feed's row shows whether the
 * ocean model's tide has moved; the harmonic row is the one in use. The harmonic constants were fitted to these same
 * gauges, so a fresh check of them is close to an in-sample one: it catches a broken clock or table, not a fit gone
 * stale (re-fit with npm run tide-fit when the gauges' constants are a few years old).
 *
 * At lags from −3 to +3 h it prints the correlation, how often the two agree on the sign while the gauge's water is
 * moving (|slope| ≥ 2 cm/h), and the model's size against the gauge's (least-squares ratio). The model is on time when
 * the best lag is 0; a lag of +1 means the model's slope at an hour matches the gauge an hour later (the model is
 * early), as v20 was. It exits 1 if any gauge's best lag with the harmonic tide is not 0 or its correlation there is
 * under 0.95, so it can run after a change to the slope, the feed or the constants.
 *
 * Usage: npm run tide-check. Needs marine-api.open-meteo.com and uhslc.soest.hawaii.edu.
 */

const LAGS = [-3, -2, -1, 0, 1, 2, 3];
/** Gauge slope the sign test counts: below this the water is close to turning. */
const MOVING_M_PER_H = 0.02;
const MIN_CORRELATION = 0.95;

/** Gauge levels by Maldives wall time (YYYY-MM-DDTHH:00), metres. */
async function gaugeLevels(gauge: Gauge): Promise<Map<string, number> | null> {
  const record = await gaugeRecord(gauge);
  if (!record) return null;
  const levels = new Map<string, number>();
  record.utcMs.forEach((ms, index) => {
    levels.set(toMaldivesWall(new Date(ms).toISOString().slice(0, 19) + "Z"), record.levelsM[index]);
  });
  return levels;
}

/** The model's tide slope at each hour: the channel model's net flow with no drift and no head across the atoll. */
function modelSlopes(hours: readonly MarineHour[]): (number | null)[] {
  const still = hours.map((hour) => ({ ...hour, currentVelocityMs: 0, currentDirectionDeg: 0 }));
  return netFlowSeries({ hours: still, inwardBearingDeg: 0 });
}

/** The gauge's slope centred on each hour of `times`, from its residual; null where an hour either side is missing. */
function gaugeSlopes(times: readonly string[], levels: Map<string, number>): (number | null)[] {
  const hours: MarineHour[] = times.map((time) => ({
    time,
    seaLevelM: levels.get(time) ?? null,
    currentVelocityMs: null,
    currentDirectionDeg: null,
  }));
  const residual = residualLevels(hours);
  return residual.map((_, index) => {
    const before = residual[index - 1];
    const after = residual[index + 1];
    return before == null || after == null ? null : (after - before) / 2;
  });
}

type LagRow = { lag: number; pairs: number; r: number; sign: number; ratio: number };

function compare(model: readonly (number | null)[], gauge: readonly (number | null)[], lag: number): LagRow {
  const xs: number[] = [];
  const ys: number[] = [];
  model.forEach((value, index) => {
    const truth = gauge[index + lag];
    if (value == null || truth == null) return;
    xs.push(value);
    ys.push(truth);
  });
  const n = xs.length;
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const mx = mean(xs);
  const my = mean(ys);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  let xy = 0;
  let yy = 0;
  let moving = 0;
  let agree = 0;
  for (let index = 0; index < n; index += 1) {
    sxy += (xs[index] - mx) * (ys[index] - my);
    sxx += (xs[index] - mx) ** 2;
    syy += (ys[index] - my) ** 2;
    xy += xs[index] * ys[index];
    yy += ys[index] ** 2;
    if (Math.abs(ys[index]) >= MOVING_M_PER_H) {
      moving += 1;
      if (Math.sign(xs[index]) === Math.sign(ys[index])) agree += 1;
    }
  }
  return {
    lag,
    pairs: n,
    r: sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : Number.NaN,
    sign: moving > 0 ? agree / moving : Number.NaN,
    // Model size against the gauge's: the least-squares factor taking the gauge slope to the model's.
    ratio: yy > 0 ? xy / yy : Number.NaN,
  };
}

type GaugeCheck = { gauge: Gauge; harmonic: LagRow[]; feed: LagRow[] };

async function checkGauge(gauge: Gauge): Promise<GaugeCheck | string> {
  const [levels, hours] = await Promise.all([gaugeLevels(gauge), longSeries(gauge.lat, gauge.lon)]);
  if (!levels || levels.size === 0) return `${gauge.name}: no gauge data from UHSLC`;
  if (!hours || hours.length === 0) return `${gauge.name}: no Open-Meteo sea level`;
  const feedHours: MarineHour[] = hours;
  const harmonicHours = withHarmonicTide(gauge.lat, gauge.lon, feedHours);
  if (!harmonicHours.every((hour) => hour.tideM != null)) return `${gauge.name}: no harmonic tide (data/tide-constants.json)`;
  const observed = gaugeSlopes(
    hours.map((hour) => hour.time),
    levels,
  );
  // Once each, not per lag: the slopes run quadratic passes over the 99 days.
  const harmonicSlopes = modelSlopes(harmonicHours);
  const feedSlopes = modelSlopes(feedHours);
  const harmonic = LAGS.map((lag) => compare(harmonicSlopes, observed, lag));
  const feed = LAGS.map((lag) => compare(feedSlopes, observed, lag));
  if (harmonic.every((row) => row.pairs < 48)) {
    const last = [...levels.keys()].sort().at(-1);
    return `${gauge.name}: under two days where the gauge (last hour ${last}) and the model overlap`;
  }
  return { gauge, harmonic, feed };
}

const pct = (value: number) => (Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : "  -  ");
const fixed = (value: number, digits = 3) => (Number.isFinite(value) ? value.toFixed(digits) : "  -  ");

/** Prints one tide's rows and its best lag; true when that lag is 0 with r at least MIN_CORRELATION. */
function report(label: string, rows: readonly LagRow[]): boolean {
  console.log(`  ${label}`);
  console.log("  lag h     r     sign   size");
  for (const row of rows) {
    console.log(`  ${String(row.lag).padStart(5)}  ${fixed(row.r)}  ${pct(row.sign).padStart(6)}  ${fixed(row.ratio, 2)}`);
  }
  // A lag with no pairs has r NaN; it never wins, and if every lag is NaN the check fails.
  const best = rows.reduce((top, row) => (Number.isFinite(row.r) && !(row.r <= top.r) ? row : top));
  const onTime = best.lag === 0 && Number.isFinite(best.r) && best.r >= MIN_CORRELATION;
  const timing = best.lag === 0 ? "on time" : best.lag > 0 ? `${best.lag} h early` : `${-best.lag} h late`;
  console.log(`  best lag ${best.lag} h (${timing}), r ${fixed(best.r)}: ${onTime ? "ok" : "CHECK"}`);
  return onTime;
}

async function main() {
  const results = await limited(GAUGES.map((gauge) => () => checkGauge(gauge)));
  let failed = false;
  for (const result of results) {
    if (typeof result === "string") {
      console.log(result);
      failed = true;
      continue;
    }
    const { gauge, harmonic, feed } = result;
    console.log(`\n${gauge.name} (UHSLC ${gauge.id}), ${harmonic.find((row) => row.lag === 0)?.pairs ?? 0} hours`);
    if (!report("harmonic tide (in use)", harmonic)) failed = true;
    // The feed is only the fallback: its timing is shown, not checked.
    report("feed's own sea level (fallback)", feed);
  }
  console.log(failed ? "\nRESULT: CHECK (see above)" : "\nRESULT: PASS: the model's tide slope is on time at every gauge");
  process.exitCode = failed ? 1 : 0;
}

void main();
