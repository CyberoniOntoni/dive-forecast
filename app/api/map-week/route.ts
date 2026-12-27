import { listSites } from "@/lib/actions";
import { siteListCache } from "@/lib/api-v1";
import { toMaldivesWall } from "@/lib/forecast";
import { listedWeek } from "@/lib/nowcast-cache";
import { readCatalog } from "@/lib/store";

/**
 * Every site's week for the web map's time picker (lib/nowcast-week.ts). Not part of the app API: its letters are read
 * only by the web page they are deployed with.
 */
export async function GET() {
  const sites = await listSites();
  const week = await listedWeek(sites, readCatalog().atolls, toMaldivesWall(new Date().toISOString()));
  return Response.json({ sites: week }, { headers: { "cache-control": siteListCache(sites, "public, max-age=60") } });
}
