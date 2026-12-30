/**
 * The channels: every open reef gap round an outline (data/channels.json, written by `npm run channels` from
 * data/openings.json), each with its own place, width and depth. A channel is the forecast's unit (owner, 21 Dec 2026):
 * one gap is one channel however wide, two gaps are two however close, and a dive site in one only reads its forecast
 * (channelForPin, flowSite in lib/load-site.ts). A dive site never adds a channel, moves one or changes what it does.
 */
import { readDataFileIfPresent } from "./data-files";
import { readOpenings, type ReefOpening } from "./openings";
import { UNKNOWN_CHANNEL_DEPTH_M } from "./forecast";
import { anyRim, KM_PER_DEG_LAT, KM_PER_DEG_LON, rimEdgeKm, rimInwardBearing, rimSideBearing, type RimRing } from "./rim";
import { GAP_SITE_KM, kmBetween } from "./gap-distance";
import { crossesRim, followTarget } from "./site-type";
import type { Site } from "./types";

/** Where a channel's width comes from: a published section, the gap as traced, or the Atlas width measured across it at a pin. */
export type ChannelWidthFrom = "published" | "gap" | "atlas";
/** Where its depth comes from: a published mean or typical depth, the bathymetry grid, or how deep it is dived. */
export type ChannelDepthFrom = "published" | "grid" | "dive";

/**
 * Where its floor comes from: the owner's word, how deep it is dived, the grid's chart soundings (20 m and deeper), or
 * the grid's satellite depths, which stop short of a deep floor: at least this deep.
 */
export type ChannelFloorFrom = "owner" | "dive" | "grid" | "satellite";

export type Channel = {
  /** Stable while the gap stays put: its outline's way id and its middle. */
  id: string;
  wayId: string;
  atollIds: readonly string[];
  lat: number;
  lon: number;
  /** The gap as traced, reef edge to reef edge: where the channel is (channelForPin) and how much rim it opens. */
  gapWidthM: number;
  /** The width that sizes its section. */
  widthM: number;
  widthFrom: ChannelWidthFrom;
  /** Absent where nothing gives one: the section is then taken as deep as a pass gets (UNKNOWN_CHANNEL_DEPTH_M). */
  depthM?: number;
  depthFrom?: ChannelDepthFrom;
  /** The floor of the way through it, metres (scripts/gap-floors.py). Absent where nothing reads one. */
  floorM?: number;
  floorFrom?: ChannelFloorFrom;
  /** Its axis toward the lagoon where traced by hand; else the outline's inward normal is taken. */
  inwardDeg?: number;
};

/** A channel's id from its gap. Openings are kept to five decimals, so four tell any two apart. */
export function channelId(gap: Pick<ReefOpening, "wayId" | "lat" | "lon">): string {
  return `gap:${gap.wayId}:${gap.lat.toFixed(4)},${gap.lon.toFixed(4)}`;
}

type Measured = Pick<Channel, "id" | "widthM" | "widthFrom" | "depthM" | "depthFrom" | "floorM" | "floorFrom">;

/** The measurements in a channels file's text, by channel id. */
export function parseChannels(text: string): Map<string, Measured> {
  const parsed = JSON.parse(text) as { channels?: unknown };
  if (!Array.isArray(parsed.channels)) throw new Error("channels.json: channels is not a list");
  return new Map(
    parsed.channels.map((row: Measured, index: number) => {
      const bad = typeof row?.id !== "string" || !(row.widthM > 0) || (row.depthM !== undefined && !(row.depthM > 0));
      if (bad) throw new Error(`channels.json: channel ${index} has no id, or a width or depth that is not positive`);
      return [row.id, row] as const;
    }),
  );
}

let loaded: { from: readonly ReefOpening[]; channels: Channel[] } | null = null;

/**
 * Every channel: the open gaps of data/openings.json (one a reef flat bridges is a sill, not a channel), each with its
 * measurements. A gap the file has none for keeps its traced width and no depth, so a new gap runs before the script does.
 */
export function readChannels(): Channel[] {
  const openings = readOpenings();
  if (loaded?.from === openings) return loaded.channels;
  const text = readDataFileIfPresent("channels.json");
  const measured = text === null ? new Map<string, Measured>() : parseChannels(text);
  const channels = openings
    .filter((opening) => !opening.reefFlatBridges)
    .map((opening): Channel => {
      const { wayId, atollIds, lat, lon, inwardDeg } = opening;
      const id = channelId(opening);
      return { gapWidthM: opening.widthM, widthM: opening.widthM, widthFrom: "gap", ...measured.get(id), id, wayId, atollIds, lat, lon, ...(inwardDeg != null ? { inwardDeg } : {}) };
    });
  loaded = { from: openings, channels };
  return channels;
}

/**
 * A pin further inside a pass than GAP_SITE_KM is still that pass up to here, km from the gap's edge: Maa Thila behind
 * North Ari's west rim, Moofushi Kandu, Fushifaru Kandu and Giri, Maaddoo Giri. Only inward of the gap (insidePass).
 */
export const GAP_LOOSE_KM = 1.2;
/** How far from the outline a gap's inward normal is looked for, km. */
export const GAP_NORMAL_REACH_KM = 3;

/** The outline's inward normal at a channel, degrees, whatever its own axis; null with no outline within reach. */
export function outlineNormal(channel: Pick<Channel, "wayId" | "lat" | "lon">): number | null {
  const rim = anyRim(channel.wayId);
  return rim ? rimInwardBearing(channel, rim, GAP_NORMAL_REACH_KM) : null;
}

/**
 * The bearing the ocean current pushes a channel on, before neighbours share it: the way its side of the atoll faces,
 * the outline's normal averaged along it, whatever the channel's own axis. The current, read on cells of about 8 km,
 * piles water against that side, not against the one short line the outline draws across a gap: west of Gan (Huvadhoo)
 * that line tilts 15 to 30° from the reefs beside it, which held the opening out while its neighbours ran in.
 * `at` is a gap's middle or a channel pin in no gap; null with no outline within reach.
 */
export function channelPushBearing(at: { lat: number; lon: number }, rim: RimRing | null): number | null {
  return rim && rimEdgeKm(at, rim) <= GAP_NORMAL_REACH_KM ? rimSideBearing(at, rim) : null;
}

/**
 * The channel a pin is in: of its own outline's gaps, the one whose edge is nearest, when the pin lies in it, within
 * GAP_SITE_KM of its edge, or within GAP_LOOSE_KM inward of it. Null for none, and for a pin in a reef-flat sill and
 * outside every gap: that is the sill's own water. Whether the pin's current crosses the rim at all is the caller's
 * question (crossesRim).
 */
export function channelForPin(pin: Pick<Site, "lat" | "lon" | "atollId">): Channel | null {
  const key = `${pin.atollId}|${pin.lat},${pin.lon}`;
  const channels = readChannels();
  if (pinMemo.of !== channels || pinMemo.byPin.size >= PIN_MEMO_MAX) pinMemo = { of: channels, byPin: new Map() };
  let found = pinMemo.byPin.get(key);
  if (found === undefined) pinMemo.byPin.set(key, (found = findChannel(pin)));
  return found;
}

const PIN_MEMO_MAX = 5000;
/** Each pin's channel by its place: the channels are static data, and a map build asks for every pin many times. */
let pinMemo: { of: readonly Channel[]; byPin: Map<string, Channel | null> } = { of: [], byPin: new Map() };

function findChannel(pin: Pick<Site, "lat" | "lon" | "atollId">): Channel | null {
  const edgeKm = (gap: { lat: number; lon: number; widthM: number }) => kmBetween(pin, gap) - gap.widthM / 2000;
  let best: { channel: Channel; km: number } | null = null;
  for (const channel of readChannels()) {
    if (!channel.atollIds.includes(pin.atollId)) continue;
    // The gap as traced says where the channel is; a width measured elsewhere across it only sizes it.
    const km = edgeKm({ lat: channel.lat, lon: channel.lon, widthM: channel.gapWidthM });
    if (best == null || km < best.km) best = { channel, km };
  }
  if (best == null) return null;
  const { channel, km } = best;
  if (km <= 0) return channel;
  const inSill = readOpenings().some(
    (opening) => opening.reefFlatBridges && opening.atollIds.includes(pin.atollId) && edgeKm(opening) <= 0,
  );
  if (inSill) return null;
  if (km <= GAP_SITE_KM) return channel;
  const inward = km <= GAP_LOOSE_KM ? (channel.inwardDeg ?? outlineNormal(channel)) : null;
  return inward != null && insidePass(pin, channel, inward) ? channel : null;
}

/**
 * Whether a pin lies inside a gap's pass: at least GAP_SITE_KM inward of its middle (toward the lagoon along its
 * inward normal) and no farther to the side than half its width plus GAP_SITE_KM. A pin beside the gap along the rim
 * may be a channel of its own.
 */
export function insidePass(
  pin: { lat: number; lon: number },
  gap: Pick<Channel, "lat" | "lon" | "gapWidthM">,
  inwardDeg: number,
): boolean {
  const kmLon = KM_PER_DEG_LON * Math.cos((gap.lat * Math.PI) / 180);
  const east = (pin.lon - gap.lon) * kmLon;
  const north = (pin.lat - gap.lat) * KM_PER_DEG_LAT;
  const ue = Math.sin((inwardDeg * Math.PI) / 180);
  const un = Math.cos((inwardDeg * Math.PI) / 180);
  const along = east * ue + north * un;
  const across = Math.abs(east * un - north * ue);
  return along >= GAP_SITE_KM && across <= gap.gapWidthM / 2000 + GAP_SITE_KM;
}

const asSites = new WeakMap<Channel, Map<string, Site>>();
const channelBySite = new WeakMap<Site, Channel>();

/**
 * A channel as the forecast reads a place: a pass at the gap's middle, facing along the outline's inward normal there
 * (or its traced axis), with the channel's own section. `atollId` is the atoll asking, for its ocean point where the
 * channel's own series cannot be fetched; atolls on one outline share its channels.
 */
export function channelSite(channel: Channel, atollId: string): Site {
  let byAtoll = asSites.get(channel);
  if (!byAtoll) asSites.set(channel, (byAtoll = new Map()));
  let site = byAtoll.get(atollId);
  if (!site) {
    site = {
      id: channel.id,
      name: "Reef opening",
      atollId,
      lat: channel.lat,
      lon: channel.lon,
      sourceUrl: "",
      siteType: "pass",
      siteTypeSource: "manual",
      channelWidthM: channel.widthM,
      channelDepthM: channel.depthM ?? UNKNOWN_CHANNEL_DEPTH_M,
      channelDepthKind: "typical",
      ...(channel.inwardDeg != null ? { inwardBearingDeg: channel.inwardDeg } : {}),
    };
    byAtoll.set(atollId, site);
    channelBySite.set(site, channel);
  }
  return site;
}

type Mate = Parameters<typeof crossesRim>[1] extends readonly (infer M)[] | undefined ? M : never;

/**
 * The channel whose forecast a site shows: the one its pin is in, or the pin it follows (flowFromSiteId) is in, when
 * the current there crosses the rim. Null at a wall, a strait or a lagoon site, and at a channel pin in no mapped gap,
 * which is then a channel of its own.
 */
export function channelOf(site: Site, mates: readonly (Mate & Site)[]): Channel | null {
  // A channel itself, not a pin: its middle can also lie inside a wider gap beside it.
  const own = channelBySite.get(site);
  if (own) return own;
  const lead = followTarget(site, mates) ?? site;
  return crossesRim(lead, mates) ? channelForPin(lead) : null;
}

/**
 * Which forecast a site shows, as a key: its reef opening's where it is in one (channelOf), else its own or that of
 * the pin it follows (flowFromSiteId). Sites with one key show one forecast, and their reports teach it together.
 */
export function flowKey(site: Site, mates: readonly (Mate & Site)[]): string {
  return channelOf(site, mates)?.id ?? (followTarget(site, mates) ?? site).id;
}
