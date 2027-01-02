/**
 * Writes data/lagoon-paths.json: how the water of each opening round an outline spreads to each catalog lagoon site on
 * it, round the reefs and islands (lib/lagoon-paths.ts).
 *
 *   npm run lagoon-paths
 *
 * For each opening alone, the map's own balance (lib/flow-balance.ts) is solved on the map's own raster: that much
 * water in across its mouth, taken up evenly by the rising lagoon, nothing through reef or land. The flow is linear in
 * the water each opening lets in, so the forecast adds them up by their speeds of the hour. Needs no network; about a
 * minute. Rerun after rims, openings, open-rim, rim-reefs, islands or a lagoon site's pin change, then bump
 * FORECAST_MODEL_VERSION.
 */
import fs from "fs";
import path from "path";
import { outlineNormal, readChannels } from "../lib/channels";
import { balanceFlow, LAGOON_DEPTH_M } from "../lib/flow-balance";
import { KIND_LAGOON, SEA_MARGIN_KM, stillRaster, type FlowChannel } from "../lib/flow-raster";
import { KNOTS_PER_MS } from "../lib/flow-wire";
import { LAGOON_REF_DEPTH_M } from "../lib/lagoon-flow";
import { openingKey, type LagoonPathsFile } from "../lib/lagoon-paths";
import { readOpenRim } from "../lib/open-rim";
import { KM_PER_DEG_LAT, KM_PER_DEG_LON, rimWayId } from "../lib/rim";
import { readRimReefs } from "../lib/rim-reefs";
import { flowOutlineShapes } from "../lib/shelter-grid";
import { readCatalog } from "../lib/store";
import type { Site } from "../lib/types";

/** How fast each opening runs while it is tried alone, knots: slow, so no cell reaches the speed the balance cuts off at. */
const TRIAL_KNOTS = 0.05;
/** A cell stiller than this under every opening is a pond shut in by reef: none of the lagoon's water reaches it. */
const STILL = 1e-6;
/** A pin on a reef takes the nearest open water, no farther than this, km. */
const WATER_REACH_KM = 1.5;

const catalog = readCatalog();
const reefs = readRimReefs();
const file: LagoonPathsFile = { note: "Written by npm run lagoon-paths; see lib/lagoon-paths.ts.", outlines: {}, sites: {} };
const wayOf = new Map(catalog.atolls.filter((atoll) => atoll.rimSourceUrl).map((atoll) => [atoll.id, rimWayId(atoll)]));
const byOutline = new Map<string, Site[]>();
for (const site of catalog.sites) {
  const wayId = wayOf.get(site.atollId);
  if (site.siteType === "lagoon" && wayId) byOutline.set(wayId, [...(byOutline.get(wayId) ?? []), site]);
}

for (const [wayId, sites] of byOutline) {
  const shapes = flowOutlineShapes(wayId, SEA_MARGIN_KM + 1);
  if (!shapes) continue;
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
  const still = stillRaster(wayId, { ...shapes, reefs: reefs.get(wayId) ?? [] }, channels);
  const size = still.rows * still.columns;
  /** Each opening's flow over the raster, east and north, per unit of its water. */
  const flows: { east: Float32Array; north: Float32Array }[] = [];
  const openings = [...channels, ...rim];
  openings.forEach((opening, at) => {
    const raster = { ...still, vEast: new Float32Array(size), vNorth: new Float32Array(size) };
    for (const step of balanceFlow(
      raster,
      channels.map((channel, index) => ({ ...channel, knots: index === at ? TRIAL_KNOTS : 0 })),
      rim.map((stretch, index) => ({ ...stretch, knots: channels.length + index === at ? TRIAL_KNOTS : 0 })),
    )) void step;
    // The raster's water is LAGOON_DEPTH_M deep; the model's, LAGOON_REF_DEPTH_M.
    const metres = "widthKm" in opening ? opening.widthKm * 1000 : opening.lengthM;
    const waterKm = (TRIAL_KNOTS / KNOTS_PER_MS) * (metres * LAGOON_DEPTH_M) / LAGOON_REF_DEPTH_M / 1000;
    const scale = LAGOON_DEPTH_M / LAGOON_REF_DEPTH_M / KNOTS_PER_MS / waterKm;
    flows.push({ east: raster.vEast.map((value) => value * scale), north: raster.vNorth.map((value) => value * scale) });
  });
  file.outlines[wayId] = openings.map(openingKey);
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
      console.log(`${site.id}: no open water within ${WATER_REACH_KM} km, left to the plain model`);
      continue;
    }
    if (bestKm > 0.15) console.log(`${site.id}: water taken ${Math.round(bestKm * 1000)} m from the pin`);
    file.sites[site.id] = { lat: site.lat, lon: site.lon, wayId, pulls: flows.flatMap(({ east, north }) => [Number(east[best].toFixed(5)), Number(north[best].toFixed(5))]) };
  }
  console.log(`${wayId}: ${openings.length} openings, ${sites.length} lagoon sites`);
}
fs.writeFileSync(
  path.join(process.cwd(), "data", "lagoon-paths.json"),
  `{"note":${JSON.stringify(file.note)},\n"outlines":{\n${Object.entries(file.outlines).map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`).join(",\n")}},\n"sites":{\n${Object.entries(file.sites).map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`).join(",\n")}}}\n`,
);
