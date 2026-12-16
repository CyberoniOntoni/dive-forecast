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

/**
 * A label's box on screen, a little generous so names keep apart: the island names at 12 px, the atoll names at 12 px
 * in capitals spaced out (components/map-style.ts .dive-place-label).
 */
export function labelSize(name: AtollName | IslandName): LabelSize {
  const perChar = isAtollName(name) ? 9.2 : 6.9;
  return { width: Math.ceil(name.name.length * perChar) + 8, height: 18 };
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
            html: escapeText(name.name),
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
