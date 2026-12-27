import { listSites } from "@/lib/actions";
import { apiHandler, apiJson, apiPlanSites, siteListCache } from "@/lib/api-v1";
import { toMaldivesWall } from "@/lib/forecast";
import { pickerSites } from "@/lib/plan-picker";

/**
 * Every site the plan editor can pick, by name, with whether it is a channel (the only dives that take a wanted way),
 * and the Maldives date a new plan starts on. API.md § GET /api/v1/plan-sites.
 */
export async function GET() {
  return apiHandler(async () => {
    const sites = await listSites();
    const today = toMaldivesWall(new Date().toISOString()).slice(0, 10);
    return apiJson(apiPlanSites(pickerSites(sites), today), { cacheControl: siteListCache(sites, "public, max-age=300") });
  });
}
