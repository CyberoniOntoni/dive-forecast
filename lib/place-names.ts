/**
 * The map's "Place names" overlay: atoll names zoomed out, island names zoomed in. The names are a static file,
 * public/overlays/place-names.json (npm run place-names), read by the web map (lib/map-layers.ts) and the Android app
 * (domain/PlaceNames.kt), so both show the same names at the same zooms.
 */

export const PLACE_NAMES_PATH = "/overlays/place-names.json";

/** `areaHa` is the atoll's (or its part of a shared outline's) size, so the bigger atoll's name wins where two collide. */
export type AtollName = { name: string; lat: number; lon: number; areaHa?: number };

/** `minZoom` is the web map's (Leaflet) zoom from which the name shows; the app's MapLibre zoom is one less. */
export type IslandName = { name: string; lat: number; lon: number; areaHa: number; minZoom: number };

export type PlaceNames = { attribution: string; atolls: AtollName[]; islands: IslandName[] };

/** Atoll names show below this (web) zoom and island names from it, so the two never crowd each other. */
export const ISLAND_NAMES_FROM_ZOOM = 11;

/**
 * The zoom an island's name first shows at, by its size: the big islands (Malé, Hulhumalé, the local islands of the
 * south) as soon as island names show, ones over 10 ha (most resort and local islands) a step in, the rest (sandbanks
 * and islets) once an atoll's corner fills the screen.
 */
export function islandMinZoom(areaHa: number): number {
  if (areaHa >= 100) return ISLAND_NAMES_FROM_ZOOM;
  if (areaHa >= 10) return ISLAND_NAMES_FROM_ZOOM + 1;
  return ISLAND_NAMES_FROM_ZOOM + 2;
}

/**
 * Whether every character is one the Android map's font draws (public/map-fonts: printable Latin-1, Latin Extended-A,
 * and the dashes and quotes of General Punctuation), so a name never shows with holes. Control characters and names in
 * Thaana script are left out this way.
 */
export function drawableName(name: string): boolean {
  if (!name.trim()) return false;
  for (const char of name) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return false;
    if (code <= 0x17f) continue;
    if (code >= 0x2010 && code <= 0x2027) continue;
    return false;
  }
  return true;
}

/**
 * The names a map at `zoom` shows, biggest first (the order the label placement keeps them in when they collide). A file
 * with no island names (one made with `--atolls-only` before any island run) keeps the atoll names at every zoom, so
 * zooming in never empties the map of names.
 */
export function namesAtZoom(names: Pick<PlaceNames, "atolls" | "islands">, zoom: number): (AtollName | IslandName)[] {
  if (zoom < ISLAND_NAMES_FROM_ZOOM || names.islands.length === 0) {
    return [...names.atolls].sort((a, b) => (b.areaHa ?? 0) - (a.areaHa ?? 0));
  }
  return names.islands.filter((island) => island.minZoom <= zoom).sort((a, b) => b.areaHa - a.areaHa);
}

export function isAtollName(name: AtollName | IslandName): name is AtollName {
  return !("minZoom" in name);
}

export type ScreenPoint = { x: number; y: number };
export type LabelSize = { width: number; height: number };

/**
 * Keeps the labels that fit on screen without touching one already kept, in the order given (so the first win), each
 * centred on its point and `gap` px clear of the others. A label hanging off the screen's edge is left out too: it would
 * only show part of a name.
 */
export function placeLabels<T extends { lat: number; lon: number }>(
  items: readonly T[],
  project: (lat: number, lon: number) => ScreenPoint,
  size: (item: T) => LabelSize,
  screen: LabelSize,
  gap = 6,
): T[] {
  const kept: { item: T; left: number; top: number; right: number; bottom: number }[] = [];
  for (const item of items) {
    const at = project(item.lat, item.lon);
    const { width, height } = size(item);
    const box = { left: at.x - width / 2, top: at.y - height / 2, right: at.x + width / 2, bottom: at.y + height / 2 };
    if (box.left < 0 || box.top < 0 || box.right > screen.width || box.bottom > screen.height) continue;
    const clash = kept.some(
      (other) =>
        box.left < other.right + gap && other.left < box.right + gap && box.top < other.bottom + gap && other.top < box.bottom + gap,
    );
    if (!clash) kept.push({ item, ...box });
  }
  return kept.map((entry) => entry.item);
}
