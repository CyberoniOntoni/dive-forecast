/**
 * The map's two name layers: "Atoll names" zoomed out and "Island names" zoomed in, each switched on or off on its own.
 * The names are a static file, public/overlays/place-names.json (npm run place-names), read by the web map
 * (lib/place-names-layer.ts) and the Android app (domain/PlaceNames.kt), so both show the same names at the same zooms.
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

/** The two name layers: the atolls' names and the islands'. */
export type PlaceNameKind = "atolls" | "islands";

/**
 * The names of one layer a map at `zoom` shows, biggest first (the order the label placement keeps them in when they
 * collide): atoll names below ISLAND_NAMES_FROM_ZOOM, island names from it, each from its own zoom. Blank names are left
 * out, as the Android app does.
 */
export function namesAtZoom(names: Pick<PlaceNames, "atolls" | "islands">, kind: PlaceNameKind, zoom: number): (AtollName | IslandName)[] {
  if (kind === "atolls") {
    if (zoom >= ISLAND_NAMES_FROM_ZOOM) return [];
    return names.atolls.filter((atoll) => atoll.name.trim()).sort((a, b) => (b.areaHa ?? 0) - (a.areaHa ?? 0));
  }
  if (zoom < ISLAND_NAMES_FROM_ZOOM) return [];
  return names.islands
    .filter((island) => island.name.trim() && islandShownFrom(island) <= zoom)
    .sort((a, b) => b.areaHa - a.areaHa);
}

/** The zoom an island name shows from: the file's, kept to the three steps (the Android app keeps it the same way). */
export function islandShownFrom(island: Pick<IslandName, "minZoom">): number {
  return Math.min(Math.max(island.minZoom, ISLAND_NAMES_FROM_ZOOM), ISLAND_NAMES_FROM_ZOOM + 2);
}

export function isAtollName(name: AtollName | IslandName): name is AtollName {
  return !("minZoom" in name);
}

/** Atoll names longer than this are drawn on two lines (the app splits them the same way); island names never are. */
export const ONE_LINE_CHARS = 16;

/**
 * The lines a name is drawn on: one, or for a long atoll name two, split at the space nearest its middle
 * ("Thiladhunmathi and" / "Miladhunmadulu").
 */
export function labelLines(name: AtollName | IslandName): string[] {
  const text = name.name;
  if (!isAtollName(name) || text.length <= ONE_LINE_CHARS) return [text];
  let split = -1;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === " " && (split < 0 || Math.abs(index - text.length / 2) < Math.abs(split - text.length / 2))) split = index;
  }
  return split < 0 ? [text] : [text.slice(0, split), text.slice(split + 1)];
}

export type ScreenPoint = { x: number; y: number };
/** A box on screen, in px from the map's top left corner. */
export type ScreenBox = { left: number; top: number; right: number; bottom: number };
export type LabelSize = { width: number; height: number };

/**
 * How far a label may move off its point, in px: past a pin's or a bubble's half width (22 px) and the 6 px gap labels
 * keep, so a name whose point a
 * pin covers (a lagoon's middle, where an atoll's sites merge into one bubble) can sit just above or below it. The app's
 * map moves its names as far (domain/PlaceNames.kt LABEL_SHIFT_EM).
 */
export const LABEL_SHIFT_PX = 28;

/**
 * Keeps the labels that fit on screen without touching one already kept or anything in `keepClear` (the dive pins and
 * their bubbles, which always win), in the order given (so the first win), each `gap` px clear of the others. A label
 * sits centred on its point, else just above it, else just below it (its near edge LABEL_SHIFT_PX off the point), the
 * first of these that is clear; with none clear it is left out. A label hanging off the screen's edge is left out too:
 * it would only show part of a name.
 */
export function placeLabels<T extends { lat: number; lon: number }>(
  items: readonly T[],
  project: (lat: number, lon: number) => ScreenPoint,
  size: (item: T) => LabelSize,
  screen: LabelSize,
  keepClear: readonly ScreenBox[] = [],
  gap = 6,
): { item: T; dy: number }[] {
  const kept: { item: T; dy: number; box: ScreenBox }[] = [];
  const touches = (box: ScreenBox, other: ScreenBox) =>
    box.left < other.right + gap && other.left < box.right + gap && box.top < other.bottom + gap && other.top < box.bottom + gap;
  const clear = (box: ScreenBox) =>
    box.left >= 0 &&
    box.top >= 0 &&
    box.right <= screen.width &&
    box.bottom <= screen.height &&
    !keepClear.some((other) => touches(box, other)) &&
    !kept.some((other) => touches(box, other.box));
  for (const item of items) {
    const at = project(item.lat, item.lon);
    const { width, height } = size(item);
    const shift = height / 2 + LABEL_SHIFT_PX;
    for (const dy of [0, -shift, shift]) {
      const box = { left: at.x - width / 2, top: at.y + dy - height / 2, right: at.x + width / 2, bottom: at.y + dy + height / 2 };
      if (!clear(box)) continue;
      kept.push({ item, dy, box });
      break;
    }
  }
  return kept.map(({ item, dy }) => ({ item, dy }));
}
