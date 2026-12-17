import type { LayerGroup, Map as LeafletMap } from "leaflet";
import {
  ISLAND_NAMES_FROM_ZOOM,
  PLACE_NAMES_PATH,
  isAtollName,
  labelLines,
  namesAtZoom,
  placeLabels,
  type AtollName,
  type IslandName,
  type LabelSize,
  type PlaceNameKind,
  type PlaceNames,
  type ScreenBox,
} from "./place-names";

type LeafletLib = typeof import("leaflet");

/** The credit while island names show (the atoll names are the catalog's own). */
export const PLACE_NAMES_CREDIT = 'Island names &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

/**
 * A label's box on screen, a little generous so names keep apart: the island names at 12 px in sand-coloured italics,
 * the atoll names at 12 px in blue capitals spaced out (components/map-style.ts .dive-place-label), 18 px a line. Both
 * are styled apart from the dive sites' white names, so a place name is never taken for a site.
 */
export function labelSize(name: AtollName | IslandName): LabelSize {
  const perChar = isAtollName(name) ? 9.7 : 7.2;
  const lines = labelLines(name);
  const longest = Math.max(...lines.map((line) => line.length));
  return { width: Math.ceil(longest * perChar) + 8, height: 18 * lines.length };
}

function escapeText(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

export type PlaceNameLayers = {
  /** The "Atoll names" and "Island names" overlays. */
  layers: Record<PlaceNameKind, LayerGroup>;
  /** Lays the names out again: the pins moved (new pins, or the bubbles split or merged after a zoom). */
  redraw: () => void;
};

/**
 * The map's two name layers (lib/place-names.ts), drawn under the pins. A name that would touch one already placed
 * (biggest first) moves just above or below its point, or is left out, so names never pile up. Island names also make
 * way for the pins (`keepClear`: the boxes of the pins on screen), so none hides under a pin; atoll names keep to
 * their lagoons, where zoomed out the sites merge into bubbles. One names file serves both layers: fetched once, when
 * either first shows (again on the next move after a failure, but not after a 404 until a layer is switched on again).
 */
export function placeNameLayers(L: LeafletLib, map: LeafletMap, keepClear: () => readonly ScreenBox[] = () => []): PlaceNameLayers {
  const layers: Record<PlaceNameKind, LayerGroup> = { atolls: L.layerGroup(), islands: L.layerGroup() };
  const kinds = Object.keys(layers) as PlaceNameKind[];
  // OpenStreetMap is credited only while island names show, not for the catalog's atoll names. Added once the file
  // loads, so it lists after the data credit (Android's MapLayers.credits keeps the same order).
  let credited = false;
  const credit = (on: boolean) => {
    if (on === credited) return;
    credited = on;
    if (on) map.attributionControl?.addAttribution(PLACE_NAMES_CREDIT);
    else map.attributionControl?.removeAttribution(PLACE_NAMES_CREDIT);
  };
  let names: Promise<PlaceNames | null> | null = null;
  // The server has no names file (404): not asked again until a layer is switched on again, as the app does.
  let missing = false;

  const load = () => {
    names ??= fetch(PLACE_NAMES_PATH)
      .then((response) => {
        if (response.status === 404) missing = true;
        return response.ok ? (response.json() as Promise<PlaceNames>) : null;
      })
      .catch(() => null)
      .then((body) => {
        if (!body) names = null; // try again on the next move
        return body;
      });
    return names;
  };

  const draw = async () => {
    const shown = kinds.filter((kind) => map.hasLayer(layers[kind]));
    if (shown.length === 0 || missing) return;
    const body = await load();
    if (!body) return;
    credit(map.hasLayer(layers.islands) && body.islands.some((island) => island.name.trim() !== ""));
    const size = map.getSize();
    const zoom = map.getZoom();
    // Only island names make way for the pins: an atoll's name sits in its lagoon, where zoomed out its sites merge into
    // bubbles, and stays there under them.
    // Measured only where island names show: zoomed out it would measure every pin on each move for nothing.
    const clear = map.hasLayer(layers.islands) && zoom >= ISLAND_NAMES_FROM_ZOOM ? keepClear() : [];
    for (const kind of kinds) {
      const group = layers[kind];
      group.clearLayers();
      if (!map.hasLayer(group)) continue;
      const placed = placeLabels(
        namesAtZoom(body, kind, zoom),
        (lat, lon) => map.latLngToContainerPoint([lat, lon]),
        labelSize,
        { width: size.x, height: size.y },
        kind === "islands" ? clear : [],
      );
      for (const { item, dy } of placed) group.addLayer(label(L, item, dy));
    }
  };

  const redraw = () => void draw();
  let listening = false;
  for (const kind of kinds) {
    layers[kind].on("add", () => {
      missing = false;
      if (!listening) map.on("moveend", redraw);
      listening = true;
      redraw();
    });
    layers[kind].on("remove", () => {
      layers[kind].clearLayers();
      if (kinds.some((other) => map.hasLayer(layers[other]))) {
        if (kind === "islands") credit(false);
        return;
      }
      map.off("moveend", redraw);
      listening = false;
      credit(false);
    });
  }
  return { layers, redraw };
}

/** One name, centred `dy` px below its point (above where negative), under the pins and their names (as the grid's labels). */
function label(L: LeafletLib, name: AtollName | IslandName, dy: number) {
  const { width, height } = labelSize(name);
  return L.marker([name.lat, name.lon], {
    icon: L.divIcon({
      className: isAtollName(name) ? "dive-place-label dive-place-atoll" : "dive-place-label",
      // One span, so the label's flex box centres the lines as one block.
      html: `<span>${labelLines(name).map(escapeText).join("<br>")}</span>`,
      iconSize: [width, height],
      iconAnchor: [width / 2, height / 2 - dy],
    }),
    interactive: false,
    keyboard: false,
    zIndexOffset: -900,
  });
}
