import { distanceKm } from "./geometry";
import { RIM_NEAR_KM, pointInRing, rimEdgeKm, type RimRing } from "./rim";
import type { ForecastRoute, Site, SiteType } from "./types";

export { SITE_TYPES, type SiteType } from "./types";

export const SITE_TYPE_LABEL: Record<SiteType, string> = {
  pass: "Rim pass",
  "channel-thila": "Channel thila",
  corner: "Channel corner",
  "outer-reef": "Outer reef",
  lagoon: "Lagoon",
  "strait-wall": "Strait wall",
};

const PASS_NAME = /\bkandu\b|\bkandoo\b|\bexpress\b/i;
const THILA_NAME = /\bthila\b|\bgiri\b/i;
const CORNER_NAME = /\bcorner\b/i;

/**
 * The type a site's position and name suggest. Null when the atoll has no stored outline.
 * Allen Coral Atlas reef zones were tried and dropped: they map only the shallow reef tops, and dive pins sit on
 * the walls below, so neither the zone under a pin nor the zones inward from it separated passes from outer reef.
 * In Dhivehi a thila is an underwater pinnacle and a giri an underwater shoal, wherever they are, so the name makes a
 * site a channel thila only within CHANNEL_FUNNEL_KM of a known pass (`passes`); otherwise its position decides.
 * With `channels` (open reef gaps from data/openings.json), a rim pin in one is a pass whatever its name: how an
 * app-added pin is placed (lib/store.ts). The catalog scripts pass none, so names still decide there.
 */
export function deriveSiteType(
  site: Pick<Site, "name" | "lat" | "lon">,
  ring: RimRing | null,
  passes: readonly Pick<Site, "lat" | "lon">[] = [],
  channels: readonly ChannelGap[] = [],
): SiteType | null {
  if (!ring) return null;
  const inside = pointInRing(site.lat, site.lon, ring);
  const edgeKm = rimEdgeKm(site, ring);
  if (inside && edgeKm > RIM_NEAR_KM) return "lagoon";

  if (PASS_NAME.test(site.name)) return "pass";
  const nearPass = passes.some((pass) => distanceKm(site, pass) <= CHANNEL_FUNNEL_KM);
  if (THILA_NAME.test(site.name) && nearPass) return "channel-thila";
  // A corner at a channel mouth follows the channel; the owner sets corners named otherwise ("Faru") by hand.
  if (CORNER_NAME.test(site.name)) return "corner";
  if (inChannelGap(site, channels)) return "pass";
  return "outer-reef";
}

/** An open gap in the reef crest: its middle and its width across, metres. */
export type ChannelGap = { lat: number; lon: number; widthM: number };

/** Pins this far beyond a gap's edge still dive its channel: the mouth and its walls. */
export const CHANNEL_GAP_MARGIN_KM = 0.3;

function inChannelGap(site: Pick<Site, "lat" | "lon">, channels: readonly ChannelGap[]): boolean {
  return channels.some((gap) => distanceKm(site, gap) <= gap.widthM / 2000 + CHANNEL_GAP_MARGIN_KM);
}

/**
 * True when a pin is on the rim band (within RIM_NEAR_KM of the outline, either side), where position cannot tell a
 * channel from a corner, a wall or a thila just inside: an app-added pin there takes its diver's pick. Away from the
 * rim the position decides: inside is lagoon, outside is the ocean wall.
 */
export function onRimBand(site: Pick<Site, "lat" | "lon">, ring: RimRing): boolean {
  return rimEdgeKm(site, ring) <= RIM_NEAR_KM;
}

/** Within this of a pass pin, a wall is in the channel's funnel: the flood is drawn round into the pass. */
export const CHANNEL_FUNNEL_KM = 0.8;

/**
 * True for a site whose current runs along the reef rather than into or out of the atoll: an outer-reef site backed
 * by an island or unbroken reef, where water cannot cross the rim. Walls within CHANNEL_FUNNEL_KM of a pass in the
 * same atoll stay across the rim: the channel's draw takes over there. A corner at a channel mouth is its own type
 * (`corner`), so a wall that happens to be named "Corner" can still run along the reef.
 */
export function flowsAlongReef(
  site: Pick<Site, "id" | "name" | "siteType" | "atollId" | "lat" | "lon" | "alongReef">,
  mates: readonly (Pick<Site, "id" | "siteType" | "atollId" | "lat" | "lon"> & Partial<Pick<Site, "flowFromSiteId" | "sourceUrl">>)[] = [],
): boolean {
  if (site.siteType !== "outer-reef") return false;
  // The owner's word beats the funnel rule: some walls next to a pass sit outside an island ridge, off its draw.
  if (site.alongReef === true) return true;
  // A pin that shows another pass's forecast is in that pass; it adds no funnel of its own.
  return !mates.some(
    (mate) =>
      mate.id !== site.id &&
      mate.siteType === "pass" &&
      !followTarget(mate, mates) &&
      mate.atollId === site.atollId &&
      distanceKm(site, mate) <= CHANNEL_FUNNEL_KM,
  );
}

type FollowMate = Pick<Site, "id" | "atollId"> & Partial<Pick<Site, "flowFromSiteId" | "sourceUrl" | "siteType">>;

/** The types a pin can follow: channels, whose forecast runs in and out of the atoll. */
const FOLLOWABLE = new Set<SiteType>(["pass", "channel-thila", "corner"]);

/**
 * The catalog channel whose forecast a site shows (`flowFromSiteId`): named, in the same atoll, a catalog pass,
 * channel thila or corner, and showing its own. Null when the site follows none, or the id does not resolve to such a
 * site (then it keeps its own forecast and role).
 */
export function followTarget<T extends FollowMate>(site: FollowMate, mates: readonly T[]): T | null {
  if (!site.flowFromSiteId) return null;
  const target = mates.find((mate) => mate.id === site.flowFromSiteId);
  const ok =
    target &&
    target.atollId === site.atollId &&
    !target.flowFromSiteId &&
    target.sourceUrl !== "user" &&
    target.siteType != null &&
    FOLLOWABLE.has(target.siteType);
  return ok ? target : null;
}

/**
 * Which site's forecast each pin shows: a pin that follows a channel (followTarget) maps to that channel, every other
 * pin to itself. Reports at a channel and its followers teach one forecast (forecastReportsForFlow in lib/store.ts),
 * so they are one place for a diver's dive. Dive sites in one reef opening are one place too: reportPlaceOf in lib/store.ts.
 */
export function flowLeadOf(sites: readonly FollowMate[]): (siteId: string) => string {
  const lead = new Map<string, string>();
  for (const site of sites) {
    const target = followTarget(site, sites);
    if (target) lead.set(site.id, target.id);
  }
  return (siteId) => lead.get(siteId) ?? siteId;
}

/**
 * True for a site whose current runs into and out of the atoll across the rim: a pass, a channel thila, or an outer
 * reef corner or funnel wall. Walls running along the reef, strait walls and lagoon sites are not. A site that shows
 * another's forecast (`followTarget`) is not either: its channel is already counted once, by that site, as a drift
 * lender and a lagoon opening.
 */
export function crossesRim(
  site: Pick<Site, "id" | "name" | "siteType" | "atollId" | "lat" | "lon" | "alongReef" | "flowFromSiteId">,
  mates: readonly (Pick<Site, "id" | "siteType" | "atollId" | "lat" | "lon"> & Partial<Pick<Site, "flowFromSiteId" | "sourceUrl">>)[] = [],
): boolean {
  if (!site.siteType || site.siteType === "lagoon" || site.siteType === "strait-wall") return false;
  if (followTarget(site, mates)) return false;
  return !flowsAlongReef(site, mates);
}

/**
 * The compass axis a strait wall's forecast runs along: its reef line, turned to point east (within 90° of it), so
 * "incoming" is always the eastward way. Strait walls are set by hand (`siteType: "strait-wall"`).
 */
export function straitHeading(inwardBearingDeg: number): number {
  const along = alongReefHeading(inwardBearingDeg);
  return Math.cos(((along - 90) * Math.PI) / 180) >= 0 ? along : (along + 180) % 360;
}

/** The heading along the reef that an along-reef forecast calls "incoming": the inward bearing turned 90° clockwise. */
export function alongReefHeading(inwardBearingDeg: number): number {
  return (((inwardBearingDeg + 90) % 360) + 360) % 360;
}


/** Walls of an ocean strait between atolls (Vaadhoo Kandu): the flow runs through the strait, east or west. */
export const STRAIT_NOTE =
  "Strait wall: the current runs through the channel between the atolls, east or west. The monsoon sets the main direction (west in the NE monsoon, east in the SW), the rising tide pushes east and the falling tide west, and the strait speeds it up. Divers' reports nudge the next few hours; confidence stays at most medium.";

/** Outer walls: the stream along the reef comes from the ocean model's tide and drift, not from the passes. */
export const ALONG_REEF_NOTE =
  "Outer wall: the current runs along the reef and turns with the tide, and the monsoon drift makes one way stronger or longer. Taken from the ocean model; divers' reports nudge the next few hours, and confidence stays at most medium.";

/** Inside the lagoon the flow comes from the water exchanged through the rim and channels: approximate. */
export const LAGOON_NOTE =
  "Inside the lagoon: the flow comes from the water moving in and out through the rim and channels. It spreads inward on the flood and back out on the ebb, and the monsoon drift crosses the lagoon. Approximate; thilas near a channel can still run strong.";

/**
 * Which model a site takes, and the compass axis its "incoming" means where the inward bearing gives one: the strait
 * axis at a strait wall, the reef heading at a wall whose current runs along the reef. A lagoon site's axis comes from
 * its flow, not its bearing, and a channel has none. With no bearing the route stands and the axis is null.
 */
export function siteRoute(
  site: Pick<Site, "id" | "name" | "siteType" | "atollId" | "lat" | "lon" | "alongReef">,
  mates: readonly (Pick<Site, "id" | "siteType" | "atollId" | "lat" | "lon"> & Partial<Pick<Site, "flowFromSiteId" | "sourceUrl">>)[],
  bearingDeg: number | null,
): { route: ForecastRoute; axisDeg: number | null } {
  if (site.siteType === "strait-wall") {
    return { route: "strait", axisDeg: bearingDeg == null ? null : straitHeading(bearingDeg) };
  }
  if (site.siteType === "lagoon") return { route: "lagoon", axisDeg: null };
  if (bearingDeg != null && flowsAlongReef(site, mates)) {
    return { route: "along-reef", axisDeg: alongReefHeading(bearingDeg) };
  }
  return { route: "channel", axisDeg: null };
}

/** At a pin inside another site's channel (`flowFromSiteId`): whose forecast it shows. */
export function followNote(channelName: string): string {
  return `Sits in ${channelName}'s flow, so it shows that channel's forecast. Divers' reports at either site nudge both.`;
}

/**
 * The note for a site, from the route its hours took. A lagoon site whose atoll has no outline or ring yet runs on
 * channel hours, but it is still inside the lagoon, so it keeps the lagoon note.
 */
export function siteNoteFor(siteType: SiteType | null, route: ForecastRoute): string | null {
  return siteType === "lagoon" ? LAGOON_NOTE : routeNote(route);
}

/** How far to trust the forecast on a route, or null for a channel. */
export function routeNote(route: ForecastRoute): string | null {
  switch (route) {
    case "strait":
      return STRAIT_NOTE;
    case "along-reef":
      return ALONG_REEF_NOTE;
    case "lagoon":
      return LAGOON_NOTE;
    case "channel":
      return null;
  }
}
