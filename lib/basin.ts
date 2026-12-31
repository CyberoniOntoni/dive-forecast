/**
 * An atoll's lagoon as one body of water. What comes in through all its openings, less what leaves, is what lifts it:
 *
 *   lagoon area × d(level)/dt  =  sum over the openings of  area × speed
 *
 * In each opening the level difference has to get the water moving and to pay for the head it loses:
 *
 *   L/g · d(speed)/dt  =  outside − lagoon − speed·|speed| / (2g·C²)
 *
 * with L the length of water that moves (openingLengthM) and C the opening's discharge coefficient. Without the first
 * term an opening turns up to an hour too early. The sea stands higher outside one opening than another (openingHead) by
 * the pressure of the current round the atoll, by the ocean model's mean sea level there, and by the tide reaching one
 * side before the other, and inside, the wind heaps the lagoon's water against its lee side (windSetUpM). Up to model 59 each channel ran on its own tide slope and push, graded against its own peak,
 * and nothing made the water in equal the water out: the speeds shown would have filled a lagoon by 0.6 to 8 m an hour
 * where the tide lifts it 0.17 at most. HYDRODYNAMICS_PLAN.md § 4.15 has the tests.
 *
 * The lagoon's surface slopes too: its water has to be got moving from one end to the other. So it is cut into parts of
 * about 10 km (lib/lagoon-parts.ts), each filled as above by its own openings and by its neighbours, through the
 * lagoon's cross-section between them. Its ends come out 1 to 2 cm apart at Huvadhoo, as in a flow simulation of it, and
 * 5 to 10 at Thiladhunmathi, 140 km long. With one level throughout (model 60) the sea standing higher at one end there
 * drove 650,000 m³/s down the whole lagoon, at 1.3 to 3 knots. § 4.16.
 *
 * The current's pressure is that round an ellipse of the atoll's own length, width and turn (lib/flow-round.ts). § 4.17.
 */
import { meanOfPoints } from "./atoll-ring";
import { driftWeight } from "./drift-smoothing";
import { inwardDriftMs, meanSeaLevels, parseWall, tideLevels } from "./forecast";
import { atollEllipse, pressureRoundEllipse } from "./flow-round";
import { distanceKm } from "./geometry";
import { onePart, type LagoonParts, type PartLink, type PartShare } from "./lagoon-parts";
import { KM_PER_DEG_LAT, KM_PER_DEG_LON, type RimRing } from "./rim";
import type { MarineHour } from "./types";
import type { WindHour } from "./wind";

const GRAVITY = 9.81;
/** Bed roughness of sand and coral rubble (Manning's n), as the Huvadhoo simulation has it. */
const MANNING = 0.025;
/** The mean depth, metres, of the openings DISCHARGE was fitted on: their bed friction is in it already. */
const FITTED_DEPTH_M = 20;
/**
 * The wind's pull on the water over its weight: air 1.2 kg/m³, a drag coefficient of 0.0013 (the simulation's), sea
 * water 1025 kg/m³. Times the wind squared over the lagoon's depth it is the slope the lagoon's surface takes.
 */
const WIND_PULL = (1.2 * 0.0013) / (1025 * GRAVITY);
/** A lagoon's mean depth where its atoll has none on file: the three that have run from 45 to 73 m. */
export const LAGOON_DEPTH_M = 45;
/**
 * Discharge coefficient of an opening: section-mean speed over √(2g·head). Fitted on each of the 17 west-rim openings of
 * the Huvadhoo simulation, from its own levels inside and out, it is 0.48 in the middle (r² 0.95 and up): friction,
 * the jet's contraction and the way through the reefs behind hold it well under the 0.8 of a clean gate.
 */
export const DISCHARGE = 0.5;
/**
 * Without an outline to take an ellipse from (lib/flow-round.ts), the atoll is a circle. The pressure of a current round
 * it, in velocity heads (U²/2g) of the current 15 km off, at an opening whose side
 * faces `turn` degrees off the way it runs: cos(turn) + 2·cos(2·turn). The second term is the textbook flow round a
 * cylinder (1 − 4·sin² less its constant, which moves every opening alike and so drives nothing): high where the current meets the
 * atoll, low where it runs past the sides, high again behind. The first is the wake, which does not give all of it back.
 */
const PRESSURE_ROUND = [1, 2] as const;
/**
 * The share of the ocean model's mean sea-level difference from one side of an atoll to the other that is used. Its
 * 8 km cells close most of the channels, so the monsoon current piles up more water against the chain than it can
 * where the channels let it through: across North Malé it held 11 cm in Dec 2026 where HYCOM, a second ocean model, held 7.
 */
export const MEAN_LEVEL_SHARE = 0.75;
/** Seconds between steps of the solution. */
const STEP_S = 600;
const STEPS_PER_HOUR = 3600 / STEP_S;
/** Hours the first hour's heads and tide run before it, so the week does not start from still water. */
const SPIN_UP_HOURS = 8;
/** An opening of unknown width is taken this wide for the length of water it moves, metres. */
const USUAL_WIDTH_M = 800;
/** Openings farther than this from any with a series take the mean of all of them, km (e-folding of their weights). */
const FAR_KM = 8;
const HOUR_MS = 60 * 60 * 1000;

/** Where a head is read: an opening's own sample point, or a ring point's. `pushDeg` is the way its side of the atoll faces. */
export type HeadPlace = { lat: number; lon: number; pushDeg: number; hours: readonly MarineHour[] };
/** Where the water crosses the rim: a channel or a stretch of open rim. */
export type BasinPlace = { lat: number; lon: number; pushDeg: number; widthM?: number; depthM?: number };
/** The wind over a lagoon by hour, and the middle of the lagoon. */
export type LagoonWind = { hours: readonly WindHour[]; centre: { lat: number; lon: number } };
export type BasinOpening = BasinPlace & { areaM2: number };

export type Basin = {
  /** Section-mean speed by hour through an opening here, m/s, positive in: with an opening's own size where one is right here. Empty where no head is known. */
  speedsAt(place: BasinPlace): Map<string, number>;
  /** How fast the lagoon rises, metres per hour, at each hour the basin is solved for: what comes in less what leaves. */
  riseMh: ReadonlyMap<string, number>;
};

/**
 * The length of water a level difference has to get moving through an opening, metres: the channel itself and, outside
 * either end, a stretch that grows with its width. Fitted with DISCHARGE on the same 17 openings (900 m to 5 km).
 */
export function openingLengthM(widthM = USUAL_WIDTH_M): number {
  return 800 + 1.3 * Math.min(widthM, 3000);
}

/** The pressure of the current round the atoll at a side facing `turnDeg` off the way it runs, in velocity heads. */
export function pressureRound(turnDeg: number): number {
  const turn = (turnDeg * Math.PI) / 180;
  return PRESSURE_ROUND[0] * Math.cos(turn) + PRESSURE_ROUND[1] * Math.cos(2 * turn);
}

/** One step of an opening's speed at the lagoon's level, implicit, friction taken at the speed before. */
function nextSpeed(speed: number, headM: number, { inertia, loss }: Section): number {
  return (headM + inertia * speed) / (inertia + loss * Math.abs(speed));
}
type Section = { inertia: number; loss: number };
/** The lagoon's own cross-section between two parts: the bed's friction and the weight of the water, and no jet. */
const linkSection = ({ lengthM, narrowing }: PartLink, depthM: number): Section => ({
  inertia: lengthM / GRAVITY / STEP_S,
  loss: narrowing * MANNING * MANNING * lengthM * depthM ** (-4 / 3),
});
const sectionOf = ({ widthM, depthM }: Pick<BasinPlace, "widthM" | "depthM">): Section => ({
  inertia: openingLengthM(widthM) / GRAVITY / STEP_S,
  loss: headLoss(widthM, depthM),
});

/**
 * The head an opening loses for each (m/s)² of its speed: 1/(2g·C²), and where it is shallower than those C was fitted
 * on, the bed's extra friction over its length (Manning: n²·L / depth^4/3).
 */
export function headLoss(widthM?: number, depthM = FITTED_DEPTH_M): number {
  const bed = Math.max(0, depthM ** (-4 / 3) - FITTED_DEPTH_M ** (-4 / 3));
  return 1 / (2 * GRAVITY * DISCHARGE * DISCHARGE) + MANNING * MANNING * openingLengthM(widthM) * bed;
}

/**
 * How much higher the wind holds the lagoon at a place than on average, metres: its surface slopes up downwind by the
 * wind's pull over the water's depth, about 7 mm over 30 km at 8 m/s, where some 2 cm drive a typical channel.
 */
export function windSetUpM(at: { lat: number; lon: number }, { speedMs, fromDeg }: Pick<WindHour, "speedMs" | "fromDeg">, wind: Pick<LagoonWind, "centre">, depthM = LAGOON_DEPTH_M): number {
  const slope = (WIND_PULL * speedMs * speedMs) / depthM;
  const from = (fromDeg * Math.PI) / 180;
  const eastM = (at.lon - wind.centre.lon) * KM_PER_DEG_LON * 1000;
  const northM = (at.lat - wind.centre.lat) * KM_PER_DEG_LAT * 1000;
  return -slope * (eastM * Math.sin(from) + northM * Math.cos(from));
}

type Current = { eastMs: number; northMs: number };
/** The current the atoll stands in: the mean of the points round it, 15 km off, each its 25-hour mean. */
function approachCurrent(series: readonly (readonly MarineHour[])[]): Map<string, Current> {
  const east = meanByTime(series.map((hours) => byTime(hours, inwardDriftMs(hours, 90))));
  const north = meanByTime(series.map((hours) => byTime(hours, inwardDriftMs(hours, 0))));
  return new Map([...east].flatMap(([time, eastMs]) => (north.has(time) ? [[time, { eastMs, northMs: north.get(time)! }] as const] : [])));
}

/** A place's own head over the ring's mean, by hour, metres, but for the current's pressure. */
function openingHead(place: HeadPlace, ringMean: ReadonlyMap<string, number>, ringTide: ReadonlyMap<string, number>): Map<string, number> {
  const mean = meanSeaLevels(place.hours);
  const tide = onTheHour(place.hours);
  const heads = new Map<string, number>();
  place.hours.forEach(({ time }, index) => {
    const level = mean[index];
    const across = ringMean.get(time);
    // A series' first hour has no tide on the hour: a head without it would be the edge carried() goes back from.
    const here = tide[index];
    const round = ringTide.get(time);
    if (level == null || across == null || here == null || round == null) return;
    heads.set(time, MEAN_LEVEL_SHARE * (level - across) + here - round);
  });
  return heads;
}

type Heard = { place: HeadPlace; heads: ReadonlyMap<string, number>; /** How far an hour counts, 1 while the place has a head of its own. */ share(hour: number): number };

/**
 * The places' heads with no edge inside the week: series fetched on different days start and end a day apart, and where
 * one stopped its neighbours' heads would step to a mix without it. Past its end a head goes on as over its last 25
 * hours (two tides), less what it rose over them, and before its start likewise, while it gives way over FADE_HOURS to
 * the places near it that have one. It never goes quite to nothing, so a side with no other keeps a head of its own. A
 * place with under a cycle of hours says too little to go on from, and counts only where no other has more.
 */
function carried(all: readonly { place: HeadPlace; heads: ReadonlyMap<string, number> }[], times: readonly string[]): Heard[] {
  const whole = all.filter(({ heads }) => heads.size > CYCLE_HOURS);
  if (whole.length === 0) return all.map((item) => ({ ...item, share: () => 1 }));
  return whole.map(({ place, heads }) => {
    const first = times.findIndex((time) => heads.has(time));
    const last = times.findLastIndex((time) => heads.has(time));
    const filled = new Map(heads);
    /** Goes on from the hour at `edge`, `way` 1 past the end and -1 before the start. */
    const goOn = (edge: number, way: 1 | -1) => {
      const from = heads.get(times[edge]);
      const cycleAgo = heads.get(times[edge - way * CYCLE_HOURS]);
      if (from === undefined) return;
      for (let step = 1; times[edge + way * step] !== undefined; step += 1) {
        const into = ((step - 1) % CYCLE_HOURS) + 1;
        const like = heads.get(times[edge + way * (into - CYCLE_HOURS)]);
        const off = cycleAgo === undefined || like === undefined ? 0 : like - cycleAgo - ((from - cycleAgo) * into) / CYCLE_HOURS;
        filled.set(times[edge + way * step], from + off);
      }
    };
    goOn(last, 1);
    goOn(first, -1);
    return { place, heads: filled, share: (hour) => Math.max(FAINT, 1 - Math.max(0, hour - last, first - hour) / FADE_HOURS) };
  });
}
const CYCLE_HOURS = 25;
/** As long as a lender's drift is held past its end (lib/drift-smoothing.ts DRIFT_EDGE_HOLD_HOURS). */
const FADE_HOURS = 48;
const FAINT = 1e-3;

/** The tide on the hour: tideLevels runs half an hour ahead, so the mean with the hour before. Null at the first. */
function onTheHour(hours: readonly MarineHour[]): (number | null)[] {
  const levels = tideLevels(hours);
  return levels.map((level, index) => {
    const before = index > 0 ? levels[index - 1] : null;
    return level == null || before == null ? null : (level + before) / 2;
  });
}

/** The mean over the points at each hour a third of them have, the others filled in from those (meanOfPoints). */
const meanByTime = (points: readonly ReadonlyMap<string, number>[]): Map<string, number> => meanOfPoints(points, Math.ceil(points.length / 3));

const byTime = (hours: readonly MarineHour[], values: readonly (number | null)[]): Map<string, number> =>
  new Map(hours.flatMap(({ time }, index) => (values[index] == null ? [] : [[time, values[index] as number] as const])));

/** Consecutive hours the lagoon is solved over, and each part's level over the ring's tide at the end of every step. */
type Run = { times: string[]; levels: Float64Array[] };

/**
 * Solves the lagoon through the week. `ring` is the sea round the outline (the ring points): its mean is the level heads
 * are measured from, and its mean tide is what the lagoon follows. `approach` is the sea 15 km off, whose current the
 * atoll stands in (none: the ring's own, which the atoll has slowed). `places` are where levels are read: the channels
 * and the ring points. An opening's head is the mean of those near it that face its way (driftWeight), so two channels
 * side by side run alike; the ocean model's cells say no more than that. Null when no opening has a head, or there is
 * no ring.
 */
export function solveBasin(input: {
  areaM2: number;
  /** The lagoon's parts (lib/lagoon-parts.ts), and its mean depth where known. Without them it has one level. */
  parts?: LagoonParts;
  depthM?: number;
  ring: readonly HeadPlace[];
  approach?: readonly (readonly MarineHour[])[];
  /** The atoll's outline: the current's pressure is then that round its ellipse (lib/flow-round.ts), else round a circle by the way each place faces. */
  rim?: RimRing;
  places: readonly HeadPlace[];
  openings: readonly BasinOpening[];
  /** Hours it has none for are solved without. */
  wind?: LagoonWind;
}): Basin | null {
  const { areaM2, ring, openings, depthM = LAGOON_DEPTH_M } = input;
  if (ring.length === 0 || openings.length === 0) return null;
  const ringMean = meanByTime(ring.map(({ hours }) => byTime(hours, meanSeaLevels(hours))));
  const ringTide = meanByTime(ring.map(({ hours }) => byTime(hours, onTheHour(hours))));
  const current = approachCurrent(input.approach?.length ? input.approach : ring.map(({ hours }) => hours));
  const heard = input.places.map((place) => ({ place, heads: openingHead(place, ringMean, ringTide) })).filter(({ heads }) => heads.size > 0);
  const times = [...ringTide.keys()].filter((time) => current.has(time) && heard.some(({ heads }) => heads.has(time))).sort();
  const known = carried(heard, times);
  if (times.length === 0) return null;

  const ellipse = input.rim ? atollEllipse(input.rim) : null;
  // By place and hour: every opening reads it again at each place near it.
  const pressures = known.map(({ place }) =>
    times.map((time) => {
      const { eastMs, northMs } = current.get(time)!;
      const heads = ellipse ? pressureRoundEllipse(ellipse, place, eastMs, northMs) : pressureRound(place.pushDeg - (Math.atan2(eastMs, northMs) * 180) / Math.PI);
      return (heads * (eastMs * eastMs + northMs * northMs)) / (2 * GRAVITY);
    }),
  );

  const windAt = new Map(input.wind?.hours.map((hour) => [hour.time, hour]));
  const headsAt = (at: BasinPlace): Map<string, number> => {
    const near = known.map(({ place }) => driftWeight(distanceKm(place, at), place.pushDeg - at.pushDeg));
    const far = known.map(({ place }) => Math.exp(-distanceKm(place, at) / FAR_KM));
    const heads = new Map<string, number>();
    times.forEach((time, hour) => {
      const blend = (weights: readonly number[]) => {
        let sum = 0;
        let total = 0;
        known.forEach(({ heads: own, share }, index) => {
          const value = weights[index] > 0 ? own.get(time) : undefined;
          if (value === undefined) return;
          // The pressure where it is felt, so that neighbours share it as they share the level.
          const weight = weights[index] * share(hour);
          sum += weight * (value + pressures[index][hour]);
          total += weight;
        });
        return total > 0 ? sum / total : null;
      };
      const blowing = windAt.get(time);
      heads.set(time, (blend(near) ?? blend(far)!) - (blowing ? windSetUpM(at, blowing, input.wind!, depthM) : 0));
    });
    return heads;
  };

  const parts = input.parts ?? onePart(areaM2);
  const links = parts.links.map((link) => ({ areaM2: link.widthM * depthM, section: linkSection(link, depthM) }));
  const riseMh = new Map<string, number>();
  const drives = openings.map((opening) => ({ areaM2: opening.areaM2, section: sectionOf(opening), heads: headsAt(opening), shares: parts.shareAt(opening) }));
  const runs = consecutive(times).map((hours): Run => {
    const kept: number[][] = parts.areasM2.map(() => []);
    const speeds = drives.map(() => 0);
    const along = links.map(() => 0);
    let levels = parts.areasM2.map(() => 0);
    stepThrough(hours, (time, next, share, record) => {
      // Levels over the ring's tide: the lagoon falls behind by what the tide rises.
      const tideRise = (ringTide.get(next)! - ringTide.get(time)!) / STEPS_PER_HOUR;
      // One row a part: what it gains is what comes in through its openings and from its neighbours, all at the new levels.
      const own = parts.areasM2.map((area) => area / STEP_S);
      const beside = links.map(() => 0);
      const right = levels.map((level, part) => (level - tideRise) * own[part]);
      const heads = drives.map(({ heads: byHour }) => between(byHour.get(time)!, byHour.get(next)!, share));
      drives.forEach(({ areaM2: size, section: { inertia, loss }, shares }, index) => {
        const give = size / (inertia + loss * Math.abs(speeds[index]));
        const through = give * (heads[index] + inertia * speeds[index]);
        for (const { part, share: mine } of shares) {
          right[part] += mine * through;
          own[part] += mine * mine * give;
        }
        if (shares.length > 1) beside[shares[0].part] += shares[0].share * shares[1].share * give;
      });
      links.forEach(({ areaM2: size, section: { inertia, loss } }, index) => {
        const give = size / (inertia + loss * Math.abs(along[index]));
        const through = give * inertia * along[index];
        right[index] -= through;
        right[index + 1] += through;
        own[index] += give;
        own[index + 1] += give;
        beside[index] -= give;
      });
      levels = solveRow(own, beside, right);
      drives.forEach(({ section, shares }, index) => {
        speeds[index] = nextSpeed(speeds[index], heads[index] - levelOf(shares, (part) => levels[part]), section);
      });
      links.forEach(({ section }, index) => {
        along[index] = nextSpeed(along[index], levels[index] - levels[index + 1], section);
      });
      levels.forEach((level, part) => kept[part].push(level));
      if (record) riseMh.set(record, (drives.reduce((sum, { areaM2: size }, index) => sum + size * speeds[index], 0) * 3600) / areaM2);
    });
    return { times: hours, levels: kept.map((steps) => Float64Array.from(steps)) };
  });

  return {
    riseMh,
    speedsAt: (place) => {
      const heads = headsAt(place);
      const section = sectionOf(openings.find((opening) => opening.lat === place.lat && opening.lon === place.lon) ?? place);
      const shares = parts.shareAt(place);
      const speeds = new Map<string, number>();
      for (const { times: hours, levels } of runs) {
        let speed = 0;
        let step = 0;
        stepThrough(hours, (time, next, share, record) => {
          speed = nextSpeed(speed, between(heads.get(time)!, heads.get(next)!, share) - levelOf(shares, (part) => levels[part][step]), section);
          step += 1;
          if (record) speeds.set(record, speed);
        });
      }
      return speeds;
    },
  };
}

/** The lagoon's level at a place between two parts' middles. */
const levelOf = (shares: PartShare, level: (part: number) => number): number => shares.reduce((sum, { part, share }) => sum + share * level(part), 0);

/** Solves a symmetric system whose rows only touch the rows beside them: `own` its diagonal, `beside` the entries next to it. */
function solveRow(own: readonly number[], beside: readonly number[], right: readonly number[]): number[] {
  const pivots = [...own];
  const values = [...right];
  for (let row = 1; row < pivots.length; row += 1) {
    const factor = beside[row - 1] / pivots[row - 1];
    pivots[row] -= factor * beside[row - 1];
    values[row] -= factor * values[row - 1];
  }
  for (let row = pivots.length - 1; row >= 0; row -= 1) {
    if (row + 1 < pivots.length) values[row] -= beside[row] * values[row + 1];
    values[row] /= pivots[row];
  }
  return values;
}

const between = (from: number, to: number, share: number): number => from + (to - from) * share;

/** Splits sorted hours wherever one is missing. An hour on its own gives nothing to solve between and is left out. */
function consecutive(times: readonly string[]): string[][] {
  const runs: string[][] = [];
  for (const time of times) {
    const run = runs.at(-1);
    if (run && parseWall(time) - parseWall(run.at(-1)!) === HOUR_MS) run.push(time);
    else runs.push([time]);
  }
  return runs.filter((run) => run.length > 1);
}

/**
 * Every step of a run in order: between which two hours it falls, how far along it ends, and the hour it ends on if it
 * ends on one. The first hour's heads run for SPIN_UP_HOURS first, on the tide's slope of the hour after.
 */
function stepThrough(hours: readonly string[], each: (time: string, next: string, share: number, record?: string) => void): void {
  const spinUp = SPIN_UP_HOURS * STEPS_PER_HOUR;
  for (let step = 1; step <= spinUp; step += 1) each(hours[0], hours[1], 0, step === spinUp ? hours[0] : undefined);
  for (let hour = 1; hour < hours.length; hour += 1) {
    for (let step = 1; step <= STEPS_PER_HOUR; step += 1) each(hours[hour - 1], hours[hour], step / STEPS_PER_HOUR, step === STEPS_PER_HOUR ? hours[hour] : undefined);
  }
}
