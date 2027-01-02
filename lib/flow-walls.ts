import { SEA_MARGIN_KM } from "./flow-raster";
import { readLagoonReefs, readReefBanks, readRimReefs } from "./rim-reefs";
import type { RimRing } from "./rim";
import { flowOutlineShapes } from "./shelter-grid";

/**
 * An outline and everything the current-flow raster takes for a wall in it and its sea margin: what the map draws
 * (getFlowShapes in lib/actions.ts) and what the lagoon sites' water goes round (scripts/lagoon-paths.ts). The reefs in
 * its lagoon go with the islands: solid, and the water goes round them (readLagoonReefs), but for those just behind the
 * rim, which go with the reef tops so that a gap's passage can cut them (readReefBanks). Null without an outline.
 */
export function flowWalls(wayId: string): { outline: RimRing; islands: RimRing[]; reefs?: number[][][] } | null {
  // Islands over the flow raster's whole sea margin (and a little more, for the box's longitude scale).
  const shapes = flowOutlineShapes(wayId, SEA_MARGIN_KM + 1);
  if (!shapes) return null;
  const walls = { ...shapes, islands: [...shapes.islands, ...readLagoonReefs(wayId)] };
  const reefs = readRimReefs().get(wayId);
  return reefs && reefs.length > 0 ? { ...walls, reefs: [...reefs, ...readReefBanks(wayId)] } : walls;
}
