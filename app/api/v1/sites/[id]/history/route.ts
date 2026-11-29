import { getSite } from "@/lib/actions";
import { API_NO_STORE, apiError, apiHandler, apiJson, apiSiteHistory } from "@/lib/api-v1";
import { getSiteHistory } from "@/lib/wiki-actions";

/**
 * The site's text history, as /sites/<id>/history shows it: every approved edit still standing, newest first, each
 * diffed word by word. No token needed; with one, a diver who blocked the adder sees the history without the adder's
 * own text, as on the web. API.md § GET /api/v1/sites/{id}/history.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  return apiHandler(async () => {
    const { id } = await context.params;
    const site = await getSite(id);
    if (!site || site.hidden) return apiError(404, "not_found", "Unknown site.");
    const history = await getSiteHistory(id);
    if (!history) return apiError(404, "not_found", "Unknown site.");
    // The answer depends on who asks (blocks, a moderator's taken-back revisions), so it is never cached.
    return apiJson(apiSiteHistory(history), { cacheControl: API_NO_STORE });
  });
}
