import { getShelterPoint } from "@/lib/actions";
import { apiError, apiHandler, apiJson, apiShelterPoint } from "@/lib/api-v1";
import { readPointDestination } from "@/lib/point-destination";
import { WALL_HOUR, isShelterLimited, SHELTER_RETRY_SECONDS } from "@/lib/shelter-limits";

/**
 * The sea state at one tapped spot of the sheltered-water layer (`at=lat,lon`) at `time`, with the words the web
 * map's popup shows. API.md § GET /api/v1/shelter/point.
 */
export async function GET(request: Request) {
  return apiHandler(async () => {
    const params = new URL(request.url).searchParams;
    const at = readPointDestination(params.get("at")?.trim() ?? "");
    if (!at) return apiError(400, "bad_request", "Give the spot as at=lat,lon.");
    const time = params.get("time") ?? "";
    if (!WALL_HOUR.test(time)) return apiError(400, "bad_request", "Give the hour as time=YYYY-MM-DDTHH:00.");
    try {
      return apiJson(apiShelterPoint(time, await getShelterPoint(at.lat, at.lon, time)));
    } catch (error) {
      if (!isShelterLimited(error)) throw error;
      const busy = apiError(429, "too_many", error.message);
      busy.headers.set("Retry-After", String(SHELTER_RETRY_SECONDS));
      return busy;
    }
  });
}
