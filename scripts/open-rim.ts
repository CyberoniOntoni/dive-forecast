/**
 * Writes data/open-rim.json: the stretches of each outline with no reef, island or channel on them, where the lagoon
 * lies open to the sea. lib/basin.ts lets water cross there as through a channel.
 *
 *   npm run open-rim
 *
 * Each outline is walked every STEP_M; a point is closed within REEF_KM of a mapped reef top (data/rim-reefs.json) or an
 * island, or inside a channel's own width. What is left is joined into stretches of at most MAX_STRETCH_M. Rerun after
 * rims, openings, rim-reefs or islands change, then bump FORECAST_MODEL_VERSION.
 */
import fs from "fs";
import path from "path";
import { decodeRing } from "../lib/atlas-overlays";
import { readChannels } from "../lib/channels";
import { kmBetween } from "../lib/gap-distance";
import { footOnSegment } from "../lib/geometry";
import { readIslands } from "../lib/islands";
import type { OpenStretch } from "../lib/open-rim";
import { boxesOverlap, flowLayerRims, KM_PER_DEG_LAT, KM_PER_DEG_LON, padBox, pointInRing, ringBox, type RimRing } from "../lib/rim";
import { readReefBanks, readRimReefs } from "../lib/rim-reefs";

const STEP_M = 100;
/** A stretch with reef or land this close is closed: the reach the map's flow walls an outline at (WALLED_KM, lib/flow-raster.ts). */
const REEF_KM = 0.4;
const MIN_STRETCH_M = 200;
const MAX_STRETCH_M = 2500;

function nearRing(lat: number, lon: number, ring: RimRing): boolean {
  if (pointInRing(lat, lon, ring)) return true;
  const kmLon = KM_PER_DEG_LON * Math.cos((lat * Math.PI) / 180);
  for (let index = 1; index < ring.length; index += 1) {
    const ax = (ring[index - 1][1] - lon) * kmLon;
    const ay = (ring[index - 1][0] - lat) * KM_PER_DEG_LAT;
    const bx = (ring[index][1] - lon) * kmLon;
    const by = (ring[index][0] - lat) * KM_PER_DEG_LAT;
    if (Math.hypot(...footOnSegment([0, 0], [ax, ay], [bx, by])) <= REEF_KM) return true;
  }
  return false;
}

/** Points every STEP_M along the closed outline. */
function walk(rim: RimRing): { lat: number; lon: number }[] {
  const points: { lat: number; lon: number }[] = [];
  let owed = 0;
  for (let index = 1; index < rim.length; index += 1) {
    const from = { lat: rim[index - 1][0], lon: rim[index - 1][1] };
    const to = { lat: rim[index][0], lon: rim[index][1] };
    const length = kmBetween(from, to) * 1000;
    for (; owed < length; owed += STEP_M) {
      const share = owed / length;
      points.push({ lat: from.lat + share * (to.lat - from.lat), lon: from.lon + share * (to.lon - from.lon) });
    }
    owed -= length;
  }
  return points;
}

const stretches: Record<string, OpenStretch[]> = {};
for (const [wayId, rim] of flowLayerRims()) {
  const near = padBox(ringBox(rim), 0.02);
  const walls = [
    ...[...(readRimReefs().get(wayId) ?? []), ...readReefBanks(wayId)].map((shape) => decodeRing(shape[0])),
    ...readIslands().map((island) => island.ring),
  ]
    .map((ring) => ({ ring, box: padBox(ringBox(ring), 0.005) }))
    .filter((wall) => boxesOverlap(wall.box, near));
  const channels = readChannels().filter((channel) => channel.wayId === wayId);
  const points = walk(rim);
  const open = points.map(
    ({ lat, lon }) =>
      !channels.some((channel) => kmBetween(channel, { lat, lon }) <= channel.gapWidthM / 2000) &&
      !walls.some(({ ring, box }) => lat >= box.south && lat <= box.north && lon >= box.west && lon <= box.east && nearRing(lat, lon, ring)),
  );
  const found: OpenStretch[] = [];
  // Start on a closed point, so no stretch is cut where the outline begins.
  const start = Math.max(0, open.indexOf(false));
  let run: { lat: number; lon: number }[] = [];
  const close = () => {
    const parts = Math.max(1, Math.ceil((run.length * STEP_M) / MAX_STRETCH_M));
    for (let part = 0; run.length * STEP_M >= MIN_STRETCH_M && part < parts; part += 1) {
      const from = Math.floor((part * run.length) / parts);
      const to = Math.floor(((part + 1) * run.length) / parts);
      const middle = run[Math.floor((from + to) / 2)];
      found.push({ lat: Number(middle.lat.toFixed(5)), lon: Number(middle.lon.toFixed(5)), lengthM: (to - from) * STEP_M });
    }
    run = [];
  };
  for (let step = 0; step < points.length; step += 1) {
    const at = (start + step) % points.length;
    if (open[at]) run.push(points[at]);
    else close();
  }
  close();
  if (found.length > 0) stretches[wayId] = found;
  console.log(wayId, `${(found.reduce((sum, item) => sum + item.lengthM, 0) / 1000).toFixed(1)} km open in ${found.length} stretches`);
}
const rows = Object.entries(stretches).map(([wayId, list]) => `"${wayId}": [\n${list.map((item) => JSON.stringify(item)).join(",\n")}\n]`);
fs.writeFileSync(path.join(process.cwd(), "data", "open-rim.json"), `{"stretches": {\n${rows.join(",\n")}\n}}\n`);
