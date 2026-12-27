import { listSites } from "@/lib/actions";
import { apiHandler, apiJson, apiNowcastWeek, siteListCache } from "@/lib/api-v1";
import { toMaldivesWall } from "@/lib/forecast";
import { listedWeek } from "@/lib/nowcast-cache";
import { readCatalog } from "@/lib/store";

/**
 * Every site's forecast for about a week, for the app's map time picker: the weeks the web's picker reads
 * (app/api/map-week), with each hour's glance made here. API.md § GET /api/v1/nowcast/week.
 */
export async function GET() {
  return apiHandler(async () => {
    const sites = await listSites();
    const week = await listedWeek(sites, readCatalog().atolls, toMaldivesWall(new Date().toISOString()));
    // A minute, and no day-old copy after it: these arrows are drawn with a flow and a "now" that are newer.
    return apiJson(apiNowcastWeek(week), { cacheControl: siteListCache(sites, "public, max-age=60") });
  });
}
