/**
 * The map's current-flow animation, server side: how the water runs through every reef gap of an outline and along its
 * outer reef at one hour, from the series the atoll's ring points already have. No dive site needed: each gap in
 * data/openings.json gets the channel model (forecastHours) on the ring's sea level and current, blended from the two
 * ring points nearest it; each ring point gets the along-reef model (alongReefHours) on its own series. Display only:
 * no prediction is saved from these, and the forecast for any dive site is untouched.
 */
import type { AtollRing } from "./atoll-ring";
import { alongReefHours, forecastHours } from "./forecast";
import { OPEN_RIM_SHARE } from "./flow-raster";
import { FLOW_KNOTS, type FlowGap, type FlowReef } from "./flow-wire";
import { pushedOnSharedBearing } from "./load-site";
import type { ReefOpening } from "./openings";
import { GAP_SITE_KM, seriesNear } from "./ring-series";
export { blendHours } from "./ring-series";
import { KM_PER_DEG_LAT, KM_PER_DEG_LON, rimInwardBearing, type RimRing } from "./rim";
import type { Site } from "./types";

export { GAP_SITE_KM } from "./ring-series";
/**
 * A channel site in no gap whose nearest running gap's edge is within this goes with that gap on the map, km, rather
 * than opening a gate of its own: a pin 0.6 to 1.2 km inside a traced pass (Maa Thila behind North Ari's west rim,
 * Moofushi Kandu, Fushifaru Kandu and Giri, Maaddoo Giri; Dec 2026) is that pass, and its own gate drew
 * a second, unconnected channel in the lagoon. One opening is one channel. Only a pin inside the pass counts
 * (insidePass); one beside the gap along the rim keeps its own gate. The forecast's own gap matching (GAP_SITE_KM) is
 * unchanged.
 */
export const GAP_LOOSE_KM = 1.2;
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
 * theirs the same way, within 5 km and 30 degrees (sharedPushBearing in lib/load-site.ts).
 */
export const GAP_PUSH_SIGMA_KM = 2;
/** An unpinned gap's speed is the mean of its side's gaps this far off, km, by a Gaussian of distance this wide, km: some gaps wide, since a rim's gaps lie 1.5 to 4 km apart. */
const GAP_SPEED_REACH_KM = 8;
const GAP_SPEED_SIGMA_KM = 4;
/**
 * The bands are a pass's speeds. A gap this many metres wide starts to be open rim rather than a pass, and from
 * WIDE_GAP_OPEN_M on it runs at the open rim's share of its band (OPEN_RIM_SHARE), as open water beside it does
 * (wideGapShare). Before, the north's gaps, mostly 2 to 5 km wide, all drew 3 knots where the sea ran 0.6, and the
 * lagoons, scaled to them, ran at 0.5 to 0.9 (Thiladhunmathi, Ihavandhippolhu; Dec 2026).
 */
export const WIDE_GAP_FROM_M = 1500;
export const WIDE_GAP_OPEN_M = 2500;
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

/** The share of its band's speed a gap this wide runs at: all of it up to WIDE_GAP_FROM_M, OPEN_RIM_SHARE from WIDE_GAP_OPEN_M. */
export function wideGapShare(widthM: number): number {
  const t = Math.min(1, Math.max(0, (widthM - WIDE_GAP_FROM_M) / (WIDE_GAP_OPEN_M - WIDE_GAP_FROM_M)));
  return 1 - t * (1 - OPEN_RIM_SHARE);
}

/**
 * Every gap of the outline at `time`: where the water heads (along the inward normal, or out along it) and how fast,
 * from the channel model. A gap's width alone does not size it: the constriction factor needs a depth too, which the
 * openings do not carry, so every gap runs unconstricted (the map spreads the flow across the width instead).
 * Catalog channel sites within GAP_SITE_KM of the gap's edge (half its width out from its point), each with its nearest
 * gap only, are listed with it, so the map shows their own forecast there instead. A gap with no series near it, no inward normal or no forecast hour is left
 * out (the map then has no gate there). With `head` false (a flow-only outline: its ring spans several natural atolls,
 * so the ring mean is no lagoon level) the model runs without the head across the atoll. A wide gap runs
 * slower, nearer open water's speed (wideGapShare), but where a catalog site in it has an arrow the map runs it at that
 * site's own speed.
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
  const flows: { opening: ReefOpening; gap: FlowGap; inward: number }[] = [];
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
    flows.push({ opening, gap, inward });
  }
  // Each channel site goes with its nearest gap that has a flow, when it lies within GAP_SITE_KM of that gap's edge: a
  // pin on the side of a wide gap is that gap, and must not open a second gate beside it. Only gaps left in count, so a
  // pin whose nearest gap has no flow this hour still joins another gap within reach rather than opening its own gate.
  const edgeKm = (site: Site, opening: ReefOpening) => kmBetween(site, opening) - opening.widthM / 2000;
  const loose: { site: Site; flow: (typeof flows)[number] }[] = [];
  for (const site of channelSites) {
    let best: (typeof flows)[number] | null = null;
    for (const flow of flows) if (!best || edgeKm(site, flow.opening) < edgeKm(site, best.opening)) best = flow;
    // A pin in a sill, and outside every running gap, is that sill's channel: it keeps its own gate rather than steering
    // a neighbouring gap. A pin merely nearer a sill's edge still joins the running gap within reach.
    if (best && edgeKm(site, best.opening) > 0 && sills.some((sill) => edgeKm(site, sill) <= 0)) continue;
    if (best && edgeKm(site, best.opening) <= GAP_SITE_KM) best.gap.siteIds.push(site.id);
    else if (best && edgeKm(site, best.opening) <= GAP_LOOSE_KM && insidePass(site, best.opening, best.inward)) loose.push({ site, flow: best });
  }
  // The map runs a gap on its first site's forecast (gatesOf in lib/flow-layer.ts), so the first is the pin nearest the
  // gap's middle: in a wide gap a pin on its side must not turn the whole gap (Kuda Faru in Ziyaarai Thila's 3.2 km
  // channel, North Malé, Dec 2026). Ties keep catalog order.
  const byId = new Map(channelSites.map((site) => [site.id, site]));
  for (const { opening, gap } of flows) {
    if (gap.siteIds.length < 2) continue;
    const km = (id: string) => kmBetween(byId.get(id)!, opening);
    gap.siteIds.sort((a, b) => km(a) - km(b));
  }
  // A pin further inside its pass than GAP_SITE_KM is still that pass (GAP_LOOSE_KM): it goes after the pins in the gap
  // itself, nearest the gap's middle first, and so steers the gap only where none is nearer.
  loose.sort((a, b) => kmBetween(a.site, a.flow.opening) - kmBetween(b.site, b.flow.opening));
  for (const { site, flow } of loose) flow.gap.siteIds.push(site.id);
  if (channelFlow) followChannels(flows, rim, channelSites, channelFlow);
  // Last, so a wide gap's lower speed neither slows a narrow neighbour nor weighs less in settling their way. Gaps with
  // a site too: the map puts that site's own speed in place of it, and falls back to this when the site has no arrow.
  for (const { opening, gap } of flows) {
    const share = wideGapShare(opening.widthM);
    if (share === 1) continue;
    gap.bandKnots = gap.knots;
    gap.knots = round(gap.knots * share, 2);
  }
  const gaps: FlowGap[] = flows.map((flow) => flow.gap);
  return gaps;
}

/**
 * Settles the way of each gap with no channel site of its own, so neighbours on one stretch of rim do not run
 * opposite on the map. Neighbours: on the same side of the rim (normals within GAP_FOLLOW_MAX_TURN_DEG) and within
 * GAP_FOLLOW_KM edge to edge or twice that centre to centre. The nearest catalog channel within GAP_FOLLOW_KM of the
 * gap's edge on that side sets its way (`channelFlow`: the channel's net flow this hour, positive in, as on its own
 * page). With none, it takes the way its neighbours and itself hold, each weighted by width times speed (a gap holding
 * a channel site by that site's way), over a few passes so a run of gaps settles together. Its speed is then
 * the mean of its neighbours' and its own.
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
    const modelledIn = Math.abs(((gap.headingDeg - inward + 540) % 360) - 180) < 90;
    let incoming = own ? own > 0 : modelledIn;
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
    return [{ opening, gap, inward, modelledIn, incoming, fixed, weight: Math.max(gap.knots, 0.01) * opening.widthM }];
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
  // The bands step (1.2, 3 kn), so of two gaps 2 km apart on one open rim one drew a lone jet beside water that hardly
  // moved (Ukulhas, North Ari, Dec 2026): a gap with no pin takes the mean speed of the gaps on its side running its
  // way, itself included, by a Gaussian of distance. All means are of the speeds as modelled, so order does not matter;
  // a gap turned from the way it was modelled (by its channel site or its neighbours) lends none, as that speed was the
  // other way's, and with no speed to go by a gap keeps its own.
  const speeds = items.map((item) => {
    if (item.gap.siteIds.length > 0) return item.gap.knots;
    let sum = 0;
    let total = 0;
    for (const other of items) {
      const km = kmBetween(other.opening, item.opening);
      if (km > GAP_SPEED_REACH_KM || other.incoming !== item.incoming || other.modelledIn !== other.incoming || !sameSide(other.inward, item.inward)) continue;
      const weight = Math.exp(-(km * km) / (2 * GAP_SPEED_SIGMA_KM * GAP_SPEED_SIGMA_KM));
      sum += weight * other.gap.knots;
      total += weight;
    }
    return total > 0 ? round(sum / total, 2) : item.gap.knots;
  });
  items.forEach((item, index) => {
    item.gap.knots = speeds[index];
  });
  // A pinned gap's heading is drawn only where its site has no arrow on the map; it then runs that site's way too.
  for (const item of items) {
    item.gap.headingDeg = Math.round(item.incoming ? item.inward : (item.inward + 180) % 360);
  }
}

/**
 * Whether a pin lies inside a gap's pass: at least GAP_SITE_KM inward of its middle (toward the lagoon along its
 * inward normal) and no farther to the side than half its width plus GAP_SITE_KM. A pin beside the gap along the rim may be a channel of its
 * own and keeps its own gate.
 */
function insidePass(site: { lat: number; lon: number }, opening: ReefOpening, inward: number): boolean {
  const kmLon = KM_PER_DEG_LON * Math.cos((opening.lat * Math.PI) / 180);
  const east = (site.lon - opening.lon) * kmLon;
  const north = (site.lat - opening.lat) * KM_PER_DEG_LAT;
  const ue = Math.sin((inward * Math.PI) / 180);
  const un = Math.cos((inward * Math.PI) / 180);
  const along = east * ue + north * un;
  const across = Math.abs(east * un - north * ue);
  return along >= GAP_SITE_KM && across <= opening.widthM / 2000 + GAP_SITE_KM;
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
