import { getFlowShapes } from "@/lib/actions";
import { apiError, apiFlowShapes, apiHandler, apiJson } from "@/lib/api-v1";

/** The outlines, islands and reef tops change only with a new build: a day fresh, a week served while a new copy is fetched. */
const SHAPES_CACHE_CONTROL = "public, max-age=86400, stale-while-revalidate=604800";

/**
 * An atoll's outline, the islands over its flow raster and the reef tops along its rim: the walls of the current-flow
 * animation (getFlowShapes). API.md § GET /api/v1/flow/shapes/{wayId}.
 */
export async function GET(_request: Request, context: { params: Promise<{ wayId: string }> }) {
  return apiHandler(async () => {
    const { wayId } = await context.params;
    if (!/^\d+$/.test(wayId)) return apiError(404, "not_found", "Unknown outline.");
    const shapes = await getFlowShapes(wayId);
    if (!shapes) return apiError(404, "not_found", "Unknown outline.");
    return apiJson(apiFlowShapes(wayId, shapes), { cacheControl: SHAPES_CACHE_CONTROL });
  });
}
