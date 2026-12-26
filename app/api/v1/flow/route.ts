import { getFlowField } from "@/lib/actions";
import { apiError, apiFlowField, apiHandler, apiJson } from "@/lib/api-v1";
import { flowHourInWindow } from "@/lib/flow-field-cache";
import { FLOW_LIMITED_RETRY_MS, isFlowLimited, type FlowFieldView } from "@/lib/flow-wire";
import { WALL_HOUR } from "@/lib/shelter-limits";
import { currentWallHour, MALDIVES_TIME } from "@/lib/site-time";

/**
 * The map's "Current flow" animation for one Maldives wall hour (`time`, `YYYY-MM-DDTHH:00`, or the current hour):
 * what the web map's layer asks getFlowField for, each atoll's lagoon flow, reef gaps, along-reef current and ocean
 * current, which the app builds into its own field (lib/flow-raster.ts, ported). API.md § GET /api/v1/flow.
 */
export async function GET(request: Request) {
  return apiHandler(async () => {
    const asked = new URL(request.url).searchParams.get("time");
    const time = asked ?? currentWallHour(MALDIVES_TIME);
    if (!WALL_HOUR.test(time)) return apiError(400, "bad_request", "Give the hour as time=YYYY-MM-DDTHH:00.");
    if (!flowHourInWindow(time)) return apiError(400, "bad_request", "The flow is drawn from a day back to the end of the forecast week.");
    let field: FlowFieldView;
    try {
      field = await getFlowField(time);
    } catch (error) {
      if (!isFlowLimited(error)) throw error;
      const busy = apiError(429, "too_many", "Many new hours were opened at once. Try this one again in a moment.");
      busy.headers.set("Retry-After", String(FLOW_LIMITED_RETRY_MS / 1000));
      return busy;
    }
    // A field with outlines left out is asked for again in a moment, and "now" is a new hour every hour: neither is
    // kept long by a cache on the way, which would hold back the outlines that join later. Partial as the web map
    // reads it (lib/flow-layer.ts): an outline left out, or none in yet (a field saved before `missing` was counted).
    const partial = (field.missing ?? 0) > 0 || field.atolls.length === 0;
    // No stale-while-revalidate either: the map draws the first answer it gets, and a day-old flow would lie under pins
    // that already show the newest forecast.
    const cacheControl = partial ? "no-store" : asked == null ? "public, max-age=60" : "public, max-age=300";
    return apiJson(apiFlowField(field), { cacheControl });
  });
}
