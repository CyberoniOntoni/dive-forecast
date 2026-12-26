/**
 * Why getBoatRoute (lib/actions.ts) refuses a request. Kept here, out of the "use server" file, so the JSON API can
 * tell these refusals (400) from a failure (500).
 */
export const ROUTE_BAD_POSITION = "Bad position";
export const ROUTE_OUTSIDE = "Routes start in the Maldives";
export const ROUTE_BAD_DESTINATION = "Bad destination";

export const ROUTE_LIMITED = "Too many boat routes at once";
/** How long a visitor over the limit is asked to wait, seconds (wrangler.jsonc BOAT_ROUTES counts by the minute). */
export const ROUTE_LIMITED_RETRY_S = 60;
