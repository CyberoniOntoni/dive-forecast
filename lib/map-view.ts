/**
 * The map's view and what the map page keeps per browser tab (where it was, whether the list is open), plus the last
 * view in this browser for the next visit. The Navigate
 * tab's address and saved destination are in navigate-tab.ts.
 */

/** The map's visible area, as the site list uses it. */
export type MapView = { south: number; west: number; north: number; east: number };

/** True when the point is inside the view. Edges count as inside. */
export function inView(lat: number, lon: number, view: MapView): boolean {
  return lat >= view.south && lat <= view.north && lon >= view.west && lon <= view.east;
}

/** "25 sites", or "7 of 38 sites in view" once the view leaves some out. */
export function siteCountLabel(inViewCount: number, total: number): string {
  const noun = total === 1 ? "site" : "sites";
  if (inViewCount === total) return `${total} ${noun}`;
  return `${inViewCount} of ${total} ${noun} in view`;
}

/**
 * Where the map was, so coming back from a site page opens it there again. Kept for the tab, and for the browser too, so
 * a later visit opens where the diver last looked; a first visit opens on the Malé area (FIRST_VIEW).
 */
export type SavedMapView = { lat: number; lon: number; zoom: number };

const VIEW_KEY = "dive-current:map-view";
const SHEET_KEY = "dive-current:sheet-open";
const HOUR_KEY = "dive-current:map-hour";

type SessionLike = Pick<Storage, "getItem" | "setItem">;

/** The tab's sessionStorage, or undefined where it is missing or blocked (private windows, previews). */
export function tabStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** The browser's localStorage, kept between visits; undefined where it is missing or blocked. */
export function visitStorage(): Pick<Storage, "getItem" | "setItem"> | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * A first visit's view: round Malé at the zoom where pins stop clustering, so the map opens on arrows rather than on
 * numbered bubbles over the whole country. It takes in the south of North Malé and Vaadhoo Kandu, where most visiting
 * divers start; zooming out shows every atoll.
 */
export const FIRST_VIEW: SavedMapView = { lat: 4.12, lon: 73.47, zoom: 11 };

/** This tab's view, else the last one in this browser, else null (the caller then uses FIRST_VIEW). */
export function loadStartView(
  tab: SessionLike | undefined = tabStorage(),
  visit: SessionLike | undefined = visitStorage(),
): SavedMapView | null {
  return loadMapView(tab) ?? loadMapView(visit);
}

/** Saves the view for this tab and for later visits. */
export function saveStartView(
  view: SavedMapView,
  tab: SessionLike | undefined = tabStorage(),
  visit: SessionLike | undefined = visitStorage(),
): void {
  saveMapView(view, tab);
  saveMapView(view, visit);
}

export function parseMapView(raw: string | null | undefined): SavedMapView | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<SavedMapView>;
    const { lat, lon, zoom } = value;
    if (typeof lat !== "number" || typeof lon !== "number" || typeof zoom !== "number") return null;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(zoom)) return null;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || zoom < 0 || zoom > 22) return null;
    return { lat, lon, zoom };
  } catch {
    return null;
  }
}

/** The view saved in the given storage (this tab's by default), or null when there is none or storage fails. */
export function loadMapView(storage: SessionLike | undefined = tabStorage()): SavedMapView | null {
  try {
    return parseMapView(storage?.getItem(VIEW_KEY));
  } catch {
    return null;
  }
}

export function saveMapView(view: SavedMapView, storage: SessionLike | undefined = tabStorage()): void {
  try {
    storage?.setItem(VIEW_KEY, JSON.stringify(view));
  } catch {
    // Blocked or full storage: the map opens on FIRST_VIEW (or the archipelago) next time.
  }
}

/** Whether the phone list was open, so it comes back as it was. False when unknown. */
export function loadSheetOpen(storage: SessionLike | undefined = tabStorage()): boolean {
  try {
    return storage?.getItem(SHEET_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveSheetOpen(open: boolean, storage: SessionLike | undefined = tabStorage()): void {
  try {
    storage?.setItem(SHEET_KEY, open ? "true" : "false");
  } catch {
    // Blocked storage: the list starts closed next time.
  }
}

/** The wall hour picked on the map, kept for the tab; null when it shows now (or storage fails). */
export function loadMapHour(storage: SessionLike | undefined = tabStorage()): string | null {
  try {
    const kept = storage?.getItem(HOUR_KEY);
    return kept && /^\d{4}-\d{2}-\d{2}T\d{2}:00(\|\d{4}-\d{2}-\d{2}T\d{2}:00)?$/.test(kept) ? kept : null;
  } catch {
    return null;
  }
}

/** A picked hour with what now was when it was picked, as loadMapHour and saveMapHour keep it. */
export function pickOf(hour: string, now: string): string {
  return `${hour}|${now}`;
}

/**
 * The hour of a pick (pickOf), or null once it is over: an hour picked ahead is now when the clock reaches it, and the
 * map stays on now from then on. One picked when it had already passed stays picked.
 */
export function stillPicked(kept: string | null, now: string): string | null {
  if (kept == null) return null;
  const [hour, at = ""] = kept.split("|");
  return hour === now || (at < hour && hour < now) ? null : hour;
}

export function saveMapHour(hour: string | null, storage: SessionLike | undefined = tabStorage()): void {
  try {
    storage?.setItem(HOUR_KEY, hour ?? "");
  } catch {
    // Blocked storage: the map opens on now next time.
  }
}

/** "Show on map" zooms at least this close: pins stop clustering from zoom 11, and a site is easy to pick out at 13. */
export const SPOTLIGHT_ZOOM = 13;

/** The zoom to show one site at: never zooms out when the map is already closer. */
export function spotlightZoom(currentZoom: number): number {
  return Number.isFinite(currentZoom) ? Math.max(currentZoom, SPOTLIGHT_ZOOM) : SPOTLIGHT_ZOOM;
}
