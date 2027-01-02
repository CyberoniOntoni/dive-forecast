/**
 * Solves how the water of each opening round an outline spreads to each lagoon site on it, round the reefs and islands:
 * what scripts/lagoon-paths.ts writes to data/lagoon-paths.json. Not read at run time (lib/lagoon-paths.ts is).
 *
 * For each opening alone, the map's own balance (lib/flow-balance.ts) is solved on the map's own raster and walls
 * (lib/flow-walls.ts): that much water in across its mouth, taken up evenly by the rising lagoon, nothing through reef
 * or land. The flow is linear in the water each opening lets in, so the forecast adds them up by their speeds of the hour.
 */
import { outlineNormal, readChannels } from "./channels";
import { balanceFlow, LAGOON_DEPTH_M } from "./flow-balance";
import { KIND_LAGOON, stillRaster, type FlowChannel } from "./flow-raster";
import { flowWalls } from "./flow-walls";
import { KNOTS_PER_MS } from "./flow-wire";
import { LAGOON_REF_DEPTH_M } from "./lagoon-flow";
import { openingKey, type LagoonPathsFile } from "./lagoon-paths";
import { readOpenRim } from "./open-rim";
import { KM_PER_DEG_LAT, KM_PER_DEG_LON } from "./rim";

/** How fast each opening runs while it is tried alone, knots: slow, so no cell reaches the speed the balance cuts off at. */
const TRIAL_KNOTS = 0.05;
/** A cell stiller than this under every opening is a pond shut in by reef: none of the lagoon's water reaches it. */
const STILL = 1e-6;
/** A pin on a reef takes the nearest open water, no farther than this, km. */
const WATER_REACH_KM = 1.5;

/** An outline's openings (openingKey) and its sites' rows for the file; null without an outline. */
export function solveLagoonPaths(
  wayId: string,
  sites: readonly { id: string; lat: number; lon: number }[],
  note: (text: string) => void = () => {},
): { openings: string[]; sites: LagoonPathsFile["sites"] } | null {
  const shapes = flowWalls(wayId);
  if (!shapes) return null;
  const channels: FlowChannel[] = readChannels()
    .filter((channel) => channel.wayId === wayId)
    .map((channel) => ({
      lat: channel.lat,
      lon: channel.lon,
      headingDeg: channel.inwardDeg ?? outlineNormal(channel) ?? 0,
      knots: 0,
      widthKm: channel.gapWidthM / 1000,
      areaM2: channel.gapWidthM * LAGOON_DEPTH_M,
      inward: true,
    }));
  const rim = readOpenRim(wayId).map((stretch) => ({ ...stretch, depthM: LAGOON_DEPTH_M, knots: 0 }));
  const still = stillRaster(wayId, { ...shapes, reefs: shapes.reefs ?? [] }, channels);
  const size = still.rows * still.columns;
  /** Each opening's flow over the raster, east and north, per unit of its water. */
  const flows: { east: Float32Array; north: Float32Array }[] = [];
  const openings = [...channels, ...rim];
  openings.forEach((opening, at) => {
    const raster = { ...still, vEast: new Float32Array(size), vNorth: new Float32Array(size) };
    const balance = balanceFlow(
      raster,
      channels.map((channel, index) => ({ ...channel, knots: index === at ? TRIAL_KNOTS : 0 })),
      rim.map((stretch, index) => ({ ...stretch, knots: channels.length + index === at ? TRIAL_KNOTS : 0 })),
    );
    let step = balance.next();
    while (!step.done) step = balance.next();
    const depth = step.value;
    if (!depth) throw new Error(`${wayId}: no opening reaches the raster`);
    // The model's water is LAGOON_REF_DEPTH_M deep; the raster's as deep as the balance took each cell, less near a mouth.
    const metres = "widthKm" in opening ? opening.widthKm * 1000 : opening.lengthM;
    const waterKm = (TRIAL_KNOTS / KNOTS_PER_MS) * (metres * LAGOON_DEPTH_M) / LAGOON_REF_DEPTH_M / 1000;
    const scale = 1 / LAGOON_REF_DEPTH_M / KNOTS_PER_MS / waterKm;
    flows.push({ east: raster.vEast.map((value, cell) => value * scale * depth[cell]), north: raster.vNorth.map((value, cell) => value * scale * depth[cell]) });
  });
  const found: LagoonPathsFile["sites"] = {};
  for (const site of sites) {
    const kmLon = KM_PER_DEG_LON * Math.cos((site.lat * Math.PI) / 180);
    let best = -1;
    let bestKm = WATER_REACH_KM;
    for (let cell = 0; cell < size; cell += 1) {
      if (still.kind[cell] !== KIND_LAGOON) continue;
      const dy = (still.south + (Math.floor(cell / still.columns) + 0.5) * still.stepLat - site.lat) * KM_PER_DEG_LAT;
      const dx = (still.west + ((cell % still.columns) + 0.5) * still.stepLon - site.lon) * kmLon;
      const km = Math.hypot(dx, dy);
      if (km < bestKm && flows.some(({ east, north }) => Math.hypot(east[cell], north[cell]) > STILL)) {
        best = cell;
        bestKm = km;
      }
    }
    if (best < 0) {
      note(`${site.id}: no open water within ${WATER_REACH_KM} km, left to the plain model`);
      continue;
    }
    if (bestKm > 0.15) note(`${site.id}: water taken ${Math.round(bestKm * 1000)} m from the pin`);
    found[site.id] = { lat: site.lat, lon: site.lon, wayId, pulls: flows.flatMap(({ east, north }) => [Number(east[best].toFixed(5)), Number(north[best].toFixed(5))]) };
  }
  return { openings: openings.map(openingKey), sites: found };
}
