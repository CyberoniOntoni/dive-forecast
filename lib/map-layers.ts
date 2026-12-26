import type { Control, Layer, LayerGroup, Map as LeafletMap } from "leaflet";
import {
  ATLAS_CREDIT,
  ATLAS_OVERLAYS,
  decodeRing,
  type AtlasOverlay,
  type AtlasTile,
  type AtlasTileEntry,
} from "./atlas-overlays";
import type { ScreenBox } from "./place-names";
import { placeNameLayers, type PlaceNameLayers } from "./place-names-layer";
import { flowLayer, type FlowArrows, type FlowLayer, type FlowSource } from "./flow-layer";
import { shelterLayer, type ShelterLayer, type ShelterSource } from "./shelter-layer";

type LeafletLib = typeof import("leaflet");

/**
 * Map layers a viewer can switch. One base at a time; every overlay on or off on its own.
 * The dive pins are not a layer here: they are always on.
 */
export type BaseId = "satellite" | "street" | "none";
export type OverlayId =
  | "seamarks"
  | "reefZones"
  | "bottomTypes"
  | "reefOutline"
  | "shelter"
  | "flow"
  | "grid"
  | "atollNames"
  | "islandNames";

export type LayerChoice = { base: BaseId; overlays: Record<OverlayId, boolean> };

export const BASE_LAYERS: readonly { id: BaseId; label: string }[] = [
  { id: "satellite", label: "Satellite" },
  { id: "street", label: "Street map" },
  { id: "none", label: "None" },
];

/** A heading in the layer menu over the overlays that share it, which come last and together. */
export type OverlayGroup = "reef";
export const OVERLAY_GROUPS: Record<OverlayGroup, string> = { reef: "Reef map (Allen Coral Atlas)" };

export const OVERLAYS: readonly { id: OverlayId; label: string; defaultOn: boolean; group?: OverlayGroup }[] = [
  { id: "seamarks", label: "Seamarks", defaultOn: true },
  { id: "shelter", label: "Sheltered water", defaultOn: false },
  { id: "flow", label: "Current flow", defaultOn: true },
  { id: "grid", label: "Coordinate grid", defaultOn: true },
  { id: "atollNames", label: "Atoll names", defaultOn: true },
  { id: "islandNames", label: "Island names", defaultOn: true },
  { id: "reefOutline", label: "Reef outline", defaultOn: false, group: "reef" },
  { id: "reefZones", label: "Reef zones", defaultOn: false, group: "reef" },
  { id: "bottomTypes", label: "Bottom types", defaultOn: false, group: "reef" },
];

export const DEFAULT_LAYER_CHOICE: LayerChoice = {
  base: "satellite",
  overlays: Object.fromEntries(OVERLAYS.map((item) => [item.id, item.defaultOn])) as Record<OverlayId, boolean>,
};

/**
 * Bumped to start every viewer from the current defaults once. v2: the first release saved its defaults on every page
 * load. v3 (Dec 2026, on the owner's ask): a one-off reset with the depth layers' removal, so viewers who had switched
 * satellite, current flow or the grid off see them on again.
 */
export const LAYER_STORAGE_KEY = "dive-current:map-layers:v3";

const OPENSEAMAP = '&copy; <a href="https://www.openseamap.org/">OpenSeaMap</a> contributors';

/** A stored choice, checked field by field. Anything unknown or malformed falls back to the default. */
export function parseLayerChoice(raw: string | null | undefined): LayerChoice {
  const choice: LayerChoice = { base: DEFAULT_LAYER_CHOICE.base, overlays: { ...DEFAULT_LAYER_CHOICE.overlays } };
  if (!raw) return choice;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return choice;
  }
  if (!parsed || typeof parsed !== "object") return choice;
  const { base, overlays } = parsed as { base?: unknown; overlays?: unknown };
  if (BASE_LAYERS.some((item) => item.id === base)) choice.base = base as BaseId;
  if (overlays && typeof overlays === "object") {
    for (const item of OVERLAYS) {
      const value = (overlays as Record<string, unknown>)[item.id];
      if (typeof value === "boolean") choice.overlays[item.id] = value;
    }
    // The one "Place names" overlay before it split in two: its choice carries over to both, until each is picked.
    const names = (overlays as Record<string, unknown>).names;
    if (typeof names === "boolean") {
      for (const id of ["atollNames", "islandNames"] as const) {
        if (typeof (overlays as Record<string, unknown>)[id] !== "boolean") choice.overlays[id] = names;
      }
    }
  }
  return choice;
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

/** The browser's localStorage, or undefined where it is missing or blocked (private windows, previews). */
function browserStorage(): StorageLike | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/** This viewer's saved layers. Storage is a convenience: any failure just gives the defaults. */
export function readLayerChoice(storage: StorageLike | undefined = browserStorage()): LayerChoice {
  try {
    return parseLayerChoice(storage?.getItem(LAYER_STORAGE_KEY));
  } catch {
    return parseLayerChoice(null);
  }
}

export function saveLayerChoice(choice: LayerChoice, storage: StorageLike | undefined = browserStorage()): void {
  try {
    storage?.setItem(LAYER_STORAGE_KEY, JSON.stringify(choice));
  } catch {
    // Blocked or full storage: the choice lasts for this visit only.
  }
}

/** Grid spacings in degrees, coarse to fine: 10°, 5°, 2°, 1°, 30′, 10′, 5′, 2′, 1′. */
const GRID_STEPS = [10, 5, 2, 1, 1 / 2, 1 / 6, 1 / 12, 1 / 30, 1 / 60];
const GRID_MAX_LINES = 8;

/** The finest spacing that keeps at most eight lines across the wider side of the view. */
export function gridStep(spanDeg: number): number {
  if (!(spanDeg > 0)) return GRID_STEPS[0];
  let chosen = GRID_STEPS[0];
  for (const step of GRID_STEPS) {
    if (spanDeg / step <= GRID_MAX_LINES) chosen = step;
  }
  return chosen;
}

/** Multiples of `step` from `from` to `to`, rounded to the second so 10′ lines don't drift. */
export function gridValues(from: number, to: number, step: number): number[] {
  const values: number[] = [];
  for (let index = Math.ceil(from / step - 1e-9); index * step <= to + 1e-9; index += 1) {
    values.push(Math.round(index * step * 3600) / 3600);
  }
  return values;
}

/** Degrees and minutes, the way charts label them: 4°10′N, 0°36′S, 73°30′E. The equator and meridian 0 have no letter. */
export function formatGridLabel(value: number, axis: "lat" | "lon"): string {
  const totalMinutes = Math.round(Math.abs(value) * 60);
  const degrees = Math.floor(totalMinutes / 60);
  const minutes = String(totalMinutes % 60).padStart(2, "0");
  const hemisphere = totalMinutes === 0 ? "" : axis === "lat" ? (value > 0 ? "N" : "S") : value > 0 ? "E" : "W";
  return `${degrees}°${minutes}′${hemisphere}`;
}

/**
 * An Allen Coral Atlas overlay (reef zones, bottom types or reef outline) from its static tiles under
 * public/overlays (npm run atlas-overlays). Only the tiles in view are fetched, each once, from the overlay's
 * minimum zoom, and drawn on one canvas under the pins. A legend shows while the overlay is on.
 */
function atlasLayer(L: LeafletLib, map: LeafletMap, overlay: AtlasOverlay): LayerGroup {
  const group = L.layerGroup([], { attribution: ATLAS_CREDIT });
  const renderer = L.canvas({ padding: 0.3 });
  const built = new Map<string, LayerGroup>();
  const requested = new Set<string>();
  let index: Promise<AtlasTileEntry[]> | null = null;
  const legend = atlasLegend(L, map, overlay);

  const tileIndex = () => {
    index ??= readJson<{ tiles?: AtlasTileEntry[] }>(`${overlay.path}/index.json`)
      .then((body) => body.tiles ?? [])
      .catch(() => {
        index = null; // try again on the next move
        return [];
      });
    return index;
  };

  const style = (classIndex: number) => {
    const color = overlay.classes[classIndex]?.color ?? "#ffffff";
    return overlay.outline
      ? { renderer, color, weight: 1.5, opacity: 0.9, fill: false, interactive: false }
      : { renderer, stroke: false, fillColor: color, fillOpacity: 0.55, interactive: false };
  };

  const buildTile = (shapes: AtlasTile): LayerGroup =>
    L.layerGroup(shapes.map(([classIndex, ...rings]) => L.polygon(rings.map(decodeRing), style(classIndex))));

  const refresh = async () => {
    if (!map.hasLayer(group)) return;
    const zoomedIn = map.getZoom() >= overlay.minZoom;
    legend.setZoomedIn(zoomedIn);
    const view = map.getBounds();
    const tiles = zoomedIn ? await tileIndex() : [];
    const wanted = new Set(
      tiles
        .filter((tile) => tile.north >= view.getSouth() && tile.south <= view.getNorth() && tile.east >= view.getWest() && tile.west <= view.getEast())
        .map((tile) => tile.file),
    );
    for (const [file, layer] of built) {
      if (wanted.has(file)) group.addLayer(layer);
      else group.removeLayer(layer);
    }
    for (const file of wanted) {
      if (requested.has(file)) continue;
      requested.add(file);
      readJson<AtlasTile>(`${overlay.path}/${file}`)
        .then((shapes) => {
          built.set(file, buildTile(shapes));
          if (map.hasLayer(group)) void refresh();
        })
        .catch(() => requested.delete(file)); // try again on the next move
    }
  };

  group.on("add", () => {
    legend.show();
    map.on("moveend", refresh);
    void refresh();
  });
  group.on("remove", () => {
    legend.hide();
    map.off("moveend", refresh);
    group.clearLayers();
  });
  return group;
}

async function readJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return (await response.json()) as T;
}

/** A small key to an overlay's colours, with a hint to zoom in below its drawing zoom. */
function atlasLegend(L: LeafletLib, map: LeafletMap, overlay: AtlasOverlay) {
  let control: Control | null = null;
  let note: HTMLElement | null = null;
  return {
    show() {
      if (control) return;
      control = new L.Control({ position: "topright" });
      control.onAdd = () => {
        const box = L.DomUtil.create("div", "dive-atlas-legend");
        L.DomEvent.disableClickPropagation(box);
        const title = L.DomUtil.create("p", "dive-atlas-legend-title", box);
        title.textContent = overlay.title;
        note = L.DomUtil.create("p", "dive-atlas-legend-note", box);
        note.textContent = "Zoom in to see them";
        if (overlay.classes.length > 1) {
          const list = L.DomUtil.create("ul", "", box);
          for (const item of overlay.classes) {
            const row = L.DomUtil.create("li", "", list);
            const swatch = L.DomUtil.create("span", "dive-atlas-swatch", row);
            swatch.style.background = item.color;
            row.append(item.name);
          }
        }
        return box;
      };
      control.addTo(map);
    },
    hide() {
      control?.remove();
      control = null;
      note = null;
    },
    setZoomedIn(zoomedIn: boolean) {
      if (note) note.hidden = zoomedIn;
    },
  };
}

/** Thin lat/long lines for the visible area, redrawn as the map moves. Labels sit on the left and top edges. */
function coordinateGrid(L: LeafletLib, map: LeafletMap): LayerGroup {
  const group = L.layerGroup();
  const draw = () => {
    group.clearLayers();
    const bounds = map.getBounds();
    const south = Math.max(-85, bounds.getSouth());
    const north = Math.min(85, bounds.getNorth());
    const west = bounds.getWest();
    const east = bounds.getEast();
    const step = gridStep(Math.max(north - south, east - west));
    const line = { color: "#ffffff", opacity: 0.45, weight: 1, interactive: false };
    const label = (text: string, at: [number, number], anchor: [number, number]) =>
      L.marker(at, {
        icon: L.divIcon({ className: "dive-grid-label", html: text, iconSize: [64, 16], iconAnchor: anchor }),
        interactive: false,
        keyboard: false,
        zIndexOffset: -1000,
      });
    for (const lat of gridValues(south, north, step)) {
      group.addLayer(L.polyline([[lat, west], [lat, east]], line));
      group.addLayer(label(formatGridLabel(lat, "lat"), [lat, west], [-4, 16]));
    }
    for (const lon of gridValues(west, east, step)) {
      group.addLayer(L.polyline([[south, lon], [north, lon]], line));
      group.addLayer(label(formatGridLabel(lon, "lon"), [north, lon], [-4, -2]));
    }
  };
  group.on("add", () => {
    map.on("moveend", draw);
    draw();
  });
  group.on("remove", () => {
    map.off("moveend", draw);
    group.clearLayers();
  });
  return group;
}

function baseLayer(L: LeafletLib, id: BaseId): Layer {
  if (id === "satellite") {
    return L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 18,
      attribution: "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community",
    });
  }
  if (id === "street") {
    return L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    });
  }
  // No tiles: the map's own dark background, for the least clutter.
  return L.layerGroup();
}

function overlayLayer(
  L: LeafletLib,
  id: OverlayId,
  map: LeafletMap,
  shelter: ShelterLayer,
  flow: FlowLayer,
  names: PlaceNameLayers,
): Layer {
  switch (id) {
    case "seamarks":
      return L.tileLayer("https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png", { maxZoom: 18, attribution: OPENSEAMAP });
    case "reefZones":
    case "bottomTypes":
    case "reefOutline":
      return atlasLayer(L, map, ATLAS_OVERLAYS[id]);
    case "shelter":
      return shelter.layer;
    case "flow":
      return flow.layer;
    case "grid":
      return coordinateGrid(L, map);
    case "atollNames":
      return names.layers.atolls;
    case "islandNames":
      return names.layers.islands;
  }
}

/**
 * Adds the saved base and overlays, and a layer switcher under the zoom buttons that remembers what the viewer picks.
 * `pinBoxes` gives the boxes of the pins on screen, for the place names to keep clear of; `redrawNames` lays the names
 * out again once the pins have moved.
 */
export function addMapLayers(
  L: LeafletLib,
  map: LeafletMap,
  options: { shelter?: ShelterSource; flow?: FlowSource; pinBoxes?: () => readonly ScreenBox[] } = {},
): {
  readSea: (lat: number, lon: number) => boolean;
  setFlowArrows: (time: string, arrows: FlowArrows) => void;
  /** The hour picked for the map (null for now) and what now is, for the sheltered-water layer. */
  setSeaHour: (picked: string | null, now: string) => void;
  redrawNames: () => void;
} {
  const shelter = shelterLayer(L, map, options.shelter);
  const flow = flowLayer(L, map, options.flow);
  const names = placeNameLayers(L, map, options.pinBoxes);
  const choice = readLayerChoice();
  const bases: Record<string, Layer> = {};
  const overlays: Record<string, Layer> = {};
  const baseByLabel = new Map<string, BaseId>();
  const overlayByLabel = new Map<string, OverlayId>();

  for (const item of BASE_LAYERS) {
    const layer = baseLayer(L, item.id);
    bases[item.label] = layer;
    baseByLabel.set(item.label, item.id);
    if (item.id === choice.base) layer.addTo(map);
  }
  for (const item of OVERLAYS) {
    const layer = overlayLayer(L, item.id, map, shelter, flow, names);
    overlays[item.label] = layer;
    overlayByLabel.set(item.label, item.id);
    if (choice.overlays[item.id]) layer.addTo(map);
  }

  const switcher = groupedLayers(L, bases, overlays).addTo(map);
  // Leaflet closes the list only on mouse-out or a map click. For the keyboard: Escape closes it and puts focus back on
  // its button, and tabbing out of it closes it, so the map key below it comes back up. Pointer use is left to Leaflet:
  // a press on a label can move focus to the map for a moment, which must not close the list under the finger.
  const switcherBox = switcher.getContainer();
  // Escape is heard on the document: opening the list hides its focused button, so focus may have dropped to the body.
  // Only while focus is in the list or nowhere, so Escape in the search box or a form keeps its own meaning.
  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (!switcherBox?.classList.contains("leaflet-control-layers-expanded")) return;
    const focus = document.activeElement;
    if (focus && focus !== document.body && !switcherBox.contains(focus)) return;
    switcher.collapse();
    switcherBox.querySelector<HTMLElement>(".leaflet-control-layers-toggle")?.focus();
  };
  document.addEventListener("keydown", closeOnEscape);
  map.on("unload", () => document.removeEventListener("keydown", closeOnEscape));
  // Tab is heard on the document too (focus may be on the body after opening): after the browser has moved focus, the
  // list closes only if focus left it.
  const closeOnTabOut = (event: KeyboardEvent) => {
    if (event.key !== "Tab" || !switcherBox?.classList.contains("leaflet-control-layers-expanded")) return;
    window.setTimeout(() => {
      if (!switcherBox.contains(document.activeElement)) switcher.collapse();
    }, 0);
  };
  document.addEventListener("keydown", closeOnTabOut);
  map.on("unload", () => document.removeEventListener("keydown", closeOnTabOut));

  // Leaflet adds layers only once the map has its first view, and removes them all when it is torn down. Both fire
  // the switcher's events, so listen only in between: from the first view (after the initial adds) until unload.
  map.whenReady(() => listenForChoices(map, choice, baseByLabel, overlayByLabel));
  return { readSea: shelter.read, setFlowArrows: flow.setArrows, setSeaHour: shelter.setHour, redrawNames: names.redraw };
}

/**
 * Leaflet's layer menu with a heading over each group of overlays (OVERLAY_GROUPS). Leaflet rebuilds the list whenever
 * a layer goes on or off, so the headings go back in after each rebuild, before the first item of their group.
 */
function groupedLayers(L: LeafletLib, bases: Record<string, Layer>, overlays: Record<string, Layer>): Control.Layers {
  const firstOfGroup = new Map<string, string>(); // first item's label -> heading
  const seen = new Set<OverlayGroup>();
  for (const item of OVERLAYS) {
    if (!item.group || seen.has(item.group)) continue;
    seen.add(item.group);
    firstOfGroup.set(item.label, OVERLAY_GROUPS[item.group]);
  }
  type Internals = { _update(): unknown; _overlaysList?: HTMLElement };
  const Grouped = L.Control.Layers.extend({
    _update(this: Internals) {
      (L.Control.Layers.prototype as unknown as Internals)._update.call(this);
      const list = this._overlaysList;
      if (!list) return this;
      for (const label of Array.from(list.querySelectorAll("label"))) {
        const heading = firstOfGroup.get(label.textContent?.trim() ?? "");
        if (!heading) continue;
        const title = L.DomUtil.create("div", "dive-layers-group");
        title.textContent = heading;
        list.insertBefore(title, label);
      }
      return this;
    },
  });
  const Layers = Grouped as unknown as typeof Control.Layers;
  return new Layers(bases, overlays, { position: "topright", collapsed: true, sortLayers: false });
}

function listenForChoices(
  map: LeafletMap,
  choice: LayerChoice,
  baseByLabel: ReadonlyMap<string, BaseId>,
  overlayByLabel: ReadonlyMap<string, OverlayId>,
): void {
  let unloading = false;
  map.on("unload", () => {
    unloading = true;
  });

  map.on("baselayerchange", (event: { name: string }) => {
    if (unloading) return;
    const id = baseByLabel.get(event.name);
    if (!id) return;
    choice.base = id;
    saveLayerChoice(choice);
  });
  const setOverlay = (on: boolean) => (event: { name: string }) => {
    if (unloading) return;
    const id = overlayByLabel.get(event.name);
    if (!id) return;
    choice.overlays[id] = on;
    saveLayerChoice(choice);
  };
  map.on("overlayadd", setOverlay(true));
  map.on("overlayremove", setOverlay(false));
}
