import { atollRing } from "./atoll-ring";
import { lagoonSinkCells, lagoonVelocity, sinkAt, type LagoonSink, type LagoonSource } from "./lagoon-flow";
import { channelId, channelOf, channelPushBearing, channelSite, readChannels } from "./channels";
import { channelDepthM, lagoonOf, loadSite } from "./load-site";
import type { FetchOptions } from "./marine";
import { flowLayerRims, KM_PER_DEG_LAT, KM_PER_DEG_LON, pointInRing, rimForAtoll, rimWayId, ringBox, type RimRing } from "./rim";
import { crossesRim, flowsAlongReef } from "./site-type";
import { forecastReportsForFlows, listedSites, readCatalog } from "./store";
import { gapFlows, reefFlows } from "./flow-gaps";
import { readIslands } from "./islands";
import { DRAWN_KNOTS_PER_MS, encodeVectors, KNOTS_PER_MS, type FlowAtoll, type FlowFieldView } from "./flow-wire";
import type { Atoll, MarineHour, Site } from "./types";

type SeaIsland = { box: NonNullable<FlowFieldView["land"]>[number]; wayId: string | null };

let seaIslands: SeaIsland[] | null = null;

/**
 * The islands the open sea's raster stops water at, as boxes (four decimals): those outside every atoll outline, and
 * those inside an outline the field leaves out this hour (its series not cached yet, or it failed), which has no
 * raster of its own to stop them. Islands inside a drawn outline are that atoll raster's business. With no list of
 * drawn outlines, every outline counts as drawn.
 */
export function openSeaLand(drawn?: ReadonlySet<string>): NonNullable<FlowFieldView["land"]> {
  if (!seaIslands) {
    // Flow-only outlines too: the flow layer draws their atolls.
    const rims = [...flowLayerRims()];
    const round = (value: number) => Math.round(value * 1e4) / 1e4;
    seaIslands = readIslands().map((island) => {
      const box = ringBox(island.ring);
      const owner = rims.find(([, rim]) => pointInRing(island.ring[0][0], island.ring[0][1], rim));
      return {
        box: { south: round(box.south), north: round(box.north), west: round(box.west), east: round(box.east) },
        wayId: owner ? owner[0] : null,
      };
    });
  }
  return seaIslands.filter((island) => island.wayId == null || (drawn != null && !drawn.has(island.wayId))).map((island) => island.box);
}

/**
 * At most about this many cells on an atoll's lagoon grid. The lagoon flow is smooth away from its openings, and the
 * map draws the channels' own jets over it, so about 1 km cells on the big atolls are enough.
 */
const LAGOON_CELLS = 1600;
const MIN_STEP_KM = 0.5;

type LagoonGrid = {
  south: number;
  west: number;
  stepLat: number;
  stepLon: number;
  rows: number;
  columns: number;
  points: { lat: number; lon: number }[];
  sinks: LagoonSink[];
};

/** Cell centres and their sinks depend only on the outline, so each outline's are built once per process. */
const gridMemo = new Map<string, LagoonGrid>();

/** The grid over an outline's box, one cell past it on every side, with each cell centre's lagoon sink. */
export function lagoonGrid(rim: RimRing, key?: string): LagoonGrid {
  const kept = key ? gridMemo.get(key) : undefined;
  if (kept) return kept;
  const box = ringBox(rim);
  const kmLon = KM_PER_DEG_LON * Math.cos((((box.south + box.north) / 2) * Math.PI) / 180);
  const boxKm2 = (box.north - box.south) * KM_PER_DEG_LAT * (box.east - box.west) * kmLon;
  const stepKm = Math.max(MIN_STEP_KM, Math.sqrt(boxKm2 / LAGOON_CELLS));
  const stepLat = stepKm / KM_PER_DEG_LAT;
  const stepLon = stepKm / kmLon;
  const south = box.south - stepLat;
  const west = box.west - stepLon;
  const rows = Math.ceil((box.north - box.south) / stepLat) + 2;
  const columns = Math.ceil((box.east - box.west) / stepLon) + 2;
  const points: { lat: number; lon: number }[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      points.push({ lat: south + (row + 0.5) * stepLat, lon: west + (column + 0.5) * stepLon });
    }
  }
  const cells = lagoonSinkCells(rim);
  const sinks = points.map((point) => sinkAt(point, cells));
  const grid = { south, west, stepLat, stepLon, rows, columns, points, sinks };
  if (key) gridMemo.set(key, grid);
  return grid;
}

const round = (value: number, places: number) => {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
};

/**
 * The lagoon flow on the grid at `time`, in the knots the map draws. Null when
 * any cell has fewer than half the rim openings for that hour (lagoonVelocity), which is then true of every cell.
 */
export function lagoonFlowGrid(grid: LagoonGrid, sources: readonly LagoonSource[], time: string): FlowAtoll["lagoon"] {
  const east: number[] = [];
  const north: number[] = [];
  for (let index = 0; index < grid.points.length; index += 1) {
    const velocity = lagoonVelocity(grid.points[index], sources, time, grid.sinks[index]);
    if (!velocity) return null;
    east.push(velocity.east * DRAWN_KNOTS_PER_MS);
    north.push(velocity.north * DRAWN_KNOTS_PER_MS);
  }
  const { south, west, stepLat, stepLon, rows, columns } = grid;
  return { south, west, stepLat, stepLon, rows, columns, vectors: encodeVectors(east, north) };
}

/** The ocean model's current at `time` at each ring point that has it, in knots. */
export function oceanPoints(
  samples: readonly { seaward: { lat: number; lon: number } }[],
  series: readonly (readonly MarineHour[] | null)[],
  time: string,
): FlowAtoll["ocean"] {
  const points: FlowAtoll["ocean"] = [];
  samples.forEach((sample, index) => {
    const hour = series[index]?.find((item) => item.time === time);
    if (!hour || hour.currentVelocityMs == null || hour.currentDirectionDeg == null) return;
    const knots = hour.currentVelocityMs * KNOTS_PER_MS;
    const radians = (hour.currentDirectionDeg * Math.PI) / 180;
    points.push({
      lat: round(sample.seaward.lat, 5),
      lon: round(sample.seaward.lon, 5),
      east: round(knots * Math.sin(radians), 2),
      north: round(knots * Math.cos(radians), 2),
    });
  });
  return points;
}

/** The atoll's catalog channels (water crosses the rim) and walls (it runs along the reef). */
export function atollRoles(atoll: Atoll, sites: readonly Site[]): Pick<FlowAtoll, "channels" | "walls"> {
  const own = sites.filter((site) => site.atollId === atoll.id);
  return {
    channels: own
      .filter((site) => crossesRim(site, sites))
      .map((site) => ({ id: site.id, widthM: site.channelWidthM ?? site.atlasWidthM ?? null })),
    walls: own.filter((site) => site.siteType === "strait-wall" || flowsAlongReef(site, sites)).map((site) => site.id),
  };
}

/**
 * One outline's flow. Atolls that share an outline (Gaafu Alif and Gaafu Dhaalu round Huvadhu) are one lagoon: the
 * first atoll's openings already hold every channel and open stretch round the outline (lagoonOf).
 */
async function outlineFlow(atolls: readonly Atoll[], sites: readonly Site[], time: string, options: FetchOptions): Promise<FlowAtoll | null> {
  const [first] = atolls;
  const rim = rimForAtoll(first);
  if (!rim) return null;
  const wayId = rimWayId(first);
  const [ring, water] = await Promise.all([atollRing(first, options), lagoonOf(first, sites, options)]);
  const { basin, sources } = water;
  const roles = atolls.map((atoll) => atollRoles(atoll, sites));
  const ocean = oceanPoints(ring.samples, ring.series, time);
  const lagoon = sources.length > 0 ? lagoonFlowGrid(lagoonGrid(rim, wayId), sources, time) : null;
  if (!lagoon && ocean.length === 0) return null;
  const channelIds = new Set(roles.flatMap((role) => role.channels.map((channel) => channel.id)));
  const channels = await Promise.all(
    readChannels()
      .filter((channel) => channel.wayId === wayId)
      .map(async (channel) => {
        // The lagoon's openings just asked for the same points: one that failed there is not waited on again.
        const loaded = await loadSite(channelSite(channel, first.id), sites, first, [], { ...options, skipFailed: true });
        if (loaded.bearing == null) return null;
        const speedMs = basin?.speedsAt({ lat: channel.lat, lon: channel.lon, pushDeg: channelPushBearing(channel, rim) ?? loaded.bearing, widthM: channel.widthM }).get(time);
        return { channel, inwardDeg: loaded.bearing, hours: loaded.hours, ...(speedMs != null ? { speedMs, depthM: channelDepthM(channel) } : {}) };
      }),
  );
  const gaps = gapFlows(
    channels.filter((item) => item != null),
    sites.filter((site) => channelIds.has(site.id)),
    time,
  );
  return {
    wayId,
    atollId: first.id,
    box: ringBox(rim),
    lagoon,
    ocean,
    channels: roles.flatMap((role) => role.channels),
    walls: roles.flatMap((role) => role.walls),
    gaps,
    ...(basin
      ? {
          rim: water.rim.flatMap(({ lat, lon, lengthM, depthM, speeds }) => {
            const speedMs = speeds.get(time);
            return speedMs == null ? [] : [{ lat, lon, lengthM, depthM, knots: round(speedMs * DRAWN_KNOTS_PER_MS, 2) }];
          }),
        }
      : {}),
    reef: reefFlows(ring, time, !first.flowOnly, basin),
  };
}

/**
 * Everything the map's flow animation needs for one hour, atoll by atoll: the lagoon model's flow on a grid, the
 * ocean current round the outline, and which catalog sites are channels and walls (their own direction and strength
 * come with the map's nowcasts). An atoll whose series are not cached yet is left out ({ wait: false }), as the map's
 * pins are, and joins on a later load.
 */
export async function flowField(time: string, options: FetchOptions = { wait: false }): Promise<FlowFieldView> {
  const catalog = readCatalog();
  const byOutline = new Map<string, Atoll[]>();
  for (const atoll of catalog.atolls) {
    if (!rimForAtoll(atoll)) continue;
    const wayId = rimWayId(atoll);
    byOutline.set(wayId, [...(byOutline.get(wayId) ?? []), atoll]);
  }
  const atolls = await Promise.all(
    [...byOutline.values()].map((group) =>
      outlineFlow(group, catalog.sites, time, options).catch((error: unknown) => {
        // Counted in `missing` like a series not cached yet, but a real failure must not go unseen.
        console.error(`Flow field: outline ${rimWayId(group[0])} failed`, error);
        return null;
      }),
    ),
  );
  const found = atolls.filter((item) => item != null);
  const drawn = new Set(found.map((atoll) => atoll.wayId));
  return { time, atolls: found, missing: atolls.length - found.length, land: openSeaLand(drawn) };
}

/**
 * The field with the pins divers added in the app joined to the reef gaps they are in (FlowGap.siteIds), where a report
 * teaches that gap's forecast: the map then runs the gap by the pin's arrow, which has the reports, as it does at a
 * catalog site. The field itself is built without reports and saved for the hour, so they are joined as it is served. A
 * pin with no report changes nothing: a gap with no taught forecast keeps its own. The field is one for all, so a pin
 * only the store-review account sees listed is not joined.
 */
export function withReportedPins(field: FlowFieldView): FlowFieldView {
  const { sites } = readCatalog();
  const added = listedSites(null).filter((site) => site.sourceUrl === "user");
  const reports = forecastReportsForFlows(added, sites);
  const byChannel = new Map<string, string[]>();
  added.forEach((site, index) => {
    const channel = reports[index].length > 0 ? channelOf(site, sites) : null;
    if (channel) byChannel.set(channel.id, [...(byChannel.get(channel.id) ?? []), site.id]);
  });
  if (byChannel.size === 0) return field;
  return {
    ...field,
    atolls: field.atolls.map((atoll) => ({
      ...atoll,
      gaps: atoll.gaps?.map((gap) => {
        const pins = byChannel.get(channelId({ wayId: atoll.wayId, lat: gap.lat, lon: gap.lon }));
        return pins ? { ...gap, siteIds: [...gap.siteIds, ...pins] } : gap;
      }),
    })),
  };
}
