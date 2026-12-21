import { API_NO_STORE, apiError, apiHandler, apiJson, apiJsonBody, apiPinMove, apiPinMoveResult } from "@/lib/api-v1";
import { reviewWriteSite } from "@/lib/api-review-route";
import { currentSession } from "@/lib/auth";
import { askPinMove, getPinMove } from "@/lib/pin-move-actions";

/**
 * "Wrong pin?": where the pin is, whether the diver may ask to move it, and their own request. Needs the token.
 * API.md § Pin moves.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return apiHandler(async () => {
    const siteId = await reviewWriteSite(request, (await context.params).id);
    if (siteId instanceof Response) return siteId;
    if (!(await currentSession())) return apiError(401, "unauthorized", "Sign in again.");
    const view = await getPinMove(siteId);
    if (!view) return apiError(404, "not_found", "Unknown site.");
    return apiJson(apiPinMove(view), { cacheControl: API_NO_STORE });
  });
}

/** Asks to move the pin: `{ "lat": 4.1, "lon": 73.4, "note"?: "…" }`. Sending again while it waits changes that request. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return apiHandler(async () => {
    const siteId = await reviewWriteSite(request, (await context.params).id);
    if (siteId instanceof Response) return siteId;
    const body = await apiJsonBody(request);
    if (body instanceof Response) return body;
    return apiPinMoveResult(await askPinMove({ siteId, lat: body.lat, lon: body.lon, note: body.note }));
  });
}
