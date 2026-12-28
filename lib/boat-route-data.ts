import { decodeRing } from "./atlas-overlays";
import { planRoute, type BoatRoute, type RouteGap, type RouteShapes } from "./boat-route";
import type { LatLon } from "./geometry";
import { readIslands, readPiers } from "./islands";
import { readOpenings } from "./openings";
import { allRims, CHANNEL_RIM_REACH_KM, nearestRimWithin, type RimRing } from "./rim";
import { readRouteReefs } from "./rim-reefs";
import { routeCurrent } from "./route-current-data";
import type { RouteCurrent } from "./route-current";
import { readPointDestination } from "./point-destination";
import { readShoals } from "./shoals";
import { followTarget } from "./site-type";
import { listedSites, listMergedSites } from "./store";
import type { Site } from "./types";

/**
 * The shapes the boat route keeps to, from data/: OSM islands and Allen Coral Atlas lagoon reef tops and sand shallows
 * (blocked while there is any other way; near an end only the islands are), every other mapped reef top (data/rim-reefs.json, crossed only as a last resort; on a worker the action
 * loads that file with readyWith), the atoll outlines, and their ways through: reef-crest gaps (data/openings.json) and pass dive sites.
 */

/** How far either side of the outline point nearest a pass site its crossing counts as open, metres. */
const PASS_OPEN_M = 150;

let shapeCache: { islands: RimRing[]; piers: RimRing[]; blockers: RouteShapes["blockers"]; rims: RimRing[]; reefs: RimRing[][]; gaps: RouteGap[] } | null = null;

/** A planned route with the forecast current along it (null when that could not be read). */
export type BoatTrip = BoatRoute & { current: RouteCurrent | null };

/**
 * The route from the boat to a catalog site or a point picked on the map (a pointDestinationId), with the current
 * along it, or null for an unknown site. The current is named after sites on the way, so only ones `viewerId` sees listed.
 */
export async function boatRoute(from: LatLon, destinationId: string, viewerId: string | null): Promise<BoatTrip | null> {
  const sites = listMergedSites();
  const target = sites.find((item) => item.id === destinationId) ?? readPointDestination(destinationId);
  if (!target) return null;
  const route = planRoute(from, target, routeShapes(sites));
  // The current only adjusts the steer and ETA, so a failure reading it still returns the route.
  const current = await routeCurrent(route.points, listedSites(viewerId)).catch((error: unknown) => {
    console.error("Route current failed", error);
    return null;
  });
  return { ...route, current };
}

/**
 * The boat route between two dives of a plan, round the same islands and reef, without the current: a plan's dives can
 * be days ahead, past the hours the route current covers.
 */
export function planLeg(from: LatLon, to: LatLon, sites: readonly Site[]): BoatRoute {
  const kept = keptPlanLeg(from, to, sites);
  if (kept) return kept;
  const route = planRoute(from, to, routeShapes(sites));
  if (legs.size >= LEGS_KEPT) legs.delete(legs.keys().next().value!);
  legs.set(legKey(from, to), route);
  return route;
}

/** The leg when it is already worked out, else null. A leg between atolls takes seconds, one from here takes none. */
export function keptPlanLeg(from: LatLon, to: LatLon, sites: readonly Site[]): BoatRoute | null {
  // The passes are the one part of the shapes that can change while the server runs.
  const passes = passSites(sites).map((site) => `${site.id} ${site.lat} ${site.lon}`).join("\n");
  if (passes !== legsPasses) {
    legs.clear();
    legsPasses = passes;
  }
  return legs.get(legKey(from, to)) ?? null;
}

const LEGS_KEPT = 500;
const legs = new Map<string, BoatRoute>();
let legsPasses = "";

function legKey(from: LatLon, to: LatLon): string {
  return `${from.lat},${from.lon} ${to.lat},${to.lon}`;
}

function routeShapes(sites: readonly Site[]): RouteShapes {
  if (!shapeCache) {
    shapeCache = {
      // A bridge's piers stop a boat as land does, though water runs between them.
      islands: [...readIslands().map((island) => island.ring), ...readPiers()],
      piers: readPiers(),
      blockers: readShoals().map(({ kind, ring, pools = [] }) => ({ rings: [ring, ...pools], sand: kind === "shallow" })),
      rims: [...allRims().values()],
      reefs: readRouteReefs().map((rings) => rings.map(decodeRing)),
      // Only the gaps of the outlines the route reads: a flow-only outline's gaps open nothing here.
      gaps: readOpenings().filter((opening) => allRims().has(opening.wayId)).map(({ lat, lon, widthM, reefFlatBridges, rimLat, rimLon, rimWidthM, line }) => ({
        lat,
        lon,
        widthM,
        shallow: reefFlatBridges === true,
        ...(rimLat != null && rimLon != null ? { rim: { lat: rimLat, lon: rimLon, widthM: rimWidthM ?? widthM } } : {}),
        ...(line ? { line } : {}),
      })),
    };
  }
  const { islands, piers, blockers, rims, reefs, gaps } = shapeCache;
  // A pass dive site is a way through its outline even where the crest map shows no gap. The reach is the one the
  // forecast uses to tie a pass to its outline, so a pass the coarse outline puts inside the lagoon still opens it.
  const passes = passSites(sites).flatMap((site) => {
    const foot = nearestRimWithin(site, rims, CHANNEL_RIM_REACH_KM);
    return foot ? [{ lat: foot.lat, lon: foot.lon, widthM: PASS_OPEN_M * 2, shallow: false }] : [];
  });
  return { islands, piers, blockers, rims, reefs, gaps: [...gaps, ...passes] };
}

/**
 * The dive sites that open the reef to a route. Only catalog passes: a diver's pick on an app-added pin never does. A pin
 * that shows another pass's forecast (Coral Garden on Kondey Channel's wall) is in that pass, which opens the reef once.
 */
function passSites(sites: readonly Site[]): Site[] {
  return sites.filter((site) => site.siteType === "pass" && site.sourceUrl !== "user" && !followTarget(site, sites));
}
