"use client";

import { TideLine } from "./TideLine";
import { useHourRefresh } from "./useWallHour";
import { useId, useMemo, useState, type PointerEvent } from "react";
import { ARROW_LENGTH, ARROW_WIDTH, arrowPath } from "@/lib/arrow-shape";
import { seaDetail } from "@/lib/sea-text";
import { FORECAST_GUIDANCE, SEA_SURFACE_NOTE } from "@/lib/safety-copy";
import { compassWord, confidenceOpacity, onCompass, webPinOpacity, routeArrowBearing, routeWay } from "@/lib/nowcast-glance";
import type { BearingSource, Confidence, Direction, ForecastRoute, HourForecast, SeaBand, SeaStateHour, Strength } from "@/lib/types";

const STRENGTH_LABEL: Record<Strength, string> = {
  slack: "Slack",
  mild: "Mild",
  strong: "Strong",
  too_strong: "Very strong",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const RANGE_TRACK = "h-11 w-full min-w-0 cursor-pointer appearance-none rounded-full bg-transparent bg-[linear-gradient(transparent_20px,color-mix(in_srgb,var(--foam)_22%,transparent)_20px,color-mix(in_srgb,var(--foam)_22%,transparent)_24px,transparent_24px)]";
const RANGE_FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-incoming disabled:cursor-default";
const RANGE_THUMB = "[&::-moz-range-thumb]:h-7 [&::-moz-range-thumb]:w-7 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:shadow-[0_0_14px_currentColor] [&::-moz-range-thumb]:border-[3px] [&::-moz-range-thumb]:border-ink [&::-moz-range-thumb]:bg-current [&::-moz-range-track]:bg-transparent [&::-webkit-slider-thumb]:h-7 [&::-webkit-slider-thumb]:w-7 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:shadow-[0_0_14px_currentColor] [&::-webkit-slider-thumb]:border-[3px] [&::-webkit-slider-thumb]:border-ink [&::-webkit-slider-thumb]:bg-current";

export function HourSlider({
  hours,
  unavailable,
  inwardBearingDeg,
  outgoingBearingDeg = null,
  forecastRoute,
  alongHeadingDeg = null,
  bearingSource = null,
  unseeded = false,
  notice,
  siteNote = null,
  fetchedAt = null,
  stale = false,
  maldivesWall,
  initialIndex,
  seaState = null,
  seaStale = false,
}: {
  hours: HourForecast[];
  unavailable: boolean;
  inwardBearingDeg: number | null;
  /** The outgoing arrow's heading at a curved channel; null when outgoing is opposite incoming. */
  outgoingBearingDeg?: number | null;
  /** Which model made the hours. Every route but "channel" reads as compass points. */
  forecastRoute: ForecastRoute;
  /** Set on every route but "channel": the heading "incoming" means there. */
  alongHeadingDeg?: number | null;
  /** Where the bearing came from. The fallback heuristic gets an estimate note. */
  bearingSource?: BearingSource | null;
  /** True for an app-added pin that is not in or near a seeded atoll. */
  unseeded?: boolean;
  notice: string;
  /** How far to trust the forecast at this kind of site, e.g. inside the lagoon. */
  siteNote?: string | null;
  fetchedAt?: { wall: string; iso: string } | null;
  /** True when these hours are the last cached series. */
  stale?: boolean;
  maldivesWall: string;
  initialIndex: number;
  /** Sea state by hour. Empty when it is unavailable; null when the site has none. */
  seaState?: SeaStateHour[] | null;
  /** True when the sea state comes from an old cached wave series. */
  seaStale?: boolean;
}) {
  useHourRefresh(maldivesWall);
  // The picked hour by its time, not its place: the list moves on when the page loads the next hours. Null follows now.
  const [picked, setPicked] = useState<string | null>(null);
  const found = picked == null ? -1 : hours.findIndex((hour) => hour.time === picked);
  const index = found < 0 ? initialIndex : found;
  const setIndex = (next: number) => setPicked(next === initialIndex ? null : (hours[next]?.time ?? null));
  // Built once per series, not on every slider move.
  const seaByTime = useMemo(() => new Map((seaState ?? []).map((sea) => [sea.time, sea])), [seaState]);
  const levels = useMemo(() => hours.map((hour) => hour.levelM), [hours]);
  const tideTurnList = useMemo(() => tideTurns(levels), [levels]);
  const spans = useMemo(() => daySpans(hours), [hours]);

  if (unavailable || hours.length === 0) {
    return (
      <section aria-labelledby="forecast-heading" className="rise-in tideline-card surface px-5 pt-10 pb-5 sm:px-6 sm:pb-6">
        <TideLine />
        <h2 id="forecast-heading" className="text-sm font-medium text-foam/80">
          Forecast
        </h2>
        <p role="status" className="mt-2 text-xl font-semibold text-foam">
          The forecast is unavailable.
        </p>
        {unseeded ? (
          <p className="mt-3 copy">
            This spot is not in a seeded atoll yet, so there is no forecast. Reports and ratings still work.
          </p>
        ) : null}
        {siteNote ? <p className="mt-3 copy">{siteNote}</p> : null}
        <p className="mt-3 copy">{notice}</p>
      </section>
    );
  }

  const selected = clampHourIndex(index, hours.length);
  const hour = hours[selected];
  const today = maldivesWall.slice(0, 10);
  const nowIndex = clampHourIndex(initialIndex, hours.length);
  const bearing =
    inwardBearingDeg == null
      ? null
      : routeArrowBearing(forecastRoute, hour.direction, inwardBearingDeg, alongHeadingDeg, outgoingBearingDeg);
  const wordFor = (direction: Direction) => capitalized(routeWay(forecastRoute, direction, alongHeadingDeg).way);
  const compass = onCompass(forecastRoute, alongHeadingDeg);
  const tone = compass ? "text-foam" : directionTone(hour.direction);
  // The same gentle fade as the map pins.
  const quiet = webPinOpacity(hour.confidence);
  const way = wordFor(hour.direction);
  const change = nextFlowChange(hours, selected);
  const flowNext = flowNextText(change, hours, selected, today, wordFor);
  const sea = seaByTime.get(hour.time) ?? null;
  const day = spans.find((span) => selected <= span.end) ?? spans[spans.length - 1];

  return (
    <section aria-labelledby="forecast-heading" className="rise-in tideline-card surface px-5 pt-10 pb-5 sm:px-6 sm:pb-6">
      <TideLine />
      <h2 id="forecast-heading" className="sr-only">
        Forecast hour
      </h2>
      <div className="flex min-w-0 items-center gap-4">
        {bearing == null ? null : (
          <Dial bearing={bearing} strength={hour.strength} tone={tone} quiet={quiet} estimate={bearingSource === "fallback"} label={`${way} arrow, ${Math.round(bearing)} degrees clockwise from north`} />
        )}
        <div className="min-w-0">
          <p className="text-sm font-medium tabular-nums text-foam/75">{hourWhen(hour.time, today)}</p>
          <p className={`text-3xl font-semibold tracking-tight break-words min-[400px]:text-4xl sm:text-6xl ${tone}`}>
            {way}
          </p>
          {bearing != null && !compass ? (
            <p className="copy">
              {hour.direction === "incoming" ? "Into the atoll" : "Out of the atoll"}, toward{"\u00a0"}
              {compassWord(bearing)}
            </p>
          ) : null}
          <p className={`mt-0.5 text-lg font-medium sm:text-xl ${strengthTone(hour.strength)}`}>{STRENGTH_LABEL[hour.strength]}</p>
          <ConfidenceMeter confidence={hour.confidence} />
        </div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <TideCell levels={levels} turns={tideTurnList} selected={selected} hours={hours} today={today} />
        <div className="min-w-0 rounded-2xl bg-ink/40 px-3 py-2.5 ring-1 ring-foam/10">
          <p className="eyebrow !text-foam/70">Flow next</p>
          <p className={`mt-0.5 text-sm leading-5 font-semibold ${change == null ? "text-foam" : flowTone(hours[change], compass)}`}>
            {flowNext.title}
          </p>
          <p className="meta">{flowNext.when}</p>
        </div>
      </div>
      <DayTurns hours={hours} selected={selected} today={today} compass={compass} wordFor={wordFor} onPick={setIndex} />
      {seaState == null ? null : <SeaLine sea={sea} stale={seaStale} />}
      {bearing != null && bearingSource === "fallback" ? (
        <p className="mt-3 meta">
          The arrow heading is an estimate. This pin has no measured channel bearing.
        </p>
      ) : null}

      <div className="mt-6">
        {/* The picked hour, right over the chart and slider, so scrubbing shows the answer without scrolling up. */}
        <p aria-hidden="true" className="mb-2 flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm tabular-nums">
          <span className="font-medium text-foam/80">{hourWhen(hour.time, today)}</span>
          <span className={`font-semibold ${tone}`}>{way}</span>
          <span className={`font-medium ${strengthTone(hour.strength)}`}>{STRENGTH_LABEL[hour.strength]}</span>
        </p>
        <DayPicker hours={hours} spans={spans} selected={selected} nowIndex={nowIndex} today={today} onPick={setIndex} />
        <FlowLegend up={wordFor("incoming")} down={wordFor("outgoing")} compass={compass} />
        <DayStrip hours={hours} levels={levels} day={day} selected={selected} nowIndex={nowIndex} compass={compass} onPick={setIndex} />
        <label className="block min-w-0" htmlFor="forecast-hour">
          <span className="sr-only">Forecast hour</span>
          <input
            id="forecast-hour"
            type="range"
            min={day.start}
            max={day.end}
            step={1}
            value={selected}
            disabled={day.end === day.start}
            onChange={(event) => setIndex(Number(event.target.value))}
            onKeyDown={(event) => {
              const next = hourPastDay(event, selected, day, hours.length);
              if (next == null) return;
              event.preventDefault();
              setIndex(next);
            }}
            aria-valuemin={day.start}
            aria-valuemax={day.end}
            aria-valuenow={selected}
            aria-valuetext={hourValueText(hour, today, wordFor(hour.direction))}
            className={`${RANGE_TRACK} ${RANGE_FOCUS} ${tone} ${RANGE_THUMB}`}
          />
        </label>
      </div>
      <div className="mt-2 flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="meta">
          {stale ? "This series is old." : null}
          {stale && fetchedAt ? " " : null}
          {fetchedAt ? (
            <>
              Fetched <time dateTime={fetchedAt.iso}>{fetchedCaption(fetchedAt.wall)}</time> Maldives
            </>
          ) : null}
        </p>
        {selected === nowIndex ? null : (
          <button
            type="button"
            onClick={() => setIndex(nowIndex)}
            className="button-quiet px-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming"
          >
            Back to now
          </button>
        )}
      </div>
      <p className="mt-4 flex items-start gap-2 border-t border-foam/10 pt-3 meta">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" className="mt-0.5 shrink-0 text-outgoing" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6z" />
          <path d="M9 12l2 2 4-4" />
        </svg>
        <span>{FORECAST_GUIDANCE}</span>
      </p>
      {/* Folded so a phone shows the week without scrolling past the method; the confidence above still says how sure. */}
      {siteNote ? <p className="mt-3 copy">{siteNote}</p> : null}
      <details className="group mt-3 copy">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 font-medium text-foam focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming [&::-webkit-details-marker]:hidden">
          <span
            aria-hidden="true"
            className="inline-block h-2 w-2 rotate-45 border-t-2 border-r-2 border-current transition-transform group-open:rotate-135"
          />
          How this forecast works
        </summary>
        <p className="mt-1">{notice}</p>
      </details>
    </section>
  );
}

export const SEA_LABEL: Record<SeaBand, string> = {
  calm: "Calm",
  moderate: "Moderate",
  choppy: "Choppy",
  rough: "Rough",
};

/** "Sea surface: choppy · 1.2 m swell from SW, 11 s · 0.4 m wind chop", and the swell-against-current warning. */
function SeaLine({ sea, stale }: { sea: SeaStateHour | null; stale: boolean }) {
  if (sea == null) {
    return <p className="mt-3 copy">The sea surface forecast is unavailable for this hour.</p>;
  }
  return (
    <div className="mt-3 text-sm leading-6">
      <p className="text-foam/90">
        <span className="font-medium text-foam">Sea surface: </span>
        <span className={sea.band === "rough" ? "font-semibold text-[var(--stop-text)]" : sea.band === "choppy" ? "font-semibold text-outgoing" : "text-foam"}>
          {SEA_LABEL[sea.band].toLowerCase()}
        </span>
        <span className="text-foam/80"> · {seaDetail(sea)}</span>
        {stale ? <span className="text-foam/80"> (old wave or wind data)</span> : null}
      </p>
      {/* Right under the current, so choppy water up top is not read as the current at depth, nor calm water as slack. */}
      <p className="meta">{SEA_SURFACE_NOTE}</p>
      {sea.againstCurrent ? (
        <p className="font-medium text-[var(--stop-text)]">Swell runs into the outgoing current here: expect steep, breaking waves at the channel mouth.</p>
      ) : null}
    </div>
  );
}

/** A smooth line through the points (Catmull-Rom turned into cubic Béziers), so the hours read as water. */
export function smoothPath(points: readonly (readonly [number, number])[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M${points[0][0]},${points[0][1]}`;
  let d = `M${points[0][0]},${points[0][1]}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(i - 1, 0)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(i + 2, points.length - 1)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C${round2(c1x)},${round2(c1y)} ${round2(c2x)},${round2(c2y)} ${p2[0]},${round2(p2[1])}`;
  }
  return d;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** A high or low of the residual tide at hour `index`. */
export type TideTurn = { index: number; high: boolean };

/**
 * Every high and low in the levels: an hour higher (lower) than the hour before and not lower (higher) than the hour
 * after. A flat top counts once, at its first hour; the first and last hours never count. As the Android app's
 * SiteOutlook.tideTurns: change both together.
 */
export function tideTurns(levels: readonly number[]): TideTurn[] {
  const turns: TideTurn[] = [];
  for (let i = 1; i < levels.length - 1; i += 1) {
    const [before, here, after] = [levels[i - 1], levels[i], levels[i + 1]];
    if (here > before && here >= after) turns.push({ index: i, high: true });
    else if (here < before && here <= after) turns.push({ index: i, high: false });
  }
  return turns;
}

/** Rising or falling at hour `index`, by the hour before it (the first hour by the one after); null on a dead level. */
export function tideTrend(levels: readonly number[], index: number): "rising" | "falling" | null {
  if (levels.length < 2 || index < 0 || index >= levels.length) return null;
  const [a, b] = index === 0 ? [levels[0], levels[1]] : [levels[index - 1], levels[index]];
  if (b > a) return "rising";
  if (b < a) return "falling";
  return null;
}

/** Tide at the picked hour: rising or falling, and the next high or low. The tide is the sea level, not the current. */
function TideCell({
  levels,
  turns,
  selected,
  hours,
  today,
}: {
  levels: readonly number[];
  turns: readonly TideTurn[];
  selected: number;
  hours: readonly HourForecast[];
  today: string;
}) {
  const trend = tideTrend(levels, selected);
  const next = turns.find((turn) => turn.index > selected) ?? null;
  return (
    <div className="min-w-0 rounded-2xl bg-ink/40 px-3 py-2.5 ring-1 ring-foam/10">
      <p className="eyebrow !text-tide">Tide</p>
      <p className="mt-0.5 flex items-center gap-1 text-sm leading-5 font-medium text-foam">
        {trend === "rising" ? "Rising" : trend === "falling" ? "Falling" : "Steady"}
        {trend == null ? null : (
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" className="text-tide" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            {trend === "rising" ? <path d="M7 17L17 7M9 7h8v8" /> : <path d="M7 7l10 10M17 9v8H9" />}
          </svg>
        )}
      </p>
      <p className="meta">
        {next ? `${next.high ? "High" : "Low"} ${turnWhen(hours[next.index].time, today)}` : "No high or low left this week"}
      </p>
    </div>
  );
}

/** One, two or three bars lit for low, medium and high confidence, as in the Android app. */
function ConfidenceMeter({ confidence }: { confidence: Confidence }) {
  const lit = confidence === "low" ? 1 : confidence === "medium" ? 2 : 3;
  return (
    <p className="meta mt-1.5 flex items-center gap-1">
      {[0, 1, 2].map((bar) => (
        <span key={bar} aria-hidden="true" className={`h-1.5 w-4 rounded-full ${bar < lit ? "bg-foam" : "bg-foam/20"}`} />
      ))}
      <span className="ml-1.5">{confidence.charAt(0).toUpperCase() + confidence.slice(1)} confidence</span>
    </p>
  );
}

/** The heading to turn to from `from` so the arrow takes the short way round (at most 180 degrees). */
export function shortTurnTarget(from: number, to: number): number {
  return from + ((((to - from) % 360) + 540) % 360) - 180;
}

/**
 * The compass: a ring of degree ticks with the cardinal points, a glow in the flow's colour, and the arrow, which swings
 * the short way round to each new hour's heading (straight there under reduced motion).
 */
function Dial({
  bearing,
  strength,
  tone,
  quiet,
  estimate,
  label,
}: {
  bearing: number;
  strength: Strength;
  tone: string;
  quiet: number;
  estimate: boolean;
  label: string;
}) {
  // The arrow's running angle, kept past 360 so a turn from 350 to 10 degrees goes forward 20, not back 340.
  const [turn, setTurn] = useState({ bearing, angle: bearing });
  if (turn.bearing !== bearing) setTurn({ bearing, angle: shortTurnTarget(turn.angle, bearing) });
  return (
    <div className={`dial relative grid size-28 shrink-0 place-items-center rounded-full sm:size-32 ${tone}`}>
      <svg viewBox="0 0 100 100" aria-hidden="true" className="absolute inset-0 size-full">
        <circle cx={50} cy={50} r={48} fill="none" stroke="var(--foam)" strokeOpacity={0.14} />
        {Array.from({ length: 72 }, (_, tick) => {
          const major = tick % 18 === 0;
          const mid = tick % 6 === 0;
          const length = major ? 6 : mid ? 4 : 2;
          return (
            <line
              key={tick}
              x1={50}
              x2={50}
              y1={3}
              y2={3 + length}
              transform={`rotate(${tick * 5} 50 50)`}
              stroke={tick === 0 ? "currentColor" : "var(--foam)"}
              strokeOpacity={tick === 0 ? 1 : major ? 0.6 : mid ? 0.35 : 0.18}
              strokeWidth={major ? 1.4 : 0.8}
              strokeLinecap="round"
            />
          );
        })}
        {(
          [
            ["N", 50, 17.5],
            ["E", 83, 51.5],
            ["S", 50, 85.5],
            ["W", 17, 51.5],
          ] as const
        ).map(([letter, x, y]) => (
          <text
            key={letter}
            x={x}
            y={y}
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize={8}
            fontWeight={letter === "N" ? 700 : 500}
            fill="var(--foam)"
            fillOpacity={letter === "N" ? 0.95 : 0.55}
          >
            {letter}
          </text>
        ))}
      </svg>
      <svg
        viewBox={dialViewBox(strength)}
        className="dial-arrow relative h-16 w-16 sm:h-20 sm:w-20"
        style={{ transform: `rotate(${turn.angle}deg)`, opacity: quiet }}
        role="img"
        aria-label={label}
      >
        {estimate ? (
          <path
            d={arrowPath(ARROW_LENGTH[strength])}
            fill="currentColor"
            fillOpacity={0.22}
            stroke="currentColor"
            strokeWidth={1}
            strokeLinejoin="round"
          />
        ) : (
          <path d={arrowPath(ARROW_LENGTH[strength])} fill="currentColor" />
        )}
      </svg>
    </div>
  );
}

/** W7: after the empty/unavailable branch, keep the slider index inside the hours. */
export function clampHourIndex(index: number, hourCount: number): number {
  return Math.max(0, Math.min(index, hourCount - 1));
}

/**
 * The first hour after `from` whose flow reads differently: another strength or another way (the colour follows from
 * the two). Null when the series ends first. As the Android app's SiteOutlook.nextFlowChange: change both together.
 */
export function nextFlowChange(hours: readonly HourForecast[], from: number): number | null {
  const start = hours[from];
  if (start == null) return null;
  for (let index = from + 1; index < hours.length; index += 1) {
    if (hours[index].direction !== start.direction || hours[index].strength !== start.strength) return index;
  }
  return null;
}

/** The hours on the picked day where the water turns: each is the first hour running the new way. */
export function dayTurns(hours: readonly HourForecast[], selected: number): number[] {
  const date = hours[selected]?.time.slice(0, 10);
  if (date == null) return [];
  const turns: number[] = [];
  for (let index = 1; index < hours.length; index += 1) {
    if (hours[index].time.slice(0, 10) !== date) continue;
    // Only between hours one apart: across a gap in the series the turn's hour is unknown, so no chip claims one.
    if (hoursBetween(hours[index - 1].time, hours[index].time) !== 1) continue;
    if (hours[index].direction !== hours[index - 1].direction) turns.push(index);
  }
  return turns;
}

/** "Turns today": a chip per turn of the picked day; a tap moves the slider there. */
function DayTurns({
  hours,
  selected,
  today,
  compass,
  wordFor,
  onPick,
}: {
  hours: readonly HourForecast[];
  selected: number;
  today: string;
  compass: boolean;
  wordFor: (direction: Direction) => string;
  onPick: (index: number) => void;
}) {
  const turns = dayTurns(hours, selected);
  const date = hours[selected].time.slice(0, 10);
  // The week's first and last days are partly outside the series: no turn there says nothing about the rest of the day.
  const partDay = hours.filter((item) => item.time.slice(0, 10) === date).length < 24;
  const day = date === today ? "today" : `on ${shortDayName(date, today)}`;
  return (
    <div className="mt-3">
      <p className="eyebrow !text-foam/70">Turns {day}</p>
      {turns.length === 0 ? (
        <p className="meta mt-1">
          {partDay ? "No turn in the hours the forecast covers this day." : "No turn this day: it runs one way throughout."}
        </p>
      ) : (
        <ul className="mt-1.5 flex flex-wrap gap-1.5">
          {turns.map((index) => (
            <li key={hours[index].time}>
              <button
                type="button"
                onClick={() => onPick(index)}
                aria-current={index === selected ? "true" : undefined}
                className={`min-h-11 rounded-full px-3 text-sm tabular-nums ring-1 ring-foam/15 hover:bg-foam/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming ${index === selected ? "bg-foam/15" : "bg-ink/40"}`}
              >
                <span className="text-foam/85">{clock(hours[index].time)}</span>{" "}
                <span className={`font-semibold ${flowTone(hours[index], compass)}`}>{wordFor(hours[index].direction)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The "Flow next" cell: the new strength, with the way only when it turns ("Strong", "Mild, outgoing", "Slack, running
 * SW"), and when ("at 20:00 · in 6 h", "Wed 7 at 02:00 · in 14 h"); "Holds" to the end when nothing changes.
 */
export function flowNextText(
  change: number | null,
  hours: readonly HourForecast[],
  from: number,
  today: string,
  wordFor: (direction: Direction) => string,
): { title: string; when: string } {
  if (change == null) return { title: "Holds", when: "to the end of the forecast" };
  const at = hours[change];
  const turns = hours[from] != null && at.direction !== hours[from].direction;
  const word = wordFor(at.direction);
  const title = STRENGTH_LABEL[at.strength] + (turns ? `, ${word.charAt(0).toLowerCase()}${word.slice(1)}` : "");
  const ahead = hoursBetween(hours[from]?.time ?? at.time, at.time) ?? change - from;
  return { title, when: `${turnWhen(at.time, today)} · in ${ahead} h` };
}

/** Whole hours from one wall-clock hour to another; the series can skip hours, so its index gap is not the time. */
function hoursBetween(from: string, to: string): number | null {
  const ms = (time: string) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(time);
    return match ? Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5]) : null;
  };
  const [a, b] = [ms(from), ms(to)];
  return a == null || b == null ? null : Math.round((b - a) / 3_600_000);
}

/** Up-to-strength share of the strip's half height. Slack still shows a sliver so its hour reads. */
export const STRIP_HEIGHT: Record<Strength, number> = { slack: 0.1, mild: 0.38, strong: 0.68, too_strong: 1 };

function FlowLegend({ up, down, compass }: { up: string; down: string; compass: boolean }) {
  // Up and down say the way: at a wall or in a lagoon both ways are foam, so the triangles are all that tell them apart.
  return (
    <p className="mb-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foam/80">
      <span className="inline-flex items-center gap-1">
        <span aria-hidden="true" className={compass ? "text-foam" : "text-incoming"}>
          ▲
        </span>
        {up}
      </span>
      <span className="inline-flex items-center gap-1">
        <span aria-hidden="true" className={compass ? "text-foam" : "text-outgoing"}>
          ▼
        </span>
        {down}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="inline-block size-2 rounded-full bg-stop" />
        Very strong
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="inline-block h-0.5 w-3.5 rounded-full bg-tide" />
        Tide
      </span>
      <span className="text-foam/65">Taller is stronger, fainter is less sure</span>
    </p>
  );
}

/** One day of the series: its date and its first and last hour's place in the list. */
type DaySpan = { date: string; start: number; end: number };

/** The index of the day's hour nearest to `hour`: the week's first and last days, or a gap, can lack the hour itself. */
export function hourInDay(hours: readonly HourForecast[], span: DaySpan, hour: number): number {
  let best = span.start;
  for (let index = span.start; index <= span.end; index += 1) {
    if (Math.abs(hourOfDay(hours[index].time) - hour) < Math.abs(hourOfDay(hours[best].time) - hour)) best = index;
  }
  return best;
}

/**
 * The hour a day button opens: now for today, else the hour of day already picked, so mornings compare. In the last
 * half hour before midnight the nearest forecast hour, "now", is tomorrow's first, so today opens on its own last hour.
 */
export function dayOpensOn(hours: readonly HourForecast[], span: DaySpan, today: string, nowIndex: number, selected: number): number {
  if (span.date === today) return Math.max(span.start, Math.min(nowIndex, span.end));
  return hourInDay(hours, span, hourOfDay(hours[selected].time));
}

type KeyPress = { key: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean };

/**
 * An arrow key at the edge of the slider's day goes on into the next or previous one. Null leaves the key alone: the
 * slider's own inside the day, and the browser's with a modifier (Alt+Left goes back a page).
 */
export function hourPastDay(press: KeyPress, selected: number, day: DaySpan, hourCount: number): number | null {
  if (press.altKey || press.ctrlKey || press.metaKey) return null;
  const { key } = press;
  if ((key === "ArrowRight" || key === "ArrowUp") && selected === day.end && selected + 1 < hourCount) return selected + 1;
  if ((key === "ArrowLeft" || key === "ArrowDown") && selected === day.start && selected > 0) return selected - 1;
  return null;
}

/** The hour of day (0 to 23) of a wall time. */
function hourOfDay(time: string): number {
  return Number(time.slice(11, 13)) || 0;
}

/** The week's days as buttons. */
function DayPicker({
  hours,
  spans,
  selected,
  nowIndex,
  today,
  onPick,
}: {
  hours: readonly HourForecast[];
  spans: readonly DaySpan[];
  selected: number;
  nowIndex: number;
  today: string;
  onPick: (index: number) => void;
}) {
  return (
    <div role="group" aria-label="Forecast day" className="mb-3 flex">
      {spans.map((span) => {
        const on = selected >= span.start && selected <= span.end;
        return (
          <button
            key={span.date}
            type="button"
            aria-pressed={on}
            // The week's first and last days share a weekday, and a phone shows no date beside it.
            aria-label={shortDayName(span.date, today)}
            onClick={() => onPick(dayOpensOn(hours, span, today, nowIndex, selected))}
            className={`min-h-11 min-w-0 flex-1 rounded-full text-xs whitespace-nowrap focus-visible:outline-2 focus-visible:outline-incoming ${on ? "bg-foam/15 font-semibold text-foam ring-1 ring-foam/15" : "text-foam/80 hover:bg-foam/10"}`}
          >
            <DayTick date={span.date} today={today} />
          </button>
        );
      })}
    </div>
  );
}

/**
 * The picked day's current and tide: the flow swells up for incoming (or the reef heading) and down for outgoing, as
 * tall as it is strong and as solid as it is sure, with the tide's line over it. It is inset by half the slider thumb,
 * so each hour sits over the thumb's spot for it.
 */
function DayStrip({
  hours: week,
  levels: weekLevels,
  day,
  selected: picked,
  nowIndex,
  compass,
  onPick,
}: {
  hours: readonly HourForecast[];
  levels: readonly number[];
  day: DaySpan;
  selected: number;
  nowIndex: number;
  compass: boolean;
  onPick: (index: number) => void;
}) {
  const hours = week.slice(day.start, day.end + 1);
  const levels = weekLevels.slice(day.start, day.end + 1);
  const selected = picked - day.start;
  const now = nowIndex - day.start;
  const last = Math.max(hours.length - 1, 1);
  const showsNow = now >= 0 && now < hours.length;
  // How much of the day is behind us: none of a coming day, all of a past one.
  const past = Math.min(now > 0 ? now + 0.5 : 0, last + 1);
  // Labels every six hours; closer together on the week's short first and last days.
  const every = hours.length > 12 ? 6 : hours.length > 6 ? 3 : 1;
  const at = (index: number) => `${(index / last) * 100}%`;
  const id = useId();
  const flowId = `flow-${id}`;
  const depthId = `depth-${id}`;
  // Against the whole week, so a neap day's tide reads smaller than a spring day's.
  const maxLevel = Math.max(0.05, ...weekLevels.map((level) => Math.abs(level)));
  const tideY = (index: number) => 50 - (levels[index] / maxLevel) * 36;
  const flowPoints = hours.map((hour, index): [number, number] => [index, 50 - (hour.direction === "incoming" ? 1 : -1) * STRIP_HEIGHT[hour.strength] * 46]);
  const flowLine = smoothPath(flowPoints);
  const tideLine = smoothPath(levels.map((_, index): [number, number] => [index, tideY(index)]));
  const pick = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    const share = (event.clientX - box.left) / box.width;
    onPick(day.start + clampHourIndex(Math.round(share * last), hours.length));
  };

  return (
    <div className="mx-[14px]" aria-hidden="true">
      <div className="relative h-5 text-[10px] font-medium text-foam/80">
        {showsNow ? (
          <span className="absolute bottom-0 -translate-x-1/2 whitespace-nowrap" style={{ left: at(now) }}>
            Now
          </span>
        ) : null}
      </div>
      <div
        className="relative h-28 cursor-pointer touch-pan-y sm:h-32"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          pick(event);
        }}
        onPointerMove={(event) => {
          if (event.buttons !== 0) pick(event);
        }}
        onPointerUp={releasePointer}
        onPointerCancel={releasePointer}
      >
        <svg viewBox={`0 0 ${last} 100`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
          <defs>
            {/* One band of colour per hour along the day: the way's colour, very strong in red, faded by confidence. */}
            <linearGradient id={flowId} gradientUnits="userSpaceOnUse" x1={-0.5} x2={last + 0.5} y1={0} y2={0}>
              {hours.flatMap((hour, index) => {
                const color = stripColor(hour, compass);
                const opacity = confidenceOpacity(hour.confidence);
                const width = last + 1;
                return [
                  <stop key={`${hour.time}-a`} offset={index / width} stopColor={color} stopOpacity={opacity} />,
                  <stop key={`${hour.time}-b`} offset={(index + 1) / width} stopColor={color} stopOpacity={opacity} />,
                ];
              })}
            </linearGradient>
            {/* Brightest at the crest, fading toward the slack line, so the flow reads as a swell, not a block. */}
            {/* In the chart's own units, so the faint band sits on the slack line whatever the day's shape. */}
            <linearGradient id={depthId} gradientUnits="userSpaceOnUse" x1={0} x2={0} y1={4} y2={96}>
              <stop offset={0} stopColor="white" stopOpacity={0.95} />
              <stop offset={0.5} stopColor="white" stopOpacity={0.4} />
              <stop offset={1} stopColor="white" stopOpacity={0.95} />
            </linearGradient>
            <mask id={`${depthId}-mask`} maskUnits="userSpaceOnUse" x={-1} y={-4} width={last + 2} height={108}>
              <rect x={-1} y={-4} width={last + 2} height={108} fill={`url(#${depthId})`} />
            </mask>
          </defs>
          {hours.map((hour, index) =>
            index > 0 && hourOfDay(hour.time) % every === 0 ? (
              <line
                key={hour.time}
                x1={index}
                x2={index}
                y1={0}
                y2={100}
                stroke="var(--foam)"
                strokeOpacity={0.12}
                vectorEffect="non-scaling-stroke"
              />
            ) : null,
          )}
          <path d={`${flowLine} L${last},50 L0,50 Z`} fill={`url(#${flowId})`} mask={`url(#${depthId}-mask)`} />
          <path d={flowLine} fill="none" stroke={`url(#${flowId})`} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
          <line x1={-0.5} x2={last + 0.5} y1={50} y2={50} stroke="var(--foam)" strokeOpacity={0.25} vectorEffect="non-scaling-stroke" />
          <path d={tideLine} fill="none" stroke="var(--tide)" strokeOpacity={0.85} strokeWidth={1.5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          {past > 0 ? <rect x={-0.5} width={past} y={-4} height={108} fill="var(--ink)" fillOpacity={0.55} /> : null}
          {showsNow ? (
            <line x1={now} x2={now} y1={0} y2={100} stroke="var(--foam)" strokeOpacity={0.6} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          ) : null}
        </svg>
        <span
          className="pointer-events-none absolute -top-1 -bottom-1 w-0.5 -translate-x-1/2 rounded-full bg-foam shadow-[0_0_10px_2px_color-mix(in_srgb,var(--foam)_45%,transparent)]"
          style={{ left: at(selected) }}
        />
        <span
          className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-ink bg-tide"
          style={{ left: at(selected), top: `${tideY(selected)}%` }}
        />
      </div>
      <div className="relative mt-1 h-4 text-xs text-foam/80">
        {hours.map((hour, index) =>
          hourOfDay(hour.time) % every === 0 ? (
            <span key={hour.time} className="absolute top-0 -translate-x-1/2 tabular-nums" style={{ left: at(index) }}>
              {clock(hour.time)}
            </span>
          ) : null,
        )}
      </div>
    </div>
  );
}

/** Browsers drop the capture on pointerup anyway; releasing it here keeps a cancelled touch from holding it. */
function releasePointer(event: PointerEvent<HTMLDivElement>) {
  if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
}

/** Very strong is the stop token; otherwise in/out colours, or foam where the way is a compass heading. */
export function stripColor(hour: HourForecast, compass: boolean): string {
  if (hour.strength === "too_strong") return "var(--stop)";
  if (compass) return "var(--foam)";
  return hour.direction === "incoming" ? "var(--incoming)" : "var(--outgoing)";
}

/**
 * A square box centred on the arrow's middle, so the dial turns it about its centre. Every strength shares the
 * box size, so a stronger hour draws a longer arrow, as on the map.
 */
function dialViewBox(strength: Strength): string {
  const size = 34;
  const middle = ARROW_LENGTH[strength] / 2;
  return `${ARROW_WIDTH / 2 - size / 2} ${middle - size / 2} ${size} ${size}`;
}

/** The "Flow next" word's colour: very strong in red, else the way's colour, or foam where the way is a heading. */
function flowTone(hour: HourForecast, compass: boolean): string {
  if (hour.strength === "too_strong") return "text-[var(--stop-text)]";
  return compass ? "text-foam" : directionTone(hour.direction);
}

function directionTone(direction: Direction): string {
  return direction === "incoming" ? "text-incoming" : "text-outgoing";
}

/** Very strong uses the shared stop token. Other bands stay foam. */
function strengthTone(strength: Strength): string {
  return strength === "too_strong" ? "text-[var(--stop-text)]" : "text-foam";
}

/** "Incoming", "Outgoing" or "Running NE". */
function capitalized(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "Today · 6 Oct 20:00", or "Thu · 8 Oct 18:00" past tomorrow, so the day matches the strip's labels. */
function hourWhen(time: string, today: string): string {
  const date = time.slice(0, 10);
  const day = dayName(date, today);
  const weekday = shortDayName(date, today).split(" ")[0];
  const named = date === today || date === addUtcDay(today) || !/^\d{4}-/.test(date) ? day : `${weekday} · ${day}`;
  return `${named} ${clock(time)}`;
}

function hourValueText(hour: HourForecast, today: string, way: string): string {
  const when = hourWhen(hour.time, today);
  return `${when}, ${way.toLowerCase()}, ${STRENGTH_LABEL[hour.strength]}, ${hour.confidence} confidence`;
}

function daySpans(hours: readonly HourForecast[]): DaySpan[] {
  const spans: DaySpan[] = [];
  for (let index = 0; index < hours.length; index += 1) {
    const date = hours[index].time.slice(0, 10);
    const last = spans[spans.length - 1];
    if (last == null || last.date !== date) spans.push({ date, start: index, end: index });
    else last.end = index;
  }
  return spans;
}

function addUtcDay(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  return new Date(Date.UTC(year, monthIndex, day + 1)).toISOString().slice(0, 10);
}

function dayName(date: string, today: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const day = match ? Number(match[3]) : date;
  const month = match ? MONTHS[Number(match[2]) - 1] ?? "" : "";
  const pretty = month ? `${day} ${month}` : date;
  if (date === today) return `Today · ${pretty}`;
  if (date === addUtcDay(today)) return `Tomorrow · ${pretty}`;
  return pretty;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Thu 29" on a day button; just "Thu" on a phone, where eight dates in a row would run into each other. */
function DayTick({ date, today }: { date: string; today: string }) {
  const [weekday, day] = shortDayName(date, today).split(" ");
  return (
    <>
      {weekday}
      {day ? <span className="hidden sm:inline"> {day}</span> : null}
    </>
  );
}

/** A week of labels has to fit a phone: "Today", then "Fri 2". */
function shortDayName(date: string, today: string): string {
  if (date === today) return "Today";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  const weekday = WEEKDAYS[new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay()];
  return `${weekday} ${Number(match[3])}`;
}

/** "at 23:00" on the same day, "Wed 7 at 02:00" on another. */
function turnWhen(time: string, today: string): string {
  const date = time.slice(0, 10);
  if (date === today) return `at ${clock(time)}`;
  return `${shortDayName(date, today)} at ${clock(time)}`;
}

function fetchedCaption(wall: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(wall);
  if (!match) return wall;
  const month = MONTHS[Number(match[2]) - 1] ?? match[2];
  return `${Number(match[3])} ${month} ${match[4]}`;
}

function clock(time: string): string {
  const match = /T(\d{2}:\d{2})/.exec(time);
  return match ? match[1] : time;
}
