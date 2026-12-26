/** A Maldives wall hour as the sheltered-water layer takes it: `YYYY-MM-DDTHH:00`. */
export const WALL_HOUR = /^\d{4}-\d{2}-\d{2}T\d{2}:00$/;

/**
 * The widest view (degrees, either way) the API serves the layer for: a tablet at the app's lowest shelter zoom. The
 * web map asks only from zoom 8, where a laptop screen shows about 5 degrees across.
 */
export const SHELTER_MAX_VIEW_DEG = 10;

/** What the API's 429 says to wait before the layer is asked for again. */
export const SHELTER_RETRY_SECONDS = 20;

/** Thrown when a visitor asks for the layer more often than SHELTER_VIEWS allows (wrangler.jsonc). */
export class ShelterLimited extends Error {
  override readonly name = "ShelterLimited";
  constructor() {
    super("The map was asked for many times at once. Try again in a moment.");
  }
}

export const isShelterLimited = (error: unknown): error is ShelterLimited => error instanceof Error && error.name === "ShelterLimited";
