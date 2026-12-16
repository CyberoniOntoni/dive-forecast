import type { LayerGroup, Map as LeafletMap } from "leaflet";
import {
  PLACE_NAMES_PATH,
  isAtollName,
  namesAtZoom,
  placeLabels,
  type AtollName,
  type IslandName,
  type LabelSize,
  type PlaceNames,
} from "./place-names";

type LeafletLib = typeof import("leaflet");

/** The credit while the names file holds island names (the atoll names are the catalog's own). */
export const PLACE_NAMES_CREDIT = 'Island names &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

/** Atoll names longer than this are drawn on two lines, as the app wraps them, so they fit on a phone. */
const ATOLL_LINE_CHARS = 16;

/**
 * The lines a label is drawn on: one, or for a long atoll name two, split at the space nearest its middle ("Thiladhunmathi
 * and" / "Miladhunmadulu").
 */
export function labelLines(name: AtollName | IslandName): string[] {
  const text = name.name;
  if (!isAtollName(name) || text.length <= ATOLL_LINE_CHARS) return [text];
  let split = -1;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === " " && (split < 0 || Math.abs(index - text.length / 2) < Math.abs(split - text.length / 2))) split = index;
  }
  return split < 0 ? [text] : [text.slice(0, split), text.slice(split + 1)];
}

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

/**
 * The "Place names" overlay: atoll names zoomed out, island names zoomed in (lib/place-names.ts), drawn under the pins.
 * The names file is fetched once, when the overlay first shows (again on the next move after a failure, but not after a
 * 404 until the overlay is switched on again). On every move the names in view are laid out again,
 * biggest first, and a name that would touch one already placed is left out, so they never pile up.
 */
export function placeNamesLayer(L: LeafletLib, map: LeafletMap): LayerGroup {
  const group = L.layerGroup();
  // OpenStreetMap is credited only while its island names are in the file, not for the catalog's atoll names alone.
  // Added once the file loads, so it lists after the data credit (Android's MapLayers.credits keeps the same order).
  let credited = false;
  const credit = (on: boolean) => {
    if (on === credited) return;
    credited = on;
    if (on) map.attributionControl?.addAttribution(PLACE_NAMES_CREDIT);
    else map.attributionControl?.removeAttribution(PLACE_NAMES_CREDIT);
  };
  let names: Promise<PlaceNames | null> | null = null;
  // The server has no names file (404): not asked again until the overlay is switched off and on, as the app does.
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
    if (!map.hasLayer(group) || missing) return;
    const body = await load();
    if (!body || !map.hasLayer(group)) return;
    credit(body.islands.some((island) => island.name.trim() !== ""));
    const size = map.getSize();
    const wanted = namesAtZoom(body, map.getZoom());
    const shown = placeLabels(
      wanted,
      (lat, lon) => map.latLngToContainerPoint([lat, lon]),
      labelSize,
      { width: size.x, height: size.y },
    );
    group.clearLayers();
    for (const name of shown) {
      const { width, height } = labelSize(name);
      const atoll = isAtollName(name);
      group.addLayer(
        L.marker([name.lat, name.lon], {
          icon: L.divIcon({
            className: atoll ? "dive-place-label dive-place-atoll" : "dive-place-label",
            // One span, so the label's flex box centres the lines as one block.
            html: `<span>${labelLines(name).map(escapeText).join("<br>")}</span>`,
            iconSize: [width, height],
            iconAnchor: [width / 2, height / 2],
          }),
          interactive: false,
          keyboard: false,
          // Under the pins and their names, as the grid's labels.
          zIndexOffset: -900,
        }),
      );
    }
  };

  const redraw = () => void draw();
  group.on("add", () => {
    missing = false;
    map.on("moveend", redraw);
    redraw();
  });
  group.on("remove", () => {
    map.off("moveend", redraw);
    group.clearLayers();
    credit(false);
  });
  return group;
}
