/**
 * The map's current-flow animation, server side: how the water runs through every channel of an outline and along its
 * outer reef at one hour. Each channel runs its own forecast (lib/channels.ts, loadSite), the one its dive sites show;
 * each ring point gets the along-reef model (alongReefHours) on its own series. Display only: no prediction is saved
 * from these.
 */
import type { AtollRing } from "./atoll-ring";
import { channelForPin, type Channel } from "./channels";
import { alongReefHours, forecastHours } from "./forecast";
import { OPEN_RIM_SHARE } from "./flow-raster";
import type { Basin } from "./basin";
import { DRAWN_KNOTS_PER_MS, FLOW_KNOTS, type FlowGap, type FlowReef } from "./flow-wire";
import type { HourForecast, Site } from "./types";

/**
 * The bands are a pass's speeds. A gap this many metres wide starts to be open rim rather than a pass, and from
 * WIDE_GAP_OPEN_M on it runs at the open rim's share of its band (OPEN_RIM_SHARE), as open water beside it does
 * (wideGapShare). Before, the north's gaps, mostly 2 to 5 km wide, all drew 3 knots where the sea ran 0.6, and the
 * lagoons, scaled to them, ran at 0.5 to 0.9 (Thiladhunmathi, Ihavandhippolhu; Dec 2026).
 */
export const WIDE_GAP_FROM_M = 1500;
export const WIDE_GAP_OPEN_M = 2500;

const round = (value: number, places: number) => {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
};

/** The share of its band's speed a gap this wide runs at: all of it up to WIDE_GAP_FROM_M, OPEN_RIM_SHARE from WIDE_GAP_OPEN_M. */
export function wideGapShare(widthM: number): number {
  const t = Math.min(1, Math.max(0, (widthM - WIDE_GAP_FROM_M) / (WIDE_GAP_OPEN_M - WIDE_GAP_FROM_M)));
  return 1 - t * (1 - OPEN_RIM_SHARE);
}

/** A channel with its hours, as its own forecast gives them, and the inward bearing they run along. */
export type ChannelHours = {
  channel: Channel;
  inwardDeg: number;
  hours: readonly HourForecast[];
  /** Its section-mean speed at the hour asked for, m/s, positive in, and the depth its section was taken at, from the solved lagoon (lib/basin.ts). */
  speedMs?: number;
  depthM?: number;
};

/**
 * Every channel of the outline at `time`: where the water heads (along its inward normal, or out along it) and how
 * fast, by its own forecast, the one its dive sites show. `channelSites` are listed with the channel each is in
 * (channelForPin): the map takes their forecast there, which their reports have taught. A channel with no such hour is
 * left out (the map then has no gate there). A wide one runs slower, nearer open water's speed (wideGapShare), but
 * where a catalog site in it has an arrow the map runs it at that site's own speed.
 */
export function gapFlows(channels: readonly ChannelHours[], channelSites: readonly Site[], time: string): FlowGap[] {
  const siteIds = new Map<string, string[]>();
  for (const site of channelSites) {
    const id = channelForPin(site)?.id;
    if (id) siteIds.set(id, [...(siteIds.get(id) ?? []), site.id]);
  }
  return channels.flatMap(({ channel, inwardDeg, hours, speedMs, depthM }): FlowGap[] => {
    const hour = hours.find((item) => item.time === time);
    if (!hour) return [];
    if (speedMs != null && depthM != null) {
      return [
        {
          lat: round(channel.lat, 5),
          lon: round(channel.lon, 5),
          widthM: Math.round(channel.gapWidthM),
          headingDeg: Math.round(speedMs >= 0 ? inwardDeg : (inwardDeg + 180) % 360) % 360,
          knots: round(Math.abs(speedMs) * DRAWN_KNOTS_PER_MS, 2),
          siteIds: siteIds.get(channel.id) ?? [],
          areaM2: Math.round(channel.widthM * depthM),
          inward: speedMs >= 0,
        },
      ];
    }
    const knots = FLOW_KNOTS[hour.strength];
    const share = wideGapShare(channel.gapWidthM);
    return [{
      lat: round(channel.lat, 5),
      lon: round(channel.lon, 5),
      widthM: Math.round(channel.gapWidthM),
      headingDeg: Math.round(hour.direction === "incoming" ? inwardDeg : (inwardDeg + 180) % 360) % 360,
      knots: round(knots * share, 2),
      siteIds: siteIds.get(channel.id) ?? [],
      ...(share < 1 ? { bandKnots: round(knots, 2) } : {}),
    }];
  });
}

/**
 * The current along the outer reef at each ring point at `time`, from the along-reef model on that point's own
 * series: its band speed, signed by which way along the reef it runs (FlowReef), placed on the outline. With it, the
 * water crossing the outline there (`across`), from the solved lagoon, or with none from the channel model on its own
 * series, as a gap at that point would run (without the head when `head` is false). Points with no series or no forecast hour are
 * left out.
 */
export function reefFlows(ring: AtollRing, time: string, head = true, basin: Basin | null = null): FlowReef[] {
  const reef: FlowReef[] = [];
  ring.samples.forEach((sample, index) => {
    const hours = ring.series[index];
    if (!hours) return;
    const alongHeadingDeg = (sample.inwardDeg + 90) % 360;
    const hour = alongReefHours({ hours, alongHeadingDeg }).find((item) => item.time === time);
    if (!hour) return;
    const speedMs = basin?.speedsAt({ ...sample.on, pushDeg: sample.pushDeg }).get(time);
    const cross = speedMs != null ? null : forecastHours({ hours, inwardBearingDeg: sample.pushDeg, ringLevel: head ? ring.level : undefined }).find(
      (item) => item.time === time,
    );
    reef.push({
      lat: round(sample.on.lat, 5),
      lon: round(sample.on.lon, 5),
      knots: (hour.direction === "incoming" ? 1 : -1) * FLOW_KNOTS[hour.strength],
      // The map runs open rim at OPEN_RIM_SHARE of this, a pass's band speed; a solved lagoon gives the water's own.
      ...(speedMs != null ? { across: round((speedMs * DRAWN_KNOTS_PER_MS) / OPEN_RIM_SHARE, 2) } : {}),
      ...(cross ? { across: (cross.direction === "incoming" ? 1 : -1) * FLOW_KNOTS[cross.strength] } : {}),
    });
  });
  return reef;
}
