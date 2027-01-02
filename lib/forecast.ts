import {
  STRENGTHS,
  type DepthKind,
  type Direction,
  type ForecastInput,
  type HourForecast,
  type MarineHour,
  type Report,
  type RingLevel,
  type Site,
  type Strength,
} from "./types";

import { getMaldivesMonsoonDrift, type OceanDrift } from "./seasonal";

export type { ForecastInput, OceanDrift };
export { getMaldivesMonsoonDrift };

export const FORECAST_NOTICE =
  "The 8 km grid is weak in passes. Direction comes from the tide, the level difference across the atoll and the monsoon current through it, and from reports, not from the current at the dive pin.";

const HOUR_MS = 60 * 60 * 1000;
const SLACK_SLOPE_M = 0.02;
const FADE_HOURS = 6;
const MEAN_HALF_HOURS = 12;
const MIN_MEAN_SAMPLES = 18;
const WINDOW_HALF_HOURS = 6;
const WINDOW_HOURS = WINDOW_HALF_HOURS * 2 + 1;
const HOUR_MATCH_MS = 45 * 60 * 1000;
/** A report's own model hour is the one its minute falls in, rounded: at most half an hour away. */
const OWN_HOUR_MS = 30 * 60 * 1000;
const DRIFT_HALF_HOURS = 12;

/**
 * Identifies the forecast logic. Saved with every report's prediction so results can be grouped by model.
 * Change it whenever a change alters what the forecast says for the same inputs.
 */
export const FORECAST_MODEL_VERSION = "tide+throughflow+head+alongreef+lagoon+strait+basin/63";

/**
 * What feeds the through-flow. The API current is a total current (ocean model, Stokes drift, and FES2014 tide),
 * so its hourly value is mostly tide at strongly tidal cells. "drift" uses the 25-hour mean, which removes the tide.
 * "off" gives no through-flow: the tide alone decides.
 */
export const NUDGE_SOURCE: "drift" | "off" = "drift";

/**
 * Cross-section that counts as a typical pass: the median of the measured dive-site channels (about 32,000 m2).
 * It used to be Vaadhoo Kandu (5 km x 400 m), an inter-atoll channel, which made every real pass look narrow and
 * pinned each site with published dimensions at the maximum factor, so it was "too strong" nearly all the time.
 */
export const REF_CHANNEL_AREA_M2 = 31_500;

/**
 * Through-flow, in residual metres per hour for each m/s of ocean drift along the channel's inward axis.
 *
 * An atoll is not a bowl that fills and empties through every channel at once. The monsoon current pushes water
 * through it: channels facing the current run in, the far side runs out, and the tide makes that stronger or weaker
 * and can reverse it near the turns. The net flow at a channel is the tide's slope plus this constant times the
 * drift component along its inward axis (monsoonInwardFlux). The constant is calibrated to the owner's experience
 * (scripts/throughflow-calibrate.ts): a channel facing a typical monsoon drift runs in most of the day, slackening or
 * briefly reversing near high and low water, more at spring tides. There are no reports to fit it to yet.
 */
export const THROUGHFLOW_SLOPE_PER_MS = 0.7;
/** Principal lunar semidiurnal period, hours: a tide's steepest hourly slope is about π × range / this. */
const M2_PERIOD_HOURS = 12.42;
export const CONSTRICTION_EXPONENT = 0.35;
export const CONSTRICTION_MIN = 1.0;
/**
 * The most a narrow channel lifts its strength (2.5 until model 49; the owner's choice, 22 Dec 2026). No speed measured in
 * a narrow cut backs more, and at 2.5 the cuts traced then ran very strong most of the week.
 */
export const CONSTRICTION_MAX = 1.5;
/** Depth taken for a measured channel whose dive depth is unknown: as deep as a pass gets, so never more boost than its width shows. */
export const UNKNOWN_CHANNEL_DEPTH_M = 45;

export const REPORT_HALF_LIFE_DAYS = 90;
export const REPORT_HALF_LIFE_MS = REPORT_HALF_LIFE_DAYS * 24 * 60 * 60 * 1000;
export const LAG_PENALTY_LAMBDA = 0.05;
export const CONSENSUS_RATIO_THRESHOLD = 0.6;
export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
/** Inside this distance any opposite report blocks high, whatever its tide phase: it may be the same water on a skewed clock. */
export const CONTRADICTION_NEAR_MS = 3 * HOUR_MS;

/** Exponential temporal decay weight: 2^(-delta_days / 90) */
export function reportTemporalWeight(reportTime: string, referenceTimeMs: number): number {
  const reportMs = parseWall(reportTime);
  if (!Number.isFinite(reportMs)) return 0;
  if (!Number.isFinite(referenceTimeMs)) return 1.0;
  const deltaMs = Math.max(0, referenceTimeMs - reportMs);
  return Math.pow(2, -deltaMs / REPORT_HALF_LIFE_MS);
}

/** Who filed a report: the diver's account, or the report itself when it has none (older and fixture reports). */
export function diverKey(report: Report): string {
  return report.userId ? `user:${report.userId}` : `report:${report.id}`;
}

/** How many different divers filed these reports. */
export function diverCount(reports: readonly { report: Report }[]): number {
  return new Set(reports.map((item) => diverKey(item.report))).size;
}

/**
 * Each diver's reports at a site together weigh as much as that diver's heaviest one: one account filing many reports
 * is still one vote, so it cannot outvote other divers or train the fits alone. Returns the weights in input order;
 * a diver with one report keeps its weight.
 */
export function sharedByDiver(items: readonly { report: Report; weight: number }[]): number[] {
  const totals = new Map<string, { sum: number; max: number }>();
  // A diver's directionless reports (read square across the axis) share their own vote, so they do not thin out the
  // same diver's reports that say which way the water ran.
  const keyOf = (report: Report) => (report.directionless === true ? `across:${diverKey(report)}` : diverKey(report));
  for (const { report, weight } of items) {
    const key = keyOf(report);
    const entry = totals.get(key) ?? { sum: 0, max: 0 };
    entry.sum += weight;
    entry.max = Math.max(entry.max, weight);
    totals.set(key, entry);
  }
  return items.map(({ report, weight }) => {
    const { sum, max } = totals.get(keyOf(report))!;
    return sum > 0 ? (weight * max) / sum : weight;
  });
}

/** A mean or typical floor is the channel's hydraulic depth. A maximum, a least depth, a range or a sounding is not. */
export const HYDRAULIC_DEPTH_KINDS: readonly DepthKind[] = ["mean", "typical"];

/**
 * The section a site hands the constriction factor. A published section goes in only when its depth is hydraulic,
 * so a stated maximum channel depth never sizes a channel. Without one, an "ok" crossing of the Rasheed (2021) bathymetry
 * grid sizes it: its gap width and mean depth. A "low" crossing never does. Without either, a width measured on the Atlas
 * reef edges with the published dive depth sizes it (the owner's choice, 20 Dec 2026: the dive depth stands in for the
 * floor the grid cannot see), or a depth on the deep side where none is known. Without a width the factor is 1.
 */
export function sectionInput(
  site: Pick<
    Site,
    | "channelWidthM"
    | "channelDepthM"
    | "channelDepthKind"
    | "gridWidthM"
    | "gridDepthMeanM"
    | "gridDepthMaxM"
    | "gridDepthConfidence"
    | "atlasWidthM"
    | "atlasWidthConfidence"
    | "gapWidthM"
    | "diveMaxM"
  >,
): { channelWidthM?: number; channelDepthM?: number } {
  if (site.channelDepthKind != null && HYDRAULIC_DEPTH_KINDS.includes(site.channelDepthKind)) {
    return { channelWidthM: site.channelWidthM, channelDepthM: site.channelDepthM };
  }
  if (site.gridDepthConfidence === "ok") return { channelWidthM: site.gridWidthM, channelDepthM: site.gridDepthMeanM };
  // A width measured reef edge to reef edge on the Atlas (a checked channel width, else the reef gap the site sits in)
  // with the published dive depth (since model 46). The grid's own width is left out: its crossings are the doubtful ones.
  // A thila is dived shallower than the channel it stands in, so where the grid's mean floor reads deeper it is taken
  // instead (owner, 20 Dec 2026), but only from a crossing of this channel: one that stays off the ocean slope and
  // matches the measured width (`gridFloorFits`); the grid's deepest point never.
  const width = site.atlasWidthConfidence === "checked" ? site.atlasWidthM : site.gapWidthM;
  if (width != null) {
    if (site.diveMaxM == null) return { channelWidthM: width, channelDepthM: UNKNOWN_CHANNEL_DEPTH_M };
    const floor = gridFloorFits(site, width) ? (site.gridDepthMeanM ?? 0) : 0;
    return { channelWidthM: width, channelDepthM: Math.max(site.diveMaxM, floor) };
  }
  return {};
}

/** Deepest point of a crossing past which it has run onto the ocean slope (as `npm run channel-depths` tags it). */
const GRID_OCEAN_SLOPE_M = 50;
/** Largest share a crossing's width may be off the measured width and still be the same gap. */
const GRID_WIDTH_MISMATCH = 0.35;

/** Whether a site's grid crossing is of its own channel: off the ocean slope and within 35% of the measured width. */
function gridFloorFits(site: Pick<Site, "gridWidthM" | "gridDepthMaxM">, widthM: number): boolean {
  const { gridWidthM, gridDepthMaxM } = site;
  if (gridWidthM == null || gridDepthMaxM == null || !(widthM > 0)) return false;
  return gridDepthMaxM <= GRID_OCEAN_SLOPE_M && Math.abs(gridWidthM - widthM) / widthM <= GRID_WIDTH_MISMATCH;
}

export function constrictionFactor(channelWidthM?: number, channelDepthM?: number): number {
  if (
    channelWidthM == null ||
    channelDepthM == null ||
    !Number.isFinite(channelWidthM) ||
    !Number.isFinite(channelDepthM) ||
    channelWidthM <= 0 ||
    channelDepthM <= 0
  ) {
    return 1.0;
  }
  const area = channelWidthM * channelDepthM;
  if (area <= 0) return 1.0;
  const raw = Math.pow(REF_CHANNEL_AREA_M2 / area, CONSTRICTION_EXPONENT);
  return Math.min(CONSTRICTION_MAX, Math.max(CONSTRICTION_MIN, raw));
}

/** The tide's range, and the steepest net flow (tide and head, combined with through-flow) and steepest tide alone, over 25 hours. */
type TideStats = { range: number | null; maxAbs: number | null; maxAbsTide?: number | null };

type ClassifiedBase = {
  report: Report;
  seriesIndex: number;
  storedHourSlope: number | null;
  pullSlope: number | null;
  failed: boolean;
  /** Age weight, shared among the diver's reports at the site (sharedByDiver): what the fits and confidence read. */
  temporalWeight: number;
  /** Age weight of this report alone: the 6-hour pull shares it only among the diver's reports in that window. */
  ownWeight: number;
  /** Through-flow at the report's hour, in slope units; combined with its stored tide slopes by combineDrives. */
  through: number;
  /** Head drive from six hours before the report through six after, slope units; added to the stored tide slopes (it is part of the tide's drive). */
  head: readonly number[];
};

/** A report's tide slope `lag` hours from its hour with its head drive and through-flow on, combined as combineDrives does. */
function netAt(item: ClassifiedBase, tideSlope: number, lag: number): number {
  return combineDrives(tideSlope + (item.head[WINDOW_HALF_HOURS + lag] ?? 0), item.through);
}

/**
 * The tide's drive (its slope, with the head across the atoll) and the monsoon push (through-flow) as one net flow,
 * slope units. Each drives the channel with a difference in water level, and the water through a channel runs at
 * the square root of the level difference across it (Bernoulli, and quadratic bed friction alike), so the two add as
 * heads (speed × |speed|), not as speeds. The sign is the same as adding them, so every turn stays where it was;
 * where both run one way the sum is smaller, and where they oppose it is larger. Up to model 38 they were added as
 * speeds, which overstated the peaks by a fifth or so when a monsoon push ran with the tide.
 *
 * The head across the atoll (H/τ) stays added to the tide slope, not combined here: it is the lagoon's lag behind
 * the ocean tide, written as the flux that closes that lag, so it is the same tidal level difference the slope
 * stands for, not a second drive. Only the monsoon push is an independent head.
 */
export function combineDrives(tide: number, push: number): number {
  const head = tide * Math.abs(tide) + push * Math.abs(push);
  return Math.sign(head) * Math.sqrt(Math.abs(head));
}

/**
 * The extra slope to add at each hour (flowSeries) so the net flow's slope there is combineDrives of the tide's
 * own slope plus the head drive, and the through-flow. Where the hour has no level before it the two are added as
 * speeds, but no slope reads that extra: the series' first hour has no slope at all (slopeFromResidual, since model
 * 45, also on the feed's tide of a short series), and an hour after a gap takes the forward difference, the next
 * hour's change, so it carries the next hour's combineDrives value and shows the next hour's net flow, as before
 * model 39.
 */
function netExtras(residual: readonly (number | null)[], through: readonly number[], head: readonly number[]): number[] {
  return residual.map((level, index) => {
    const before = index > 0 ? residual[index - 1] : null;
    const push = through[index] ?? 0;
    const drive = head[index] ?? 0;
    if (level == null || before == null) return push + drive;
    const tide = level - before;
    return combineDrives(tide + drive, push) - tide;
  });
}

type ClassifiedReport =
  | (ClassifiedBase & { kind: "in-series"; index: number })
  | (ClassifiedBase & { kind: "single-slope"; slope: number })
  | (ClassifiedBase & { kind: "slope-window"; slopes: readonly (number | null)[] })
  | (ClassifiedBase & { kind: "unusable" });

function opposite(direction: Direction): Direction {
  return direction === "incoming" ? "outgoing" : "incoming";
}

export function forecastHours(input: ForecastInput): HourForecast[] {
  const hours = currentForNudge(input.hours);
  const speeds = input.speedsMs;
  const grading: Grading = { speed: speeds != null, constriction: constrictionFactor(input.channelWidthM, input.channelDepthM) };
  // The tide alone: the level shown under the slider and the day's range.
  const residual = tideSeries(hours);
  // Tide with the head, combined with the through-flow (combineDrives): everything that decides direction and strength reads its slope.
  // A channel of a solved lagoon (lib/basin.ts) has its speed: that is the net flow, with the push and head already in it.
  const throughOnly = speeds ? hours.map(() => 0) : throughflowSeries(hours, input.inwardBearingDeg);
  const feedTide = residualSeries(hours);
  const head = speeds ? speedHeads(hours, residual, speeds) : headSeries(hours, feedTide, input.ringLevel, input.headTauHours ?? ATOLL_HEAD_TAU_HOURS);
  const flow = speeds ? speedSeries(hours, residual, speeds) : flowSeries(residual, netExtras(residual, throughOnly, head));
  const tau = input.headTauHours ?? ATOLL_HEAD_TAU_HOURS;
  // With the head switched off (an infinite or no tau, as headSeries takes it) nothing is missing.
  const unknownHead = speeds
    ? new Set(hours.filter(({ time }) => !speeds.has(time)).map(({ time }) => time))
    : !(tau > 0) || !Number.isFinite(tau)
      ? new Set<string>()
      : input.headMissing
        ? new Set(hours.map((hour) => hour.time))
        : headUnknownTimes(hours, feedTide, input.ringLevel);
  // What the model said of a channel by itself is no measure of its solved speed's clock or size: once such a report has
  // left the series, where it is read against the speeds, it has nothing more to teach.
  // It still keeps an hour it contradicts from high confidence.
  const all = (input.reports ?? []).map((report) => classifyReport(report, hours));
  // Nor does one in the series with hours round it that have no speed: only what it saved could stand in for them.
  const besideUnknown = ({ seriesIndex }: ClassifiedReport) =>
    Array.from({ length: WINDOW_HOURS }, (_, slot) => shiftIndex(hours, seriesIndex, slot - WINDOW_HALF_HOURS)).some((index) => index >= 0 && unknownHead.has(hours[index].time));
  const teaches = (item: ClassifiedReport) => !speeds || item.report.solvedFlow === true || (item.seriesIndex >= 0 && !besideUnknown(item));
  const classified = all.filter(teaches);
  const untaught = all.filter((item) => !teaches(item));
  const shared = sharedByDiver(classified.map((item) => ({ report: item.report, weight: item.temporalWeight })));
  classified.forEach((item, index) => (item.temporalWeight = shared[index]));
  for (const item of all) {
    item.through = reportThroughflow(item, throughOnly);
    item.head = reportHead(item, hours, head, unknownHead, tau);
  }
  const offset = fitPhaseOffset(classified, hours, flow);
  applyPullSlopes(classified, hours, flow, offset);
  const tides = centeredTides(hours, residual, flow);
  const speedFactor = fitSpeedFactor(classified, hours, flow, tides, offset, grading);
  const allowHighConfidence = input.allowHighConfidence ?? true;
  const reportBands = ownHourBands(classified, hours, flow, tides, offset, speedFactor, grading);
  const forecast = finishRuns(
    hours,
    residual,
    flow,
    offset,
    speedFactor,
    tides,
    classified,
    untaught,
    reportBands,
    allowHighConfidence,
    grading,
  );
  if (unknownHead.size === 0) return forecast;
  // An hour's call is read from the flow `offset` hours away when reports shift the clock (settledHours), so it is
  // headless when either hour is.
  const indexByTime = new Map(hours.map((hour, index) => [hour.time, index]));
  const headless = (time: string) => {
    if (unknownHead.has(time)) return true;
    const index = indexByTime.get(time);
    if (index == null || offset === 0) return false;
    const shifted = shiftIndex(hours, index, offset);
    return shifted >= 0 && unknownHead.has(hours[shifted].time);
  };
  // An hour with no speed has no forecast here (loadSite runs the channel by itself there).
  if (speeds) return forecast.filter(({ time }) => !headless(time));
  return forecast.map((hour) => (headless(hour.time) ? { ...hour, confidence: "low" } : hour));
}

/**
 * Hours where a site with a ring level has no head across the atoll: the feed's tide, which the head reads, has no
 * 25-hour mean in a series' first and last 12 hours (the harmonic tide does). The head is taken as 0 there, so the
 * call rests on the tide and the push alone and is never above low confidence.
 */
function headUnknownTimes(
  hours: readonly MarineHour[],
  feedTide: readonly (number | null)[],
  ring: readonly { time: string; levelM: number }[] | undefined,
): Set<string> {
  if (!ring || ring.length === 0) return new Set();
  const byTime = new Map(ring.map((item) => [item.time, item.levelM]));
  const known = (index: number) => {
    const lagoon = byTime.get(hours[index].time);
    return feedTide[index] != null && lagoon != null && Number.isFinite(lagoon);
  };
  return new Set(hours.filter((_, index) => !known(index)).map((hour) => hour.time));
}

/**
 * How quickly the lagoon follows the ocean, hours. A channel runs from the higher water to the lower: the ocean just
 * outside it against the lagoon behind it, which sits near the mean of the ocean all round the atoll (the ring level).
 * That head over this time, in residual metres per hour, adds to the tide's slope, and the sum is combined with the
 * through-flow (combineDrives). First set at 0.25 h against the owner's description (scripts/atoll-head-calibrate.ts,
 * HYDRODYNAMICS_PLAN §4.8); 1 h since model 42: the ocean model's level difference across an atoll is mostly its own
 * (an ~7 km tide grid in the narrow channels between atolls put Ari's east side 6 cm below its west for hours, with a
 * one-hour lag no deep-water tide can have over 30 km), and Malé's and Gan's gauges show no lagoon lag, so at 0.25 h
 * it outweighed the tide and the monsoon push (5 to 23 % of channel hours turned by it; 2 to 8 % at 1 h).
 */
export const ATOLL_HEAD_TAU_HOURS = 1;

/**
 * The head drive for each hour, in slope units: (the hour's residual less the ring level at that hour) / tau.
 * Zero where either is missing, with no ring level, or with an infinite tau.
 */
function headSeries(
  hours: readonly MarineHour[],
  residual: readonly (number | null)[],
  ring: readonly { time: string; levelM: number }[] | undefined,
  tauHours: number,
): number[] {
  if (!ring || ring.length === 0 || !(tauHours > 0) || !Number.isFinite(tauHours)) return hours.map(() => 0);
  const byTime = new Map(ring.map((item) => [item.time, item.levelM]));
  // Site and ring levels both run half an hour ahead of the real tide; their difference is moved onto real time.
  const difference = hours.map((hour, index) => {
    const level = residual[index];
    const lagoon = byTime.get(hour.time);
    if (level == null || lagoon == null || !Number.isFinite(lagoon)) return null;
    return level - lagoon;
  });
  return onRealTime(difference).map((value) => (value == null ? 0 : value / tauHours));
}

/**
 * The tidal part of the along-reef current is scaled by this; the drift is added unscaled. The 8 km grid smooths the
 * tidal stream along the walls, so taken as is the drift outweighs it at about half the outer walls, and they would
 * run one way all day. ×3 lets most walls turn with the tide while a strong monsoon still holds some one way.
 * Set with the owner from the along-reef calibration (HYDRODYNAMICS_PLAN §4.6); no observations back it yet.
 */
export const ALONG_REEF_TIDE_GAIN = 3;

/**
 * The gain makes up for a grid that smooths the tide away, so it should not lift a cell that already carries a strong
 * tidal stream. The one sea cell in the gap between South Malé and Vaavu, off Kudarah, runs up to 1.3 m/s on its own
 * (a tidal spread, standard deviation, of 0.59 m/s against a median 0.07 for the walls); ×3 gave it 3–4 m/s and very
 * strong half the week. So a wall's gain is cut until its gained tidal spread is at most this, which is what the
 * strongest other walls reach at ×3 (South Ari's, Maamunagau, about 0.25 m/s before the gain). Never below 1.
 */
export const ALONG_REEF_TIDE_SPREAD_MS = 0.75;

/**
 * The gain for a series' tidal part: ALONG_REEF_TIDE_GAIN, cut so the gained tidal spread (the standard deviation of
 * the tidal part over the series) stays within ALONG_REEF_TIDE_SPREAD_MS, and never below 1.
 */
export function alongTideGain(tides: readonly number[]): number {
  if (tides.length === 0) return ALONG_REEF_TIDE_GAIN;
  const mean = tides.reduce((sum, tide) => sum + tide, 0) / tides.length;
  const spread = Math.sqrt(tides.reduce((sum, tide) => sum + (tide - mean) ** 2, 0) / tides.length);
  if (!(spread > 0)) return ALONG_REEF_TIDE_GAIN;
  return Math.max(1, Math.min(ALONG_REEF_TIDE_GAIN, ALONG_REEF_TIDE_SPREAD_MS / spread));
}

/**
 * Along-reef index, m/s after the gain: slack below `slack`, then mild, strong, and very strong from `strong` up.
 * Mutable only so scripts/strength-calibrate.ts can sweep it.
 */
export const ALONG_REEF_BANDS_MS = { slack: 0.15, mild: 0.5, strong: 1.3 };

export type AlongReefInput = {
  hours: MarineHour[];
  /** Compass heading along the reef that counts as "incoming": the inward bearing turned 90° clockwise. */
  alongHeadingDeg: number;
};

/**
 * Outer walls with land or unbroken reef behind them: the water runs along the reef, not into the atoll.
 * The hourly current projected on the reef line, with its tidal part (the hour less the 25-hour drift) scaled by
 * ALONG_REEF_TIDE_GAIN (less where the cell's own tidal stream is already strong, alongTideGain). "incoming" means toward alongHeadingDeg, "outgoing" the opposite way along the reef.
 * Before reports: lib/axis-reports.ts pulls it and sets its confidence (never high) in lib/load-site.ts.
 */
export function alongReefHours(input: AlongReefInput): HourForecast[] {
  const hours = input.hours;
  const drift = currentForNudge(hours);
  const residual = tideSeries(hours);
  const forecast: HourForecast[] = [];
  const parts = hours.map((hour, index) => {
    const total = alongComponent(hour, input.alongHeadingDeg);
    const mean = alongComponent(drift[index], input.alongHeadingDeg);
    return Number.isFinite(total) && Number.isFinite(mean) ? { tide: total - mean, mean } : null;
  });
  const gain = alongTideGain(parts.flatMap((part) => (part ? [part.tide] : [])));
  hours.forEach((hour, index) => {
    const level = residual[index];
    const part = parts[index];
    if (level == null || !part) return;
    const along = gain * part.tide + part.mean;
    forecast.push({
      time: hour.time,
      direction: along >= 0 ? "incoming" : "outgoing",
      strength: alongReefStrength(Math.abs(along)),
      confidence: "low",
      levelM: level,
    });
  });
  return forecast;
}

/**
 * Walls of an ocean strait between atolls (Vaadhoo Kandu). The owner's account (HYDRODYNAMICS_PLAN §4.11): the
 * monsoon sets the main direction (west in the NE monsoon, east in the SW), the semi-diurnal tide crosses the
 * archipelago eastward so the rising tide pushes east and the falling tide pulls west, and the strait funnels both
 * like a venturi. So the flow through the strait, in m/s toward the east:
 *
 *     v = STRAIT_TIDE_GAIN · tide slope (m/h)  +  STRAIT_DRIFT_GAIN · 25-hour drift along the strait (m/s)
 *
 * A spring flood with the SW drift rips east; on the ebb the east-running drift slackens or briefly turns west.
 * Gains from scripts/strait-calibrate.ts against the owner's speeds (99 days, SW monsoon): east 93 % of hours, west
 * on 23 % of mid-ebb hours, neap-day peak 0.76 m/s, spring-day peak 1.19 m/s, very strong on 16 % of days.
 */
export const STRAIT_TIDE_GAIN = 2.5;
export const STRAIT_DRIFT_GAIN = 3.5;

/**
 * Strait flow bands, m/s, from the owner's dive speeds: mild days run 0.4–0.8 m/s (0.8–1.5 kn), spring tides with
 * the monsoon 1.0–1.8 m/s, very strong from about 2.5 kn. Mutable only so scripts/strait-calibrate.ts can sweep it.
 */
export const STRAIT_BANDS_MS = { slack: 0.2, mild: 0.6, strong: 1.3 };

export type StraitInput = {
  hours: MarineHour[];
  /** The strait's axis at the wall, pointing east (straitHeading). "incoming" means running that way. */
  axisDeg: number;
};

/**
 * The flow through a strait at one of its walls, m/s toward axisDeg (eastward), hour by hour, with the tide slope
 * and residual level of each hour. Gains default to the shipped constants; the calibration sweeps them.
 */
export function straitFlow(
  input: StraitInput,
  gains: { tide: number; drift: number } = { tide: STRAIT_TIDE_GAIN, drift: STRAIT_DRIFT_GAIN },
): { time: string; speedMs: number; slope: number; levelM: number }[] {
  const hours = input.hours;
  const drift = currentForNudge(hours);
  const residual = tideSeries(hours);
  // The tide pushes east: its share along the axis.
  const eastShare = Math.cos(((input.axisDeg - 90) * Math.PI) / 180);
  const flow: { time: string; speedMs: number; slope: number; levelM: number }[] = [];
  hours.forEach((hour, index) => {
    const level = residual[index];
    if (level == null) return;
    const slope = slopeFromResidual(residual, index);
    const driftAlong = alongComponent(drift[index], input.axisDeg);
    if (slope == null || !Number.isFinite(driftAlong)) return;
    flow.push({ time: hour.time, speedMs: gains.tide * slope * eastShare + gains.drift * driftAlong, slope, levelM: level });
  });
  return flow;
}

/** Hour by hour flow through a strait at one of its walls; "incoming" runs toward axisDeg (eastward). Low before reports (lib/axis-reports.ts). */
export function straitHours(input: StraitInput): HourForecast[] {
  return straitFlow(input).map((hour) => ({
    time: hour.time,
    direction: hour.speedMs >= 0 ? "incoming" : "outgoing",
    strength: straitStrength(Math.abs(hour.speedMs)),
    confidence: "low",
    levelM: hour.levelM,
  }));
}

export function straitStrength(speed: number): Strength {
  if (speed < STRAIT_BANDS_MS.slack) return "slack";
  if (speed < STRAIT_BANDS_MS.mild) return "mild";
  if (speed < STRAIT_BANDS_MS.strong) return "strong";
  return "too_strong";
}

/** The first model version that read wall reports along the reef. Before it, "incoming" meant into the atoll. */
const FIRST_ALONG_REEF_VERSION = 8;
/**
 * From this model on (3 Nov 2026) a wall report saves the heading it meant (Report.alongHeadingDeg). A later report
 * with none was filed on another route, into or out of the atoll (a site since retyped as a wall), so its bearing says
 * nothing along the reef.
 */
const FIRST_SAVED_HEADING_VERSION = 21;

/** A report read along today's axis: its direction there, or `directionless` when it can say only how strong. */
export type AxisReading = { direction: Direction; directionless: boolean };

/**
 * A wall report's reading against today's reef heading, or null when it cannot be read along the reef.
 * The heading saved with the report decides; failing that, the bearing in its saved prediction, if that prediction
 * came from a model that already read walls along the reef but did not yet save the heading. A report from before
 * that, or one from a later model with no heading saved (filed while the site was a channel), meant into or out of
 * the atoll and has no along-reef reading. A saved heading more than 90° from today's flips the direction. One within
 * less than AXIS_SQUARE_BAND_DEG from square across it is `directionless`: it says nothing about which way the water runs along
 * today's axis, but the diver still saw how strong it was, so it pulls strength and casts no direction vote, as a
 * slack report does.
 */
export function alongReportReading(
  report: Report,
  alongHeadingDeg: number,
  kind: "wall" | "strait" | "lagoon" = "wall",
): AxisReading | null {
  let saved: number | null = typeof report.alongHeadingDeg === "number" ? report.alongHeadingDeg : null;
  // A lagoon site's axis comes from its flow and a strait's from the strait, not the bearing, so only a saved
  // heading can read their reports.
  const fromBearing = kind === "wall";
  if (
    saved == null &&
    fromBearing &&
    report.predicted &&
    modelVersionNumber(report.predicted.modelVersion) >= FIRST_ALONG_REEF_VERSION &&
    modelVersionNumber(report.predicted.modelVersion) < FIRST_SAVED_HEADING_VERSION
  ) {
    saved = (((report.predicted.bearingDeg + 90) % 360) + 360) % 360;
  }
  if (saved == null || !Number.isFinite(saved)) return null;
  const apart = Math.abs(((saved - alongHeadingDeg + 540) % 360) - 180);
  // Square across today's axis: a wall report (heading = bearing + 90°) read against a channel's inward bearing sits
  // exactly 90° off, where up to model 40 a degree either way flipped it.
  if (Math.abs(apart - 90) < AXIS_SQUARE_BAND_DEG) return { direction: report.direction, directionless: true };
  return { direction: apart > 90 ? opposite(report.direction) : report.direction, directionless: false };
}

/**
 * Degrees either side of square across today's axis inside which (strictly) a saved heading gives no direction
 * (alongReportReading): there cos(apart) is under 0.5, too little of the report along today's axis to say which way.
 */
export const AXIS_SQUARE_BAND_DEG = 30;

/**
 * Reports for the channel model. One filed on an axis (a wall, the strait or the lagoon, before the site fell back to
 * the channel model or was retyped as a channel) says "incoming" toward its saved heading, not along the inward
 * bearing, so it is read against the bearing like a wall report against a changed heading; one square across the
 * bearing (AXIS_SQUARE_BAND_DEG) keeps only its strength (Report.directionless). A report with no saved heading was
 * filed on the channel model. Shared by loadSite and the replay, so the replay reads reports as the site page does.
 */
export function axisReportsOnBearing(reports: readonly Report[], inwardBearingDeg: number): Report[] {
  return reports.map((report) => {
    const reading = alongReportReading(report, inwardBearingDeg, "lagoon");
    if (!reading) return report;
    return reading.directionless ? { ...report, directionless: true } : { ...report, direction: reading.direction };
  });
}

function modelVersionNumber(version: string): number {
  const match = /\/(\d+)$/.exec(version);
  return match ? Number(match[1]) : 0;
}

export function alongReefStrength(speed: number): Strength {
  if (speed < ALONG_REEF_BANDS_MS.slack) return "slack";
  if (speed < ALONG_REEF_BANDS_MS.mild) return "mild";
  if (speed < ALONG_REEF_BANDS_MS.strong) return "strong";
  return "too_strong";
}

/** The hour's current along a compass heading, m/s, or NaN when it has none. */
function alongComponent(hour: MarineHour, headingDeg: number): number {
  const radians = (headingDeg * Math.PI) / 180;
  return currentComponent(hour, Math.sin) * Math.sin(radians) + currentComponent(hour, Math.cos) * Math.cos(radians);
}

/**
 * The model's net flow at each hour, in residual metres per hour, before reports: the tide's slope with the head
 * across the atoll, combined with the through-flow (combineDrives). Positive runs in along the inward bearing. Null where the hour has no tide level.
 * The lagoon model takes it as the exchange at each opening in the rim.
 */
export function netFlowSeries(input: ForecastInput): (number | null)[] {
  const hours = currentForNudge(input.hours);
  const residual = tideSeries(hours);
  const through = throughflowSeries(hours, input.inwardBearingDeg);
  const head = headSeries(hours, residualSeries(hours), input.ringLevel, input.headTauHours ?? ATOLL_HEAD_TAU_HOURS);
  const flow = flowSeries(residual, netExtras(residual, through, head));
  return flow.map((level, index) => (level == null ? null : slopeFromResidual(flow, index)));
}

/** One pass: in-series, one stored slope, a real slope window, or unusable. */
export function classifyReport(report: Report, hours: readonly MarineHour[]): ClassifiedReport {
  const slopes = storedWindow(report);
  const finite = slopes
    ? slopes.filter((slope): slope is number => typeof slope === "number" && Number.isFinite(slope))
    : [];
  const seriesIndex = nearestIndex(hours, parseWall(report.time));
  const storedHourSlope = hourSlope(slopes, report);
  // In-series pull is filled after the offset fit. Stored slope is only outside this series.
  const pullSlope = seriesIndex < 0 ? storedHourSlope : null;
  const failed = report.slopeM === null && finite.length === 0;
  const referenceTimeMs = hours.length > 0 ? parseWall(hours[0].time) : Number.NaN;
  const temporalWeight = reportTemporalWeight(report.time, referenceTimeMs);
  const base = {
    report,
    seriesIndex,
    storedHourSlope,
    pullSlope,
    failed,
    temporalWeight,
    ownWeight: temporalWeight,
    through: 0,
    head: NO_HEAD,
  };
  if (slopes && finite.length > 1) return { ...base, kind: "slope-window", slopes };
  const centerSlope = slopes ? slopes[WINDOW_HALF_HOURS] : null;
  if (typeof centerSlope === "number" && Number.isFinite(centerSlope)) {
    return { ...base, kind: "single-slope", slope: centerSlope };
  }
  // A failed fetch stores no window and a null slope. Inside this series its hour is still known, so it pulls the
  // shown hours and gates confidence like any report; it is marked failed and never trains the phase or speed fit.
  if (seriesIndex >= 0) {
    return { ...base, failed: base.failed || report.slopeM === null, kind: "in-series", index: seriesIndex };
  }
  if (report.slopeM === null) return { ...base, kind: "unusable" };
  if (typeof report.slopeM === "number" && Number.isFinite(report.slopeM)) {
    return { ...base, kind: "single-slope", slope: report.slopeM };
  }
  return { ...base, kind: "unusable" };
}

function hourSlope(slopes: readonly (number | null)[] | null, report: Report): number | null {
  if (slopes && typeof slopes[WINDOW_HALF_HOURS] === "number") return slopes[WINDOW_HALF_HOURS];
  return typeof report.slopeM === "number" && Number.isFinite(report.slopeM) ? report.slopeM : null;
}

/** Lagged net slope at an in-series report. Outside reports keep their stored tide slope with head and through-flow (netAt). */
function applyPullSlopes(
  classified: readonly ClassifiedReport[],
  hours: readonly MarineHour[],
  flow: readonly (number | null)[],
  offset: number,
): void {
  for (const item of classified) {
    if (item.seriesIndex < 0) {
      item.pullSlope = item.storedHourSlope == null ? null : netAt(item, item.storedHourSlope, 0);
      continue;
    }
    const shifted = shiftIndex(hours, item.seriesIndex, offset);
    item.pullSlope = shifted < 0 ? null : slopeFromResidual(flow, shifted);
  }
}

/** The tide's range, the steepest net flow and the steepest tide over the 25 hours centered on each hour. */
function centeredTides(
  hours: readonly MarineHour[],
  residual: readonly (number | null)[],
  flow: readonly (number | null)[],
): TideStats[] {
  // Every hour looks at the whole series, so its times and slopes are worked out once: read again for each hour they
  // were half the work of a map or flow build.
  const times = wallTimes(hours);
  const bounds = seriesBounds(times);
  const tideSlopes = slopesOf(residual);
  const flowSlopes = slopesOf(flow);
  return hours.map((_, index) => {
    const tide = windowStats(times, residual, tideSlopes, index, bounds);
    return { range: tide.range, maxAbs: windowStats(times, flow, flowSlopes, index, bounds).maxAbs, maxAbsTide: tide.maxAbs };
  });
}

const wallTimes = (hours: readonly MarineHour[]): number[] => hours.map((hour) => parseWall(hour.time));
const slopesOf = (series: readonly (number | null)[]): (number | null)[] => series.map((_, index) => slopeFromResidual(series, index));

/** The series' first and last times (ms on the wall clock), or null when no hour has one. */
function seriesBounds(times: readonly number[]): { first: number; last: number } | null {
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (const at of times) {
    if (Number.isNaN(at)) continue;
    first = Math.min(first, at);
    last = Math.max(last, at);
  }
  return first <= last ? { first, last } : null;
}

/**
 * How an hour's net flow becomes a band: "speed" for a channel of a solved lagoon, whose flow is a real speed
 * (channelStrength), whatever the day's peak; else against the day's own envelope, widened by the section's narrowing.
 */
type Grading = { speed: boolean; constriction: number };

/** The band of a net flow this size, slope units. Null where the day's envelope is unknown. */
function bandAt(absSlope: number, stats: TideStats, grading: Grading): Strength | null {
  if (grading.speed) return channelStrength(absSlope / SLOPE_PER_MS);
  const envelope = envelopeFor(stats, grading.constriction);
  return envelope == null || stats.maxAbs == null ? null : hourlyStrength(absSlope, stats.maxAbs, envelope);
}

/**
 * Bands on a channel's own speed, m/s, averaged over its section, which is well under what divers meet in its core.
 * `mild` ends where Kandooma's section stood (about 0.3 m/s) on the two dives of 22 Sep 2026 its diver called strong,
 * at 2.7 and 3.5 kn; the other two keep near a tenth of hours slack and a few in a hundred very strong. Lower than the
 * walls' bands (ALONG_REEF_BANDS_MS), whose speed is the water's own beside the diver.
 */
export const CHANNEL_BANDS_MS = { slack: 0.08, mild: 0.25, strong: 0.65 };

export function channelStrength(speedMs: number): Strength {
  if (speedMs < CHANNEL_BANDS_MS.slack) return "slack";
  if (speedMs < CHANNEL_BANDS_MS.mild) return "mild";
  if (speedMs < CHANNEL_BANDS_MS.strong) return "strong";
  return "too_strong";
}

/**
 * A solved channel's speed as a net flow in slope units, metres per hour for each m/s, so the reports' lag, pull and
 * saved tides (slopeWindowM with headWindowM) work on it as on a tide slope: the slack limits of the two are one.
 */
const SLOPE_PER_MS = SLACK_SLOPE_M / CHANNEL_BANDS_MS.slack;

/**
 * The speeds as a level series whose change from the hour before is that hour's flow (as flowSeries makes it). The hour
 * before a first speed holds the level it starts from, or that first hour would read the next one's change.
 */
function speedSeries(hours: readonly MarineHour[], residual: readonly (number | null)[], speeds: ReadonlyMap<string, number>): (number | null)[] {
  let added = 0;
  return hours.map(({ time }, index) => {
    const speed = speeds.get(time);
    added += (speed ?? 0) * SLOPE_PER_MS;
    if (residual[index] == null) return null;
    return speed != null || speeds.has(hours[index + 1]?.time) ? added : null;
  });
}

/** What each hour's flow has over the tide's own slope there: the head drive of a solved channel, saved with its reports. */
function speedHeads(hours: readonly MarineHour[], residual: readonly (number | null)[], speeds: ReadonlyMap<string, number>): number[] {
  return hours.map(({ time }, index) => {
    const speed = speeds.get(time);
    return speed == null ? 0 : speed * SLOPE_PER_MS - (slopeFromResidual(residual, index) ?? 0);
  });
}

/**
 * The day's top band. The tide's range sets it, and through-flow adds the range a tide would need to run that much
 * faster: a tide's steepest slope is about π × range / 12.42 h, so extra slope × 12.42 / π is extra range. With no
 * through-flow this is the tide's own envelope; with a flat tide the through-flow alone sets it.
 */
function envelopeFor(stats: TideStats, constriction: number): Strength | null {
  if (stats.range == null || stats.maxAbs == null) return null;
  const extraSlope = Math.max(0, stats.maxAbs - (stats.maxAbsTide ?? stats.maxAbs));
  return strengthFromRange(stats.range + (extraSlope * M2_PERIOD_HOURS) / Math.PI, constriction);
}

/**
 * The tide's range and steepest slope over the 25 hours around an hour. Near either end of a series at least 25 hours
 * long the window slides inward so it stays a full tidal cycle, as the drift's does (currentForNudge): the harmonic
 * tide reaches the series' first and last hours, and a window cut short there missed a high or low water (Malé, the
 * week's last 9 hours: 0.86 m against 1.01 m).
 */
export function tideWindow(hours: readonly MarineHour[], residual: readonly (number | null)[], index: number): TideStats {
  const times = wallTimes(hours);
  return windowStats(times, residual, slopesOf(residual), index, seriesBounds(times));
}

/** tideWindow over a series' times and slopes, worked out once by the caller for all its hours. */
function windowStats(
  times: readonly number[],
  residual: readonly (number | null)[],
  slopes: readonly (number | null)[],
  index: number,
  bounds: { first: number; last: number } | null,
): TideStats {
  const own = times[index];
  if (Number.isNaN(own) || !bounds) return { range: null, maxAbs: null };
  const { first, last } = bounds;
  const half = MEAN_HALF_HOURS * HOUR_MS;
  // Only an hour with a level of its own slides (the harmonic tide's): the feed's tide has none in a series' first and
  // last 12 hours, and a range there would come from other hours.
  const slide = residual[index] != null && last - first >= 2 * half;
  const center = slide ? Math.min(last - half, Math.max(first + half, own)) : own;
  const levels: number[] = [];
  let maxAbs = -1;
  let slots = 0;
  for (let other = 0; other < times.length; other += 1) {
    const at = times[other];
    if (Number.isNaN(at) || Math.abs(at - center) > MEAN_HALF_HOURS * HOUR_MS) continue;
    slots += 1;
    const level = residual[other];
    if (level != null) levels.push(level);
    const slope = slopes[other];
    if (slope != null) maxAbs = Math.max(maxAbs, Math.abs(slope));
  }
  // W12: a 25-hour window needs 12 finite residuals. A short series keeps the 2-sample floor.
  return {
    range: levels.length < (slots >= 12 ? 12 : 2) ? null : Math.max(...levels) - Math.min(...levels),
    maxAbs: maxAbs < 0 ? null : maxAbs,
  };
}

type OpenHour = {
  time: string;
  direction: Direction;
  strength: Strength;
  /** Net slope: tide and head, combined with through-flow. */
  slope: number;
  index: number;
};

/** One walk over the series. Each hour gets its own band from the net flow, then reports pull. */
function finishRuns(
  hours: readonly MarineHour[],
  residual: readonly (number | null)[],
  flow: readonly (number | null)[],
  offset: number,
  speedFactor: number,
  tides: readonly TideStats[],
  classified: readonly ClassifiedReport[],
  untaught: readonly ClassifiedReport[],
  reportBands: ReadonlyMap<ClassifiedReport, Strength | null>,
  allowHighConfidence: boolean,
  grading: Grading,
): HourForecast[] {
  // A report fades for six hours and must not cut the run.
  // It moves later hours by how far it differed from the model at its own hour, so a report that agrees changes nothing.
  const settled = settledHours(hours, flow, offset, speedFactor, tides, grading);
  const modelBands = new Map(settled.map((open) => [open.index, open.strength]));
  const reportPull = (hour: OpenHour): HourForecast => {
    const pull = aggregateReportPull(hour, hours, classified, modelBands);
    return {
      time: hour.time,
      direction: pull.direction,
      strength: pull.strength,
      confidence: confidenceFor({
        classified,
        untaught,
        reportBands,
        hours,
        flow,
        offset,
        direction: pull.direction,
        strength: pull.strength,
        tideDirection: hour.direction,
        contradicted: pull.contradicted,
        allowHighConfidence,
        hourTime: hour.time,
      }),
      levelM: residual[hour.index] as number,
    };
  };

  return settled.map(reportPull);
}

/** Open hours with their own band from the net flow, before the report pull. */
function settledHours(
  hours: readonly MarineHour[],
  flow: readonly (number | null)[],
  offset: number,
  speedFactor: number,
  tides: readonly TideStats[],
  grading: Grading,
): OpenHour[] {
  const settled: OpenHour[] = [];
  for (let index = 0; index < hours.length; index += 1) {
    // The flow series has a value exactly where the residual does, so this skips the hours with no tide level.
    if (flow[index] == null) continue;
    const shifted = shiftIndex(hours, index, offset);
    if (shifted < 0) continue;
    const slope = slopeFromResidual(flow, shifted);
    if (slope == null || !Number.isFinite(slope)) continue;
    // C8: exact-zero slope is slack. Direction is the next signed lagged slope, never the previous hour.
    let direction = directionFromSlope(slope);
    if (direction == null) {
      direction = nextSignedDirection(hours, flow, offset, index);
      if (direction == null) continue;
    }
    const stats = tides[index];
    const strength = bandAt(Math.abs(slope), stats, grading);
    if (strength == null) continue;
    settled.push({ time: hours[index].time, direction, strength: applySpeed(strength, speedFactor), slope, index });
  }
  return settled;
}

/** Naive clock strings are Maldives wall time. Offset strings are converted to that wall clock. */
export function toMaldivesWall(value: string): string {
  if (/[zZ]$|[+-]\d{2}:\d{2}$/.test(value)) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error("Bad time");
    return new Date(date.getTime() + 5 * HOUR_MS).toISOString().slice(0, 16);
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(value);
  if (!match) throw new Error("Bad time");
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}`;
}

/** The tide's change over the hour nearest `time` (tideSeries), or null when that hour is missing. */
export function seaLevelSlopeAt(hours: readonly MarineHour[], time: string): number | null {
  const index = nearestIndex(hours, parseWall(time));
  if (index < 0) return null;
  return slopeFromResidual(tideSeries(hours), index);
}

/**
 * Residual slopes from 6 hours before `time` through 6 hours after.
 * Index 6 is the report hour. Null is a missing hour.
 */
export function residualSlopeWindow(hours: readonly MarineHour[], time: string): (number | null)[] | null {
  const reportMs = parseWall(time);
  if (Number.isNaN(reportMs) || hours.length === 0) return null;
  const residual = tideSeries(hours);
  const window: (number | null)[] = [];
  for (let lag = -WINDOW_HALF_HOURS; lag <= WINDOW_HALF_HOURS; lag += 1) {
    const index = nearestIndex(hours, reportMs + lag * HOUR_MS, HOUR_MATCH_MS);
    // A series' first hour has no slope (slopeFromResidual): an older dive is read from the long past window instead.
    window.push(slopeFromResidual(residual, index));
  }
  return window;
}

/**
 * The tide's range (tideSeries) over the 25 hours around `time` (slid inward near the series' ends, tideWindow), or
 * null when that hour is missing or its window has too few levels.
 */
export function residualRangeAt(hours: readonly MarineHour[], time: string): number | null {
  const index = nearestIndex(hours, parseWall(time), HOUR_MATCH_MS);
  if (index < 0) return null;
  return tideWindow(hours, tideSeries(hours), index).range;
}

function fitPhaseOffset(
  classified: readonly ClassifiedReport[],
  hours: readonly MarineHour[],
  flow: readonly (number | null)[],
): number {
  // A slack report still names a direction (the form requires one), but it saw no flow, so it has no phase to vote.
  const voters = classified.filter((item) => item.kind !== "unusable" && !item.failed && !isSlackReport(item));
  // Two different divers: one diver's reports are not a track record, however many there are.
  if (diverCount(voters) < 2) return 0;

  let bestK = 0;
  let bestRegularizedScore = Number.NEGATIVE_INFINITY;
  const rawScores = new Map<number, number>();
  const matchCounts = new Map<number, number>();

  for (let k = -WINDOW_HALF_HOURS; k <= WINDOW_HALF_HOURS; k += 1) {
    let weightedScore = 0;
    const matched: ClassifiedReport[] = [];
    for (const voter of voters) {
      if (phaseScore(voter, hours, flow, k) > 0) {
        weightedScore += voter.temporalWeight;
        matched.push(voter);
      }
    }
    rawScores.set(k, weightedScore);
    matchCounts.set(k, diverCount(matched));

    const regularized = weightedScore - LAG_PENALTY_LAMBDA * Math.abs(k);
    if (
      regularized > bestRegularizedScore ||
      (regularized === bestRegularizedScore && Math.abs(k) < Math.abs(bestK)) ||
      (regularized === bestRegularizedScore && Math.abs(k) === Math.abs(bestK) && k > bestK)
    ) {
      bestRegularizedScore = regularized;
      bestK = k;
    }
  }

  const zeroRaw = rawScores.get(0) ?? 0;
  const zeroRegularized = zeroRaw - LAG_PENALTY_LAMBDA * 0;
  const bestCount = matchCounts.get(bestK) ?? 0;
  const bestRaw = rawScores.get(bestK) ?? 0;

  if (bestK !== 0 && bestCount >= 2 && bestRaw >= 0.5 && bestRegularizedScore > zeroRegularized) {
    return bestK;
  }
  return 0;
}

function phaseScore(
  item: ClassifiedReport,
  hours: readonly MarineHour[],
  flow: readonly (number | null)[],
  lag: number,
): number {
  // A missing in-series lag does not vote and does not use the unshifted hour.
  if (item.kind === "in-series" && lag !== 0 && shiftIndex(hours, item.index, lag) < 0) return 0;
  const tide = tideDirectionAtLag(item, hours, flow, lag);
  return tide != null && tide === item.report.direction ? 1 : 0;
}

function fitSpeedFactor(
  classified: readonly ClassifiedReport[],
  hours: readonly MarineHour[],
  flow: readonly (number | null)[],
  tides: readonly TideStats[],
  offset: number,
  grading: Grading,
): number {
  let weightedRatioSum = 0;
  let totalWeight = 0;
  const used: ClassifiedReport[] = [];

  for (const item of classified) {
    // A directionless report's strength was seen along another axis (a wall's along the reef), not this channel's: it
    // pulls the hours after it but does not rescale the whole week.
    if (item.report.directionless) continue;
    const prior = speedPrior(item, hours, flow, tides, offset, grading);
    if (!prior) continue;
    const reportPhase = tideDirectionAtLag(item, hours, flow, offset);
    if (!isSlackReport(item) && reportPhase != null && reportPhase !== item.report.direction) continue;
    const ratio = (bandIndex(item.report.strength) + 0.5) / (bandIndex(prior) + 0.5);
    const w = item.temporalWeight;
    weightedRatioSum += ratio * w;
    totalWeight += w;
    used.push(item);
  }

  if (diverCount(used) < 2 || totalWeight <= 0) return 1;
  const weightedMean = weightedRatioSum / totalWeight;
  return Math.min(2, Math.max(0.5, weightedMean));
}

function confidenceFor(input: {
  classified: readonly ClassifiedReport[];
  /** Reports that teach a solved channel nothing: only their contradictions count. */
  untaught: readonly ClassifiedReport[];
  reportBands: ReadonlyMap<ClassifiedReport, Strength | null>;
  hours: readonly MarineHour[];
  flow: readonly (number | null)[];
  offset: number;
  direction: Direction;
  strength: Strength;
  tideDirection: Direction;
  contradicted: boolean;
  allowHighConfidence: boolean;
  hourTime?: string;
}): "low" | "medium" | "high" {
  if (input.classified.length === 0 || input.contradicted) return "low";

  const targetHourMs = input.hourTime ? parseWall(input.hourTime) : Number.NaN;

  const samePhase = (item: ClassifiedReport) => {
    const reportPhase = tideDirectionAtLag(item, input.hours, input.flow, input.offset);
    return reportPhase != null && reportPhase === input.tideDirection;
  };

  // Hard safety invariant: an opposite report within 7 days on the same tide blocks high confidence.
  // Within 3 hours any opposite report blocks it, whatever its phase, since it may be the same water on a skewed clock.
  // A report on the other tide is expected to be opposite and does not count. Nor does slack, which saw no flow.
  const hasRecentContradiction =
    Number.isFinite(targetHourMs) &&
    [...input.classified, ...input.untaught].some((item) => {
      if (item.kind === "unusable" || isSlackReport(item)) return false;
      if (item.report.direction === input.direction) return false;
      const repMs = parseWall(item.report.time);
      if (!Number.isFinite(repMs)) return false;
      const apart = Math.abs(targetHourMs - repMs);
      return apart <= CONTRADICTION_NEAR_MS || (apart <= SEVEN_DAYS_MS && samePhase(item));
    });

  const similar = input.classified.filter(samePhase);
  // A directionless report (filed square across the axis) says nothing about this phase's direction, so it does not
  // count toward the two divers or the four reports.
  const counted = similar.filter((item) => item.report.directionless !== true);
  if (diverCount(counted) < 2) return "low";

  const weightOf = (items: readonly ClassifiedReport[]) => items.reduce((sum, item) => sum + item.temporalWeight, 0);
  // Slack reports count toward strength agreement but not direction; directionless ones toward neither.
  const directional = counted.filter((item) => !isSlackReport(item));
  const totalWeight = weightOf(counted);
  const directionalWeight = weightOf(directional);
  const dirAgreeWeight = weightOf(directional.filter((item) => item.report.direction === input.direction));
  // Strength is a track record too: did the model get each report's band right at that report's own hour?
  // Reports come from all points in a run, so comparing them with this hour's band would miss a right model near a turn.
  const strAgreeWeight = weightOf(
    counted.filter((item) => item.report.strength === (input.reportBands.get(item) ?? input.strength)),
  );

  const directionAgree = directionalWeight > 0 ? dirAgreeWeight / directionalWeight : 0;
  const strengthAgree = totalWeight > 0 ? strAgreeWeight / totalWeight : 0;
  const directionUnanimous =
    directional.length > 0 && directional.every((item) => item.report.direction === input.direction);

  if (
    directionUnanimous &&
    strengthAgree >= 0.6 &&
    counted.length >= 4 &&
    !hasRecentContradiction
  ) {
    return input.allowHighConfidence ? "high" : "medium";
  }
  if (directionAgree >= 0.8) return "medium";
  return "low";
}

type AggregatedPull = {
  direction: Direction;
  strength: Strength;
  contradicted: boolean;
};

export function aggregateReportPull(
  hour: OpenHour,
  hours: readonly MarineHour[],
  classified: readonly ClassifiedReport[],
  modelBands?: ReadonlyMap<number, Strength>,
): AggregatedPull {
  const hourMs = parseWall(hour.time);
  if (!Number.isFinite(hourMs)) {
    return { direction: hour.direction, strength: hour.strength, contradicted: false };
  }

  let incomingWeight = 0;
  let outgoingWeight = 0;
  let slackWeight = 0;
  const activeReports: { item: ClassifiedReport; weight: number }[] = [];

  for (const item of classified) {
    if (item.kind === "unusable") continue;
    // Inside the series a report counts from the model hour it is about (seriesIndex), as at walls (axis-reports):
    // a report at 10:20 pulls 10:00, the model hour its minute rounds to, not only from 11:00 on. Only that hour: where
    // the series lacks it, the nearest hour can be one either side, so the report counts from its own minute.
    const ownMs = parseWall(item.report.time);
    const hourOfReport = item.seriesIndex >= 0 ? parseWall(hours[item.seriesIndex].time) : Number.NaN;
    const reportMs = Math.abs(hourOfReport - ownMs) <= OWN_HOUR_MS ? hourOfReport : ownMs;
    if (Number.isNaN(reportMs)) continue;
    const sinceHours = (hourMs - reportMs) / HOUR_MS;
    if (!Number.isFinite(sinceHours) || sinceHours < 0 || sinceHours >= FADE_HOURS) continue;

    const fadeWeight = 1 - sinceHours / FADE_HOURS;
    // This report's own age weight: a diver's reports on earlier days must not thin out today's pull.
    const decayWeight = item.ownWeight;
    const weight = fadeWeight * decayWeight;
    if (weight <= 0) continue;

    const turned = slopesOpposite(item.pullSlope, hour.slope);
    if (turned) {
      continue;
    }
    activeReports.push({ item, weight });
  }

  // One vote per diver among the reports pulling this hour (sharedByDiver).
  const shared = sharedByDiver(activeReports.map(({ item, weight }) => ({ report: item.report, weight })));
  activeReports.forEach((active, index) => (active.weight = shared[index]));
  for (const { item, weight } of activeReports) {
    // A slack report pulls strength but casts no direction vote: the form makes the diver pick one anyway.
    if (isSlackReport(item)) {
      slackWeight += weight;
    } else if (item.report.direction === "incoming") {
      incomingWeight += weight;
    } else if (item.report.direction === "outgoing") {
      outgoingWeight += weight;
    }
  }

  const directionalWeight = incomingWeight + outgoingWeight;
  if (directionalWeight + slackWeight === 0) {
    return { direction: hour.direction, strength: hour.strength, contradicted: false };
  }

  const hasConflict = incomingWeight > 0 && outgoingWeight > 0;
  let direction: Direction | null = null;
  if (directionalWeight === 0) {
    direction = hour.direction;
  } else if (incomingWeight > outgoingWeight && incomingWeight / directionalWeight >= CONSENSUS_RATIO_THRESHOLD) {
    direction = "incoming";
  } else if (outgoingWeight > incomingWeight && outgoingWeight / directionalWeight >= CONSENSUS_RATIO_THRESHOLD) {
    direction = "outgoing";
  }
  if (direction == null) {
    return { direction: hour.direction, strength: hour.strength, contradicted: hasConflict };
  }

  const chosen = direction;
  const concordant = activeReports.filter((r) => isSlackReport(r.item) || r.item.report.direction === chosen);
  const concordantWeight = concordant.reduce((sum, r) => sum + r.weight, 0);
  const gap = averageGap(concordant, concordantWeight, hour, modelBands);
  const strength = shiftStrength(hour.strength, Math.round(Math.min(1, concordantWeight) * gap));
  const contradicted = hasConflict || direction !== hour.direction;
  return { direction, strength, contradicted };
}

/**
 * Weighted average number of bands by which the reports differ from the model at their own hour.
 * With no model band there (a report outside the series), it falls back to the gap from the hour being pulled.
 */
function averageGap(
  reports: readonly { item: ClassifiedReport; weight: number }[],
  totalWeight: number,
  hour: OpenHour,
  modelBands?: ReadonlyMap<number, Strength>,
): number {
  const sum = reports.reduce((acc, r) => {
    const prior = modelBands?.get(r.item.seriesIndex);
    const base = prior != null ? bandIndex(prior) : bandIndex(hour.strength);
    return acc + r.weight * (bandIndex(r.item.report.strength) - base);
  }, 0);
  return sum / totalWeight;
}

/**
 * Net flow direction (tide and head, combined with through-flow: netAt) at a report, at a lag. An in-series miss is outside the series, not
 * the unshifted hour.
 */
function tideDirectionAtLag(
  item: ClassifiedReport,
  hours: readonly MarineHour[],
  flow: readonly (number | null)[],
  lag: number,
): Direction | null {
  if (item.kind === "unusable") return null;
  if (item.kind === "single-slope") {
    // One stored slope can support lag 0 or a 6-hour flip, not a measured intermediate lag. Six hours on the tide has
    // turned; with no through-flow so has the flow, but with through-flow one slope cannot say.
    const sign = directionFromSlope(netAt(item, item.slope, 0));
    if (!sign) return null;
    if (lag === 0) return sign;
    const tideOnly = item.through === 0 && item.head.every((value) => value === 0);
    if (tideOnly && Math.abs(lag) === WINDOW_HALF_HOURS) return opposite(sign);
    return null;
  }
  if (item.kind === "slope-window") {
    const slope = item.slopes[WINDOW_HALF_HOURS + lag];
    if (typeof slope !== "number" || !Number.isFinite(slope)) return null;
    return directionFromSlope(netAt(item, slope, lag));
  }
  const index = shiftIndex(hours, item.index, lag);
  if (index < 0) return null;
  const slope = slopeFromResidual(flow, index);
  return slope == null ? null : directionFromSlope(slope);
}

function speedPrior(
  item: ClassifiedReport,
  hours: readonly MarineHour[],
  flow: readonly (number | null)[],
  tides: readonly TideStats[],
  offset: number,
  grading: Grading,
): Strength | null {
  if (item.failed) return null;
  if (item.seriesIndex >= 0) {
    // A fitted lag is the lagged slope's own band. Peak band would treat a matching report as a miss.
    if (offset !== 0) return laggedSlopeBand(item, hours, flow, tides, offset, grading);
    return shownStrength(hours, flow, offset, tides, item.seriesIndex, grading);
  }
  return storedPrior(item, offset, grading);
}

/**
 * The band the model gives at each report's own hour, with the fitted speed and before any report pull: what the
 * report can be judged against. Null when the model has no graded band there (an older report saved without its
 * day's range), so confidence falls back to comparing that report with the hour being scored.
 */
function ownHourBands(
  classified: readonly ClassifiedReport[],
  hours: readonly MarineHour[],
  flow: readonly (number | null)[],
  tides: readonly TideStats[],
  offset: number,
  speedFactor: number,
  grading: Grading,
): Map<ClassifiedReport, Strength | null> {
  return new Map(
    classified.map((item) => {
      const band =
        item.failed
          ? null
          : item.seriesIndex >= 0
            ? speedPrior(item, hours, flow, tides, offset, grading)
            : gradedStoredBand(item, offset, grading);
      return [item, band == null ? null : applySpeed(band, speedFactor)];
    }),
  );
}

/**
 * Band the model would have given a report outside this series, from what was saved with it.
 * A report with its day's range and a slope window is graded like an in-series hour, at the fitted lag.
 * An older report has no range, so all it can say is slack or flowing, and flowing counts as mild.
 */
function storedPrior(item: ClassifiedReport, offset: number, grading: Grading): Strength | null {
  if (item.storedHourSlope == null) return null;
  if (!isGradedStored(item)) return Math.abs(netAt(item, item.storedHourSlope, 0)) < SLACK_SLOPE_M ? "slack" : "mild";
  return gradedStoredBand(item, offset, grading);
}

function isGradedStored(item: ClassifiedReport): item is ClassifiedReport & { kind: "slope-window" } {
  const range = item.report.rangeM;
  return item.kind === "slope-window" && typeof range === "number" && Number.isFinite(range);
}

/** The graded band from a saved range and slope window, or null for a report saved without them. */
function gradedStoredBand(item: ClassifiedReport, offset: number, grading: Grading): Strength | null {
  if (item.storedHourSlope == null || !isGradedStored(item)) return null;
  const range = item.report.rangeM as number;
  const slope = item.slopes[WINDOW_HALF_HOURS + offset];
  if (typeof slope !== "number") return null;
  // Thirteen hours span more than a half cycle, so the window holds this run's steepest hour.
  const tides = item.slopes.map((value) => (typeof value === "number" ? Math.abs(value) : 0));
  const nets = item.slopes.map((value, index) =>
    typeof value === "number" ? Math.abs(netAt(item, value, index - WINDOW_HALF_HOURS)) : 0,
  );
  const stats: TideStats = { range, maxAbs: Math.max(...nets), maxAbsTide: Math.max(...tides) };
  return bandAt(Math.abs(netAt(item, slope, offset)), stats, { ...grading, speed: savedAsSpeed(item.report) });
}

/**
 * Whether the flow saved with a report is a solved channel's speed (speedHeads), not a tide slope with a push and head
 * of its own: the two are graded apart.
 */
const savedAsSpeed = ({ solvedFlow }: Report): boolean => solvedFlow === true;

function laggedSlopeBand(
  item: ClassifiedReport,
  hours: readonly MarineHour[],
  flow: readonly (number | null)[],
  tides: readonly TideStats[],
  offset: number,
  grading: Grading,
): Strength | null {
  const index = shiftIndex(hours, item.seriesIndex, offset);
  if (index < 0) return null;
  const slope = slopeFromResidual(flow, index);
  if (slope == null) return null;
  const stats = tides[item.seriesIndex];
  return bandAt(Math.abs(slope), stats, grading);
}

/** Clock-hour strength from the net flow, before the report pull. Factor 1, so the fit is not circular. */
function shownStrength(
  hours: readonly MarineHour[],
  flow: readonly (number | null)[],
  offset: number,
  tides: readonly TideStats[],
  index: number,
  grading: Grading,
): Strength | null {
  for (const hour of settledHours(hours, flow, offset, 1, tides, grading)) {
    if (hour.index === index) return hour.strength;
  }
  return null;
}

function storedWindow(report: Report): (number | null)[] | null {
  if (!Array.isArray(report.slopeWindowM)) return null;
  return Array.from({ length: WINDOW_HOURS }, (_, index) => {
    const value = report.slopeWindowM?.[index];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  });
}

function slopesOpposite(left: number | null, right: number | null): boolean {
  if (left == null || right == null) return false;
  const a = directionFromSlope(left);
  const b = directionFromSlope(right);
  return a != null && b != null && a !== b;
}

/**
 * A report that casts no direction vote: slack (it saw no flow) or directionless (filed square across today's axis,
 * axisReportsOnBearing). Both still pull strength.
 */
function isSlackReport(item: ClassifiedReport): boolean {
  return item.report.strength === "slack" || item.report.directionless === true;
}

/**
 * Hours with the current replaced by what the nudge should see. Times and sea level are untouched.
 * The drift is the vector mean over the 25 hours around each hour, with the window slid inward at the ends of the
 * series so it stays a full tidal cycle. A short series (under 24 hours) cannot remove the tide and averages what it has.
 * An hour with too few current samples takes the drift of the nearest hour that has one. Only a series with no usable
 * current at all keeps null currents, which fall back to the scaled seasonal curve (throughflowFor).
 */
function currentForNudge(hours: readonly MarineHour[]): MarineHour[] {
  if (NUDGE_SOURCE === "off") return hours.map((hour) => ({ ...hour, currentVelocityMs: 0 }));
  const times = hours.map((hour) => parseWall(hour.time));
  const finiteTimes = times.filter((time) => !Number.isNaN(time));
  if (finiteTimes.length === 0) return [...hours];
  const first = Math.min(...finiteTimes);
  const last = Math.max(...finiteTimes);
  const full = last - first >= 2 * DRIFT_HALF_HOURS * HOUR_MS;
  const east = hours.map((hour) => currentComponent(hour, Math.sin));
  const north = hours.map((hour) => currentComponent(hour, Math.cos));
  const drifted = hours.map((hour, index) => {
    if (Number.isNaN(times[index])) return hour;
    const center = full
      ? Math.min(last - DRIFT_HALF_HOURS * HOUR_MS, Math.max(first + DRIFT_HALF_HOURS * HOUR_MS, times[index]))
      : times[index];
    let sumEast = 0;
    let sumNorth = 0;
    let count = 0;
    for (let other = 0; other < hours.length; other += 1) {
      if (Number.isNaN(times[other]) || Math.abs(times[other] - center) > DRIFT_HALF_HOURS * HOUR_MS) continue;
      if (Number.isNaN(east[other])) continue;
      sumEast += east[other];
      sumNorth += north[other];
      count += 1;
    }
    if (count === 0 || (full && count < MIN_MEAN_SAMPLES)) {
      return { ...hour, currentVelocityMs: null, currentDirectionDeg: null };
    }
    const meanEast = sumEast / count;
    const meanNorth = sumNorth / count;
    return {
      ...hour,
      currentVelocityMs: Math.hypot(meanEast, meanNorth),
      currentDirectionDeg: ((Math.atan2(meanEast, meanNorth) * 180) / Math.PI + 360) % 360,
    };
  });
  return fillDriftGaps(drifted, times);
}

/**
 * A gap in the current takes the drift of the nearest hour that has one, so it does not jump to the seasonal curve,
 * which runs well above the measured drift. Equal distance keeps the earlier hour.
 */
function fillDriftGaps(drifted: MarineHour[], times: readonly number[]): MarineHour[] {
  const measured = drifted
    .map((hour, index) => ({ hour, time: times[index] }))
    .filter(({ hour, time }) => !Number.isNaN(time) && hour.currentVelocityMs != null && hour.currentDirectionDeg != null);
  if (measured.length === 0) return drifted;
  return drifted.map((hour, index) => {
    if (Number.isNaN(times[index]) || (hour.currentVelocityMs != null && hour.currentDirectionDeg != null)) return hour;
    let nearest = measured[0];
    for (const candidate of measured) {
      if (Math.abs(candidate.time - times[index]) < Math.abs(nearest.time - times[index])) nearest = candidate;
    }
    return { ...hour, currentVelocityMs: nearest.hour.currentVelocityMs, currentDirectionDeg: nearest.hour.currentDirectionDeg };
  });
}

/** East or north component of the hour's current, or NaN when it has no usable current. An exact-zero speed is calm at any heading. */
function currentComponent(hour: MarineHour, trig: (radians: number) => number): number {
  const speed = hour.currentVelocityMs;
  const heading = hour.currentDirectionDeg;
  if (speed === 0) return 0;
  if (speed == null || heading == null || !Number.isFinite(speed) || !Number.isFinite(heading)) return Number.NaN;
  return speed * trig((heading * Math.PI) / 180);
}

export function resolveHourDrift(hour: MarineHour): OceanDrift {
  if (
    hour.currentVelocityMs != null &&
    hour.currentDirectionDeg != null &&
    Number.isFinite(hour.currentVelocityMs) &&
    Number.isFinite(hour.currentDirectionDeg)
  ) {
    return {
      velocityMs: hour.currentVelocityMs,
      directionDeg: hour.currentDirectionDeg,
    };
  }
  const timeMs = parseWall(hour.time);
  const date = Number.isFinite(timeMs) ? new Date(timeMs) : new Date(hour.time);
  return getMaldivesMonsoonDrift(date);
}

export function monsoonInwardFlux(drift: OceanDrift, inwardBearingDeg: number): number {
  const radians = ((drift.directionDeg - inwardBearingDeg) * Math.PI) / 180;
  return drift.velocityMs * Math.cos(radians);
}

/**
 * The seasonal curve's speed against the measured 25-hour drift: 0.16 m/s median in the cached series around
 * 30 Sep 2026, where the curve gives 0.39 m/s. Applied only when a series has no usable current at all.
 */
export const SEASONAL_DRIFT_SCALE = 0.4;

/**
 * The 25-hour mean current's part running along `bearingDeg` at each hour, m/s (the seasonal curve's, scaled, where a
 * series has no current at all, as the through-flow takes it).
 */
export function inwardDriftMs(hours: readonly MarineHour[], bearingDeg: number): number[] {
  return throughflowSeries(currentForNudge(hours), bearingDeg).map((flow) => flow / THROUGHFLOW_SLOPE_PER_MS);
}

/**
 * The feed's sea level averaged over the 25 hours round each hour, metres: what stands higher on one side of an atoll
 * than the other once the tide is out. Near either end of a series the window slides inward so it stays a full tidal
 * cycle. Null where a full window has too few levels.
 */
export function meanSeaLevels(hours: readonly MarineHour[]): (number | null)[] {
  const times = wallTimes(hours);
  const bounds = seriesBounds(times);
  if (!bounds || bounds.last - bounds.first < 2 * MEAN_HALF_HOURS * HOUR_MS) return hours.map(() => null);
  const half = MEAN_HALF_HOURS * HOUR_MS;
  const known = new Map<number, number | null>();
  return times.map((at) => {
    if (Number.isNaN(at)) return null;
    const center = Math.min(bounds.last - half, Math.max(bounds.first + half, at));
    let mean = known.get(center);
    if (mean === undefined) {
      let sum = 0;
      let count = 0;
      hours.forEach((hour, index) => {
        if (!(Math.abs(times[index] - center) <= half) || hour.seaLevelM == null || !Number.isFinite(hour.seaLevelM)) return;
        sum += hour.seaLevelM;
        count += 1;
      });
      mean = count >= MIN_MEAN_SAMPLES ? sum / count : null;
      known.set(center, mean);
    }
    return mean;
  });
}

/** Through-flow for one hour, in slope units. A calm hour (exactly zero drift) has none. */
function throughflowFor(hour: MarineHour, inwardBearingDeg: number): number {
  if (hour.currentVelocityMs === 0) return 0;
  const measured = hour.currentVelocityMs != null && Number.isFinite(hour.currentVelocityMs) &&
    hour.currentDirectionDeg != null && Number.isFinite(hour.currentDirectionDeg);
  const scale = measured ? 1 : SEASONAL_DRIFT_SCALE;
  return scale * THROUGHFLOW_SLOPE_PER_MS * monsoonInwardFlux(resolveHourDrift(hour), inwardBearingDeg);
}

/** Through-flow for each hour of a series whose current is already the 25-hour drift (currentForNudge). */
function throughflowSeries(hours: readonly MarineHour[], inwardBearingDeg: number): number[] {
  return hours.map((hour) => throughflowFor(hour, inwardBearingDeg));
}

/**
 * The residual plus the accumulated extra slopes (netExtras), so that its hour-to-hour change is that hour's net
 * flow: the tide's slope with the head, combined with the through-flow. It has a value exactly where the residual does. Only its slopes mean anything.
 */
function flowSeries(residual: readonly (number | null)[], extras: readonly number[]): (number | null)[] {
  // Each hour's extra slope is added from that hour on, so the change from the hour before (slopeFromResidual)
  // carries this hour's own extra.
  let added = 0;
  return residual.map((level, index) => {
    added += extras[index] ?? 0;
    return level == null ? null : level + added;
  });
}

/**
 * Through-flow at a report's hour. Inside the series it is that hour's; outside, the value saved with the report.
 * Older reports saved none, and they count as having none: the seasonal curve runs about twice the measured drift.
 */
function reportThroughflow(item: ClassifiedReport, through: readonly number[]): number {
  if (item.seriesIndex >= 0) return through[item.seriesIndex] ?? 0;
  if (NUDGE_SOURCE === "off") return 0;
  const saved = item.report.throughflowM;
  return typeof saved === "number" && Number.isFinite(saved) ? saved : 0;
}

const NO_HEAD: readonly number[] = new Array<number>(WINDOW_HOURS).fill(0);

/**
 * Head drive round a report, lag -6 to +6. Inside the series it comes from the series; outside, from the window
 * saved with the report. Older reports saved none and count as having none.
 */
export function reportHead(
  item: ClassifiedReport,
  hours: readonly MarineHour[],
  head: readonly number[],
  unknownHead: ReadonlySet<string> = new Set(),
  tau: number = ATOLL_HEAD_TAU_HOURS,
): readonly number[] {
  const saved = item.report.headWindowM;
  const savedAt = (slot: number): number | null => {
    const value = Array.isArray(saved) ? saved[slot] : null;
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  // A saved head was worked out at ATOLL_HEAD_TAU_HOURS, so a sweep at another tau (the calibration scripts) rescales it.
  // With the head switched off (no positive, finite tau, as headSeries takes it) the saved head is off too.
  const scale = tau > 0 && Number.isFinite(tau) ? ATOLL_HEAD_TAU_HOURS / tau : 0;
  if (item.seriesIndex >= 0) {
    // Where the series has no head (headUnknownTimes: its first and last 12 hours) the head saved with the report,
    // read from the long past window, stands in: a report there is scored on its saved tide slope, which that head
    // goes with.
    return Array.from({ length: WINDOW_HOURS }, (_, slot) => {
      const index = shiftIndex(hours, item.seriesIndex, slot - WINDOW_HALF_HOURS);
      // Before the series starts the head is unknown as well (where any is, so the site has a ring and the head is on).
      if (index < 0) return unknownHead.size > 0 ? (savedAt(slot) ?? 0) * scale : 0;
      if (unknownHead.has(hours[index].time)) return (savedAt(slot) ?? 0) * scale;
      return head[index] ?? 0;
    });
  }
  if (!Array.isArray(saved)) return NO_HEAD;
  return Array.from({ length: WINDOW_HOURS }, (_, slot) => (savedAt(slot) ?? 0) * scale);
}

/**
 * Head drive from six hours before `time` through six after, slope units, to save with a report.
 * Null with no ring level, so nothing is saved. A solved channel's `speeds` give it instead: then the saved tide slopes
 * and these add up to the channel's flow, with no through-flow besides.
 */
export function headWindowAt(
  hours: readonly MarineHour[],
  time: string,
  ringLevel: readonly RingLevel[] | undefined,
  speeds?: ReadonlyMap<string, number>,
): number[] | null {
  if (!speeds && (!ringLevel || ringLevel.length === 0)) return null;
  const reportMs = parseWall(time);
  if (Number.isNaN(reportMs)) return null;
  const head = speeds ? speedHeads(hours, tideSeries(hours), speeds) : headSeries(hours, residualSeries(hours), ringLevel, ATOLL_HEAD_TAU_HOURS);
  const window: number[] = [];
  for (let lag = -WINDOW_HALF_HOURS; lag <= WINDOW_HALF_HOURS; lag += 1) {
    const index = nearestIndex(hours, reportMs + lag * HOUR_MS, HOUR_MATCH_MS);
    window.push(index < 0 ? 0 : head[index]);
  }
  return window;
}

/**
 * Hours the ring's level may be missing at the start of a report window that still counts as known (feedCoversWindow):
 * its series starts later than the site's own when the warm-up refreshed the ring points over a new day before the
 * site's point, which leaves the window's first head hours 0. Beyond this the long past window is read instead.
 */
export const RING_START_GAP_HOURS = 2;

/**
 * Whether a solved channel's speeds can be saved with a report at `time`: they have its hour, and all but at most
 * RING_START_GAP_HOURS of the hours whose tide slope is saved. An hour without one would pass its bare slope for flow.
 */
export function speedsCoverReport(time: string, slopeWindowM: readonly (number | null)[], speeds: ReadonlyMap<string, number>): boolean {
  const known = new Set([...speeds.keys()].map(parseWall));
  const has = (lag: number) => known.has(Math.round(parseWall(time) / HOUR_MS + lag) * HOUR_MS);
  return has(0) && slopeWindowM.filter((slope, slot) => slope != null && !has(slot - WINDOW_HALF_HOURS)).length <= RING_START_GAP_HOURS;
}

/** Whether a solved channel has speeds from at most RING_START_GAP_HOURS into the report window round `time`. */
export function headStartsBy(time: string, speeds: ReadonlyMap<string, number>): boolean {
  const start = Math.round((parseWall(time) - WINDOW_HALF_HOURS * HOUR_MS) / HOUR_MS) * HOUR_MS;
  return [...speeds.keys()].some((hour) => parseWall(hour) <= start + RING_START_GAP_HOURS * HOUR_MS);
}

/**
 * Whether the feed's own tide (residualLevels) reaches the start of the report window round `time`, and the ring's
 * level misses at most its first RING_START_GAP_HOURS, so the head saved with a report (headWindowAt) is known through
 * it. The harmonic tide covers every hour, but the head is a difference of feed levels, which has no 25-hour mean in a
 * series' first and last 12 hours; there it is taken as 0.
 */
export function feedCoversWindow(
  hours: readonly MarineHour[],
  time: string,
  ringLevel: readonly RingLevel[],
): boolean {
  const reportMs = parseWall(time);
  if (Number.isNaN(reportMs)) return false;
  // The window's first head needs that hour's level; the hour before only evens it onto real time (onRealTime). Only
  // the start: a report too old for the week's series misses it there, which the long past window fills, while a hole
  // later in the window (a masked hour) is one the past window would not fill either, and waiting on it would save a
  // hindcast where the week's forecast stands.
  const index = nearestIndex(hours, reportMs - WINDOW_HALF_HOURS * HOUR_MS, HOUR_MATCH_MS);
  if (index < 0) return false;
  // A hole once the feed's residual has begun is a masked hour, the past window's too. Before it (the series' first
  // 12 hours, more when its first levels are missing) the past window has the hour.
  const residual = residualSeries(hours);
  if (residual[index] == null && !residual.slice(0, index).some((level) => level != null)) return false;
  // The ring's level is allowed to start a little late: the past window would turn a report the week's series forecast
  // into a hindcast, after a wait on cold fetches, for the first hour or two of its head. A later start leaves most of
  // the window's head 0, saved for good, so the past window is read for it.
  const ringTimes = new Set(
    ringLevel.filter((item) => item.levelM != null && Number.isFinite(item.levelM)).map((item) => item.time),
  );
  for (let lag = 0; lag <= RING_START_GAP_HOURS; lag += 1) {
    const at = nearestIndex(hours, reportMs + (lag - WINDOW_HALF_HOURS) * HOUR_MS, HOUR_MATCH_MS);
    if (at >= 0 && ringTimes.has(hours[at].time)) return true;
  }
  return false;
}

/** Through-flow at the hour nearest `time`, in slope units, to save with a report. Null when that hour is missing. */
export function throughflowAt(hours: readonly MarineHour[], time: string, inwardBearingDeg: number): number | null {
  const drifted = currentForNudge(hours);
  const index = nearestIndex(drifted, parseWall(time), HOUR_MATCH_MS);
  if (index < 0) return null;
  return throughflowFor(drifted[index], inwardBearingDeg);
}

/**
 * The feed's sea level less its 25-hour mean, per hour; null where there is no full window. The head across an atoll
 * reads this (site against ring, both from the feed), never the harmonic tide: a difference of two sources would be
 * a head of their own making.
 */
export function residualLevels(hours: readonly MarineHour[]): (number | null)[] {
  return residualSeries(hours);
}

/** The tide the forecast reads (tideSeries), per hour: the level shown under the slider. */
export function tideLevels(hours: readonly MarineHour[]): (number | null)[] {
  return tideSeries(hours);
}

/**
 * The tide less its 25-hour mean, per hour, half an hour ahead of the hour (so slopeFromResidual's change from the
 * hour before is the slope centred on the hour). The harmonic tide (MarineHour.tideM, lib/harmonic-tide.ts) when
 * every hour has it: tuned to the Maldives gauges, the same for every pin and model run, and known at every hour,
 * the week's last 12 included. Else the feed's sea level (residualSeries), whose 25-hour mean leaves the first and
 * last 12 hours empty. FORECAST_MODEL.md § The data.
 */
function tideSeries(hours: readonly MarineHour[]): (number | null)[] {
  if (hours.length > 0 && hours.every((hour) => typeof hour.tideM === "number" && Number.isFinite(hour.tideM))) {
    return hours.map((hour) => hour.tideM as number);
  }
  return residualSeries(hours);
}

function residualSeries(hours: readonly MarineHour[]): (number | null)[] {
  const times = hours.map((hour) => parseWall(hour.time));
  // A series spanning 24 hours drops an hour unless both sides reach 12 hours and 18 samples exist.
  const strict = reachesMeanSpan(times);
  return hours.map((hour, index) => {
    const level = hour.seaLevelM;
    if (level == null || !Number.isFinite(level) || Number.isNaN(times[index])) return null;
    let sum = 0;
    let count = 0;
    let spansBefore = false;
    let spansAfter = false;
    for (let other = 0; other < hours.length; other += 1) {
      if (Number.isNaN(times[other])) continue;
      const delta = times[other] - times[index];
      const sample = hours[other].seaLevelM;
      const finite = sample != null && Number.isFinite(sample);
      if (finite && delta <= -MEAN_HALF_HOURS * HOUR_MS) spansBefore = true;
      if (finite && delta >= MEAN_HALF_HOURS * HOUR_MS) spansAfter = true;
      if (Math.abs(delta) > MEAN_HALF_HOURS * HOUR_MS) continue;
      if (sample == null || !Number.isFinite(sample)) continue;
      sum += sample;
      count += 1;
    }
    if (strict) {
      if (!spansBefore || !spansAfter || count < MIN_MEAN_SAMPLES) return null;
    } else if ((spansBefore && spansAfter && count < MIN_MEAN_SAMPLES) || count === 0) {
      return null;
    }
    return level - sum / count;
  });
}

function reachesMeanSpan(times: readonly number[]): boolean {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const time of times) {
    if (Number.isNaN(time)) continue;
    if (time < min) min = time;
    if (time > max) max = time;
  }
  return max - min >= 2 * MEAN_HALF_HOURS * HOUR_MS;
}

/**
 * The rate of change of a residual (or flow) series at this hour, in metres per hour, on real Maldives time. The
 * harmonic tide is taken half an hour ahead on purpose (tideSeries), so the same difference is centred for it too.
 *
 * Open-Meteo's sea level runs about half an hour ahead of the real tide: against the UHSLC tide gauges at Malé (108),
 * Gan (109) and Hanimaadhoo (117), August to September 2026, its levels match the gauges 30 to 40 minutes later, at
 * the same size. So the change from the hour before to this one, which the feed labels half an hour late, is the real
 * slope centred on this hour. The forward difference used up to model 20 described the half hour after the feed's
 * label, so the forecast ran about an hour early: its slope at hour t matched the gauges' at t + 1 (r 0.99) and only
 * loosely at t (r 0.86). An hour after a gap takes the change over the next hour. The series' first hour has none:
 * the change to the next would be centred an hour late, and the harmonic tide, unlike the feed's residual, reaches that
 * hour, so it would read the next hour's flow (and a report there would be scored against it).
 */
function slopeFromResidual(residual: readonly (number | null)[], index: number): number | null {
  const level = residual[index];
  if (level == null || index <= 0) return null;
  if (residual[index - 1] != null) return level - (residual[index - 1] as number);
  if (index + 1 < residual.length && residual[index + 1] != null) {
    return (residual[index + 1] as number) - level;
  }
  return null;
}

/**
 * A level series moved onto real time: the mean of this hour and the one before, since the feed's level runs about
 * half an hour ahead (see slopeFromResidual). The first hour, or one after a gap, keeps its own value.
 */
function onRealTime(series: readonly (number | null)[]): (number | null)[] {
  return series.map((value, index) => {
    if (value == null) return null;
    const before = index > 0 ? series[index - 1] : null;
    return before == null ? value : (value + before) / 2;
  });
}

/** Positive lag reads a later residual. Outside the series returns -1, not this hour. */
function shiftIndex(hours: readonly MarineHour[], index: number, offsetHours: number): number {
  if (offsetHours === 0) return index;
  return nearestIndex(hours, parseWall(hours[index].time) + offsetHours * HOUR_MS);
}

function nearestIndex(hours: readonly MarineHour[], ms: number, maxDelta = 90 * 60 * 1000): number {
  if (Number.isNaN(ms)) return -1;
  let best = -1;
  let bestAbs = Number.POSITIVE_INFINITY;
  for (let index = 0; index < hours.length; index += 1) {
    const delta = Math.abs(parseWall(hours[index].time) - ms);
    if (delta < bestAbs) {
      best = index;
      bestAbs = delta;
    }
  }
  return bestAbs <= maxDelta ? best : -1;
}

function directionFromSlope(slope: number): Direction | null {
  if (!Number.isFinite(slope) || slope === 0) return null;
  return slope > 0 ? "incoming" : "outgoing";
}

/** Later clock hours only. Same lag and residual slope as this hour. Never the previous hour or the ocean current. */
function nextSignedDirection(
  hours: readonly MarineHour[],
  flow: readonly (number | null)[],
  offset: number,
  index: number,
): Direction | null {
  for (let later = index + 1; later < hours.length; later += 1) {
    const shifted = shiftIndex(hours, later, offset);
    if (shifted < 0) continue;
    const slope = slopeFromResidual(flow, shifted);
    if (slope == null) continue;
    const direction = directionFromSlope(slope);
    if (direction != null) return direction;
  }
  return null;
}

/**
 * The day's top band from its effective tidal range, metres: slack below `slack`, then mild, strong, and very strong
 * (stored as too_strong) from `strong` up. Set against the range climatology and the owner's experience: neap days
 * peak mild, most days strong, and very strong takes more than the tide alone (a monsoon push, the head across the
 * atoll, or a narrow channel), so it is rare outside the NE monsoon. HYDRODYNAMICS_PLAN §4.9.
 * Mutable only so scripts/strength-calibrate.ts can sweep it.
 */
export const RANGE_BANDS_M = { slack: 0.25, mild: 0.6, strong: 2.0 };

export function strengthFromRange(range: number, constriction: number = 1.0): Strength {
  const effectiveRange = range * constriction;
  if (effectiveRange < RANGE_BANDS_M.slack) return "slack";
  // Narrowing cannot lift a day with almost no tide past mild.
  if (range < RANGE_BANDS_M.slack) return "mild";
  if (effectiveRange < RANGE_BANDS_M.mild) return "mild";
  if (effectiveRange < RANGE_BANDS_M.strong) return "strong";
  return "too_strong";
}

/**
 * Slack below 0.02 m an hour. The steepest hour takes the envelope and the rest ramp up to it on the raw slope.
 * Channel narrowing is already in the envelope, so it does not also steepen the ramp.
 */
export function hourlyStrength(absSlope: number, maxAbsSlope: number, envelope: Strength): Strength {
  const top = bandIndex(envelope);
  if (absSlope < SLACK_SLOPE_M || top <= 0) return "slack";
  const span = maxAbsSlope - SLACK_SLOPE_M;
  if (!(span > 0)) return envelope;
  const t = Math.min(1, Math.max(0, (absSlope - SLACK_SLOPE_M) / span));
  const index = Math.min(top, Math.max(1, Math.ceil(t * top - 1e-9)));
  return STRENGTHS[index];
}

export function applySpeed(strength: Strength, factor: number): Strength {
  if (strength === "slack") return "slack";
  const next = Math.round((bandIndex(strength) + 0.5) * factor - 0.5);
  return STRENGTHS[Math.max(0, Math.min(STRENGTHS.length - 1, next))];
}

function shiftStrength(strength: Strength, steps: number): Strength {
  return STRENGTHS[Math.max(0, Math.min(STRENGTHS.length - 1, bandIndex(strength) + steps))];
}

function bandIndex(strength: Strength): number {
  return STRENGTHS.indexOf(strength);
}

export function parseWall(value: string): number {
  const known = parsedWalls.get(value);
  if (known !== undefined) return known;
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(value);
  const ms = match ? Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5]) : Number.NaN;
  if (parsedWalls.size >= PARSED_WALLS_MAX) parsedWalls.clear();
  parsedWalls.set(value, ms);
  return ms;
}

/**
 * parseWall's answers by string. The same few hundred hour strings are parsed millions of times on a map load (it
 * was over half the nowcast's CPU); cleared when full so it cannot grow without bound.
 */
const parsedWalls = new Map<string, number>();
const PARSED_WALLS_MAX = 20_000;

