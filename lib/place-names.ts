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
 * The characters the Android map's font has a glyph for (public/map-fonts/open-sans-semibold, read from its .pbf files):
 * printable ASCII, Latin-1 and Latin Extended-A, and the dashes, quotes, bullets and ellipsis of General Punctuation.
 * Of its few other glyphs, none is one a name needs.
 */
const DRAWABLE: readonly (readonly [number, number])[] = [
  [0x20, 0x7e],
  [0xa0, 0x17f],
  [0x2013, 0x2015],
  [0x2017, 0x201e],
  [0x2020, 0x2022],
  [0x2026, 0x2026],
];

/**
 * Whether every character is one the Android map's font draws, so a name never shows with holes. Control characters,
 * hyphens the font lacks (U+2010, U+2011) and names in Thaana script are left out this way.
 */
export function drawableName(name: string): boolean {
  if (!name.trim()) return false;
  for (const char of name) {
    const code = char.codePointAt(0) ?? 0;
    if (!DRAWABLE.some(([low, high]) => code >= low && code <= high)) return false;
  }
  return true;
}

/**
 * The names a map at `zoom` shows, biggest first (the order the label placement keeps them in when they collide). A file
 * with no island names (one made with `--atolls-only` before any island run) keeps the atoll names at every zoom, so
 * zooming in never empties the map of names. Blank names are left out, as the Android app does.
 */
export function namesAtZoom(names: Pick<PlaceNames, "atolls" | "islands">, zoom: number): (AtollName | IslandName)[] {
  const islands = names.islands.filter((island) => island.name.trim());
  if (zoom < ISLAND_NAMES_FROM_ZOOM || islands.length === 0) {
    return names.atolls.filter((atoll) => atoll.name.trim()).sort((a, b) => (b.areaHa ?? 0) - (a.areaHa ?? 0));
  }
  return islands.filter((island) => islandShownFrom(island) <= zoom).sort((a, b) => b.areaHa - a.areaHa);
}

/** The zoom an island name shows from: the file's, kept to the three steps (the Android app keeps it the same way). */
export function islandShownFrom(island: Pick<IslandName, "minZoom">): number {
  return Math.min(Math.max(island.minZoom, ISLAND_NAMES_FROM_ZOOM), ISLAND_NAMES_FROM_ZOOM + 2);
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
