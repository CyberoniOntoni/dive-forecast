/**
 * The map's current-flow animation, server side: how the water runs through every reef gap of an outline and along its
 * outer reef at one hour, from the series the atoll's ring points already have. No dive site needed: each gap in
 * data/openings.json gets the channel model (forecastHours) on the ring's sea level and current, blended from the two
 * ring points nearest it; each ring point gets the along-reef model (alongReefHours) on its own series. Display only:
 * no prediction is saved from these, and the forecast for any dive site is untouched.
 */
import type { AtollRing } from "./atoll-ring";
import { withHarmonicTide } from "./harmonic-tide";
import { alongReefHours, forecastHours } from "./forecast";
import { FLOW_KNOTS, type FlowGap, type FlowReef } from "./flow-wire";
import { pushedOnSharedBearing } from "./load-site";
import type { ReefOpening } from "./openings";
import { KM_PER_DEG_LAT, KM_PER_DEG_LON, rimInwardBearing, type RimRing } from "./rim";
import type { MarineHour, Site } from "./types";

/** A catalog channel site this close to a gap is that gap: its forecast and reports speak for the whole gap, km. */
export const GAP_SITE_KM = 0.6;
/**
 * Reach between an unpinned gap's edge and a catalog channel, or another gap's edge, on the same side of the rim that
 * settles its way, km: on the map neighbouring gaps running opposite read as a mistake (followChannels).
 */
export const GAP_FOLLOW_KM = 1.5;
/** "The same side of the rim": the gap's and the channel's inward normals at most this far apart, degrees. */
const GAP_FOLLOW_MAX_TURN_DEG = 60;
/** How far from the outline a gap's inward normal is looked for, km. */
const NORMAL_REACH_KM = 1.5;
/**
 * Neighbouring gaps share the bearing the ocean current's push is projected on: each gap's is the mean of its own
 * inward bearing and those of the gaps within GAP_PUSH_REACH_KM, weighted by a Gaussian of their distance (σ
 * GAP_PUSH_SIGMA_KM), counting only gaps facing within GAP_PUSH_MAX_TURN_DEG of it (not the far side of a passage).
 * With the monsoon current running almost along the rim, a few tens of degrees between two gaps' bearings alone turned
 * one in and the next out all day, and the map drew a loop between them (Landaa Giraavaru and Kamadhoo, Baa, Dec
 * 2026). Each gap keeps its own bearing for its heading and the tide. Display only: the forecast's own pins share
 * theirs within 1.5 km (sharedPushBearing in lib/load-site.ts).
 */
export const GAP_PUSH_SIGMA_KM = 2;
export const GAP_PUSH_REACH_KM = 5;
export const GAP_PUSH_MAX_TURN_DEG = 90;

const round = (value: number, places: number) => {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
};

function kmBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const kmLon = KM_PER_DEG_LON * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.hypot((a.lat - b.lat) * KM_PER_DEG_LAT, (a.lon - b.lon) * kmLon);
}

/**
 * Two series blended hour by hour with weights summing to 1: sea level as a weighted mean, the current as a weighted
 * mean of its east and north parts. An hour either series lacks takes the other's. The harmonic tide is left off: a
 * blend of two points' tides steps where one series starts before the other, so the caller works it out at the
 * blend's own point (withHarmonicTide, as seriesNear does).
 */
export function blendHours(a: readonly MarineHour[], b: readonly MarineHour[], weightA: number): MarineHour[] {
  const byTime = new Map(b.map((hour) => [hour.time, hour]));
  return a.map((hour) => {
    const other = byTime.get(hour.time);
    if (!other) {
      const bare = { ...hour };
      delete bare.tideM;
      return bare;
    }
    const mix = (x: number | null, y: number | null) =>
      x == null ? y : y == null ? x : x * weightA + y * (1 - weightA);
    const parts = (item: MarineHour) =>
      item.currentVelocityMs == null || item.currentDirectionDeg == null
        ? null
        : [
            item.currentVelocityMs * Math.sin((item.currentDirectionDeg * Math.PI) / 180),
            item.currentVelocityMs * Math.cos((item.currentDirectionDeg * Math.PI) / 180),
          ];
    const pa = parts(hour);
    const pb = parts(other);
    let velocity: number | null = null;
    let direction: number | null = null;
    const blended = pa && pb ? [pa[0] * weightA + pb[0] * (1 - weightA), pa[1] * weightA + pb[1] * (1 - weightA)] : pa ?? pb;
    if (blended) {
      velocity = Math.hypot(blended[0], blended[1]);
      direction = ((Math.atan2(blended[0], blended[1]) * 180) / Math.PI + 360) % 360;
    }
    return {
      time: hour.time,
      seaLevelM: mix(hour.seaLevelM, other.seaLevelM),
      currentVelocityMs: velocity,
      currentDirectionDeg: direction,
    };
  });
}

/** The series at a point on the rim: the two nearest ring points that have one, blended by inverse distance. */
function seriesNear(point: { lat: number; lon: number }, ring: AtollRing): MarineHour[] | null {
  const near = ring.samples
    .map((sample, index) => ({ km: kmBetween(point, sample.on), hours: ring.series[index] }))
    .filter((item): item is { km: number; hours: MarineHour[] } => item.hours != null && item.hours.length > 0)
    .sort((a, b) => a.km - b.km);
  if (near.length === 0) return null;
  const [first, second] = near;
  const hours =
    near.length === 1
      ? first.hours
      : blendHours(
          first.hours,
          second.hours,
          1 / Math.max(first.km, 0.1) / (1 / Math.max(first.km, 0.1) + 1 / Math.max(second.km, 0.1)),
        );
  // The harmonic tide is known at any point and hour, so it is worked out at the gap itself, not blended: where one
  // ring series starts a day before the other, a blend would step from one point's tide to the mix (a false slope).
  return withHarmonicTide(point.lat, point.lon, hours);
}

/**
 * Every gap of the outline at `time`: where the water heads (along the inward normal, or out along it) and how fast,
 * from the channel model. A gap's width alone does not size it: the constriction factor needs a depth too, which the
 * openings do not carry, so every gap runs unconstricted (the map spreads the flow across the width instead). Catalog channel sites within GAP_SITE_KM of the gap's edge (half its width
 * out from its point), each with its nearest gap only, are listed with it, so the map
 * shows their own forecast there instead. A gap with no series near it, no inward normal or no forecast hour is left
 * out (the map then has no gate there). With `head` false (a flow-only outline: its ring spans several natural atolls,
 * so the ring mean is no lagoon level) the model runs without the head across the atoll.
 */
export function gapFlows(
  openings: readonly ReefOpening[],
  rim: RimRing,
  ring: AtollRing,
  channelSites: readonly Site[],
  time: string,
  head = true,
  channelFlow?: ReadonlyMap<string, number>,
): FlowGap[] {
  const flows: { opening: ReefOpening; gap: FlowGap }[] = [];
  const sills: ReefOpening[] = [];
  const facing: { opening: ReefOpening; inward: number }[] = [];
  for (const opening of openings) {
    // A gap a reef flat bridges is a shallow sill, not a channel: the reef tops there wall it like the rest of the rim.
    if (opening.reefFlatBridges) {
      sills.push(opening);
      continue;
    }
    const inward = rimInwardBearing(opening, rim, NORMAL_REACH_KM);
    if (inward != null) facing.push({ opening, inward });
  }
  for (const { opening, inward } of facing) {
    const series = seriesNear(opening, ring);
    if (!series) continue;
    const hours = pushedOnSharedBearing(series, inward, gapPushBearing(opening, inward, facing));
    const hour = forecastHours({ hours, inwardBearingDeg: inward, ringLevel: head ? ring.level : undefined }).find(
      (item) => item.time === time,
    );
    if (!hour) continue;
    const knots = FLOW_KNOTS[hour.strength];
    const gap = {
      lat: round(opening.lat, 5),
      lon: round(opening.lon, 5),
      widthM: Math.round(opening.widthM),
      headingDeg: Math.round(hour.direction === "incoming" ? inward : (inward + 180) % 360),
      knots: round(knots, 2),
      siteIds: [] as string[],
    };
    flows.push({ opening, gap });
  }
  // Each channel site goes with its nearest gap that has a flow, when it lies within GAP_SITE_KM of that gap's edge: a
  // pin on the side of a wide gap is that gap, and must not open a second gate beside it. Only gaps left in count, so a
  // pin whose nearest gap has no flow this hour still joins another gap within reach rather than opening its own gate.
  const edgeKm = (site: Site, opening: ReefOpening) => kmBetween(site, opening) - opening.widthM / 2000;
  for (const site of channelSites) {
    let best: (typeof flows)[number] | null = null;
    for (const flow of flows) if (!best || edgeKm(site, flow.opening) < edgeKm(site, best.opening)) best = flow;
    // A pin in a sill, and outside every running gap, is that sill's channel: it keeps its own gate rather than steering
    // a neighbouring gap. A pin merely nearer a sill's edge still joins the running gap within reach.
    if (best && edgeKm(site, best.opening) > 0 && sills.some((sill) => edgeKm(site, sill) <= 0)) continue;
    if (best && edgeKm(site, best.opening) <= GAP_SITE_KM) best.gap.siteIds.push(site.id);
  }
  if (channelFlow) followChannels(flows, rim, channelSites, channelFlow);
  const gaps: FlowGap[] = flows.map((flow) => flow.gap);
  return gaps;
}

/**
 * Settles the way of each gap with no channel site of its own, so neighbours on one stretch of rim do not run
 * opposite on the map. Neighbours: on the same side of the rim (normals within GAP_FOLLOW_MAX_TURN_DEG) and within
 * GAP_FOLLOW_KM edge to edge or twice that centre to centre. The nearest catalog channel within GAP_FOLLOW_KM of the
 * gap's edge on that side sets its way (`channelFlow`: the channel's net flow this hour, positive in, as on its own
 * page). With none, it takes the way its neighbours and itself hold, each weighted by width times speed (a gap holding
 * a channel site by that site's way), over a few passes so a run of gaps settles together. Speeds stay their own.
 */
function followChannels(
  flows: readonly { opening: ReefOpening; gap: FlowGap }[],
  rim: RimRing,
  channelSites: readonly Site[],
  channelFlow: ReadonlyMap<string, number>,
): void {
  const sameSide = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180) <= GAP_FOLLOW_MAX_TURN_DEG;
  const channels = channelSites.flatMap((site) => {
    const flow = channelFlow.get(site.id);
    const inward = flow ? rimInwardBearing(site, rim, NORMAL_REACH_KM) : null;
    return flow && inward != null ? [{ site, flow, inward }] : [];
  });
  const items = flows.flatMap(({ opening, gap }) => {
    const inward = rimInwardBearing(opening, rim, NORMAL_REACH_KM);
    if (inward == null) return [];
    // A gap holding channel sites runs the first one's forecast that has one (as the map draws it: flow-layer).
    const own = gap.siteIds.map((id) => channelFlow.get(id)).find((flow) => flow != null && flow !== 0);
    let incoming = own ? own > 0 : Math.abs(((gap.headingDeg - inward + 540) % 360) - 180) < 90;
    let fixed = gap.siteIds.length > 0;
    if (!fixed) {
      let bestKm = GAP_FOLLOW_KM;
      for (const channel of channels) {
        const km = kmBetween(channel.site, opening) - opening.widthM / 2000;
        if (km > bestKm || !sameSide(channel.inward, inward)) continue;
        bestKm = km;
        incoming = channel.flow > 0;
        fixed = true;
      }
    }
    return [{ opening, gap, inward, incoming, fixed, weight: Math.max(gap.knots, 0.01) * opening.widthM }];
  });
  const neighbours = items.map((item) =>
    items.filter((other) => {
      const centreKm = kmBetween(other.opening, item.opening);
      const edgeKm = centreKm - (other.opening.widthM + item.opening.widthM) / 2000;
      return sameSide(other.inward, item.inward) && (edgeKm <= GAP_FOLLOW_KM || centreKm <= 2 * GAP_FOLLOW_KM);
    }),
  );
  for (let pass = 0; pass < 3; pass += 1) {
    items.forEach((item, index) => {
      if (item.fixed) return;
      const vote = neighbours[index].reduce((sum, other) => sum + (other.incoming ? other.weight : -other.weight), 0);
      if (vote !== 0) item.incoming = vote > 0;
    });
  }
  // A pinned gap's heading is drawn only where its site has no arrow on the map; it then runs that site's way too.
  for (const item of items) {
    item.gap.headingDeg = Math.round(item.incoming ? item.inward : (item.inward + 180) % 360);
  }
}

/** A gap's push bearing: the Gaussian-weighted mean of its own inward bearing and its neighbours' (GAP_PUSH_SIGMA_KM). */
export function gapPushBearing(
  at: { lat: number; lon: number },
  inward: number,
  gaps: readonly { opening: { lat: number; lon: number }; inward: number }[],
): number {
  let east = 0;
  let north = 0;
  for (const other of gaps) {
    const km = kmBetween(at, other.opening);
    if (km > GAP_PUSH_REACH_KM) continue;
    if (Math.abs(((other.inward - inward + 540) % 360) - 180) > GAP_PUSH_MAX_TURN_DEG) continue;
    const weight = Math.exp(-(km * km) / (2 * GAP_PUSH_SIGMA_KM * GAP_PUSH_SIGMA_KM));
    east += weight * Math.sin((other.inward * Math.PI) / 180);
    north += weight * Math.cos((other.inward * Math.PI) / 180);
  }
  // The gap itself is in the list (distance 0, weight 1); called with a list without it, it still counts once.
  if (!gaps.some((other) => other.opening === at)) {
    east += Math.sin((inward * Math.PI) / 180);
    north += Math.cos((inward * Math.PI) / 180);
  }
  return ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
}

/**
 * The current along the outer reef at each ring point at `time`, from the along-reef model on that point's own
 * series: its band speed, signed by which way along the reef it runs (FlowReef), placed on the outline. With it, the
 * water crossing the outline there (`across`), from the channel model on the same series, as a gap at that point
 * would run (without the head when `head` is false, as in gapFlows). Points with no series or no forecast hour are
 * left out.
 */
export function reefFlows(ring: AtollRing, time: string, head = true): FlowReef[] {
  const reef: FlowReef[] = [];
  ring.samples.forEach((sample, index) => {
    const hours = ring.series[index];
    if (!hours) return;
    const alongHeadingDeg = (sample.inwardDeg + 90) % 360;
    const hour = alongReefHours({ hours, alongHeadingDeg }).find((item) => item.time === time);
    if (!hour) return;
    const cross = forecastHours({ hours, inwardBearingDeg: sample.inwardDeg, ringLevel: head ? ring.level : undefined }).find(
      (item) => item.time === time,
    );
    reef.push({
      lat: round(sample.on.lat, 5),
      lon: round(sample.on.lon, 5),
      knots: (hour.direction === "incoming" ? 1 : -1) * FLOW_KNOTS[hour.strength],
      ...(cross ? { across: (cross.direction === "incoming" ? 1 : -1) * FLOW_KNOTS[cross.strength] } : {}),
    });
  });
  return reef;
}
