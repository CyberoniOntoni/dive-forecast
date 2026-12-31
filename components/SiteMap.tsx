"use client";

import dynamic from "next/dynamic";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { CircleMarker, LayerGroup, LeafletMouseEvent, Map as LeafletMapType, Marker, MarkerClusterGroup } from "leaflet";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.css";
import type { NavDraw } from "@/components/BoatNav";
import { drawNav, navBounds } from "@/components/boat-nav-layer";
import { attachMapKey } from "@/components/map-key";
import { escapeHtml, leafletApi } from "@/components/leaflet-api";
import { MAP_STYLE } from "@/components/map-style";
import { CurrentOverlay, hasForecast, type SiteGlance } from "@/components/CurrentOverlay";
import { NavigatePanel, useNavigateTab } from "@/components/NavigatePanel";
import { ARROW_LENGTH, ARROW_WIDTH, arrowSvgBody } from "@/lib/arrow-shape";
import { getFlowShapes, getShelter, getShelterPoint, getShelterShapes } from "@/lib/actions";
import type { FlowArrows } from "@/lib/flow-layer";
import type { FlowVector } from "@/lib/flow-raster";
import { nearestHour } from "@/lib/site-time";
import { FLOW_KNOTS, FlowLimited, nearestWallHour, type FlowFieldView } from "@/lib/flow-wire";
import { useMapTime } from "@/components/MapTimePicker";
import { useHourRefresh } from "./useWallHour";
import { addMapLayers } from "@/lib/map-layers";
import type { ScreenBox } from "@/lib/place-names";
import { FIRST_VIEW, loadStartView, saveStartView, spotlightZoom, type MapView } from "@/lib/map-view";
import { hourGlance, nowcastGlance, webPinOpacity, type NowcastGlance } from "@/lib/nowcast-glance";
import { SkipLink } from "@/components/SkipLink";
import { pointDestinationId } from "@/lib/point-destination";
import type { SiteNowcast } from "@/lib/nowcast";
import { weekHour, type WeekSite } from "@/lib/nowcast-week";
import type { Site, Strength } from "@/lib/types";

type Point = { lat: number; lon: number };
type LeafletLib = typeof import("leaflet");

const PIN_SIZE = 44;

type MapProps = {
  siteGlances: readonly SiteGlance[];
  /** The Maldives wall time the pins show, now or a picked hour: the flow animation draws the same hour. */
  maldivesWall: string;
  /** The hour picked for the map, null while it shows now, and the Maldives wall time now. */
  pickedHour: string | null;
  nowWall: string;
  draft: Point | null;
  adding: boolean;
  onPick: (point: Point) => void;
  onOpen: (id: string) => void;
  onView: (view: MapView) => void;
  /** An atoll to frame, from the list's filter. The count changes each time, so picking the same atoll again reframes. */
  focus: { atollId: string; count: number } | null;
  /** A site to centre and highlight, from a list row's "Show on map". The count changes each time, so it re-centres. */
  spotlight: { siteId: string; count: number } | null;
  /** The ring was dismissed on the map (a click): clear the spotlight state. */
  onSpotlightClear: () => void;
  /** Boat navigation: the boat, its route and the site it goes to. */
  nav: NavDraw | null;
  /** The Navigate tab: site pins fade so the boat and the route stand out. */
  dim: boolean;
  /** How much of a phone map's bottom edge the Navigate panel covers, in px; 0 when it is not showing. */
  navCover: number;
  /** Set while the Navigate tab lists destinations: a map click heads for that point. */
  onNavPoint: ((point: Point) => void) | null;
};

/** Below this zoom nearby pins merge into a numbered cluster; from it every pin shows with its arrow. */
const CLUSTER_UNTIL_ZOOM = 11;

type ArrowFields = {
  bearing: number;
  strength: Strength;
  opacity: number;
  label: string;
  color: string;
  estimated: boolean;
};

function pinHtml(glance: NowcastGlance, showStrength: boolean, age: string | null): string {
  const spoken = escapeHtml(withAge(glance.spoken, age));
  const arrow = arrowFields(glance);
  if (!arrow) return missingPin(spoken);
  const note = pinNote(showStrength ? arrow.label : "", age);
  const strengthMark = note ? strengthBadge(escapeHtml(note)) : "";
  return arrowPin(spoken, arrow, strengthMark);
}

function pinIcon(L: LeafletLib, glance: NowcastGlance, showStrength: boolean, age: string | null) {
  return L.divIcon({
    className: "dive-pin",
    html: pinHtml(glance, showStrength, age),
    iconSize: [PIN_SIZE, PIN_SIZE],
    iconAnchor: [PIN_SIZE / 2, PIN_SIZE / 2],
  });
}

/** Strength stays the zoomed-in word. A stale age is added and does not replace it. */
function pinNote(strength: string, age: string | null): string {
  if (age && strength) return `${strength} ${age}`;
  return age ?? strength;
}

function withAge(spoken: string, age: string | null): string {
  if (!age) return spoken;
  return `${spoken}, ${age}`;
}

/** One empty glance keeps the dot pin. Color is the glance token, including stop. */
function arrowFields(glance: NowcastGlance): ArrowFields | null {
  if (!hasForecast(glance) || glance.color == null) return null;
  return {
    bearing: glance.arrowBearing,
    strength: glance.strength ?? "mild",
    opacity: webPinOpacity(glance.confidence),
    label: glance.label,
    color: glance.color,
    estimated: glance.estimatedHeading,
  };
}

function missingPin(spoken: string): string {
  return `<div style="width:${PIN_SIZE}px;height:${PIN_SIZE}px;display:flex;align-items:center;justify-content:center" aria-label="${spoken}"><span style="width:10px;height:10px;border-radius:999px;background:var(--foam);opacity:0.45"></span></div>`;
}

function strengthBadge(strength: string): string {
  return `<span style="position:absolute;left:50%;top:calc(100% + 2px);transform:translateX(-50%);white-space:nowrap;border-radius:999px;background:var(--glass);color:var(--foam);border:1px solid color-mix(in srgb, var(--foam) 28%, transparent);padding:1px 6px;font:600 11px/16px var(--font-geist-sans),ui-sans-serif,system-ui,sans-serif">${strength}</span>`;
}

/**
 * A slim tapered arrow from the pin's dot, rotated about its tail. Its length grows with strength; a measured or
 * rim-derived heading is solid, an estimated one a dashed outline (lib/arrow-shape.ts).
 */
function arrowPin(spoken: string, arrow: ArrowFields, strengthMark: string): string {
  const length = ARROW_LENGTH[arrow.strength];
  const half = ARROW_WIDTH / 2;
  // A dark disc under the dot and a dark halo round the arrow keep the pin readable over satellite imagery and the
  // flow particles. Confidence softens only the arrow, never the disc, so a low-confidence pin is still easy to find.
  return `<div style="width:${PIN_SIZE}px;height:${PIN_SIZE}px;position:relative" aria-label="${spoken}"><span style="position:absolute;left:50%;top:50%;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:999px;background:rgba(6,34,46,0.82);box-shadow:0 0 0 1.5px ${arrow.color},0 1px 6px rgba(0,0,0,0.45)"></span><div style="position:absolute;left:50%;top:50%;width:${ARROW_WIDTH}px;height:${length}px;margin-left:-${half}px;margin-top:-${length}px;transform:rotate(${arrow.bearing}deg);transform-origin:${half}px ${length}px;color:${arrow.color};opacity:${arrow.opacity};filter:drop-shadow(0 0 1.5px rgba(6,34,46,0.95))"><svg width="${ARROW_WIDTH}" height="${length}" viewBox="0 0 ${ARROW_WIDTH} ${length}" overflow="visible" aria-hidden="true">${arrowSvgBody(arrow.strength, arrow.estimated)}</svg></div><span style="position:absolute;left:50%;top:50%;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:999px;background:${arrow.color}"></span>${strengthMark}</div>`;
}

/** `phoneBottom`: how much of a phone map's bottom edge a panel covers (the closed site sheet by default). */
function framePadding(phoneBottom = 132) {
  const wide = window.matchMedia("(min-width: 1024px)").matches;
  if (wide) {
    return { paddingTopLeft: [24, 48] as [number, number], paddingBottomRight: [56, 36] as [number, number], maxZoom: 11 };
  }
  return { paddingTopLeft: [12, 48] as [number, number], paddingBottomRight: [56, phoneBottom] as [number, number], maxZoom: 11 };
}

function mountDiveMap(
  L: LeafletLib,
  container: HTMLDivElement,
  siteGlances: readonly SiteGlance[],
  hooks: {
    isAdding: () => boolean;
    onPick: (point: Point) => void;
    /** Heads boat navigation for a clicked point; false when the Navigate tab is not picking a destination. */
    navPoint: (point: Point) => boolean;
    /** Clears the spotlight ring if one is up; true when it did. */
    clearSpotlight: () => boolean;
    onZoom: (zoom: number) => void;
    onView: (view: MapView) => void;
  },
): {
  map: LeafletMapType;
  pins: MarkerClusterGroup;
  setFlowArrows: (time: string, arrows: FlowArrows) => void;
  setSeaHour: (picked: string | null, now: string) => void;
  redrawNames: () => void;
  destroy: () => void;
} {
  const map = L.map(container, { zoomControl: false });
  L.control.zoom({ position: "topright" }).addTo(map);
  const pins = L.markerClusterGroup({
    disableClusteringAtZoom: CLUSTER_UNTIL_ZOOM,
    maxClusterRadius: 48,
    showCoverageOnHover: false,
    spiderfyOnMaxZoom: false,
    iconCreateFunction: (cluster) => clusterIcon(L, cluster.getChildCount()),
  });
  const { readSea, setFlowArrows, setSeaHour, redrawNames } = addMapLayers(L, map, {
    shelter: { load: getShelter, shapes: getShelterShapes, point: getShelterPoint },
    flow: { load: loadFlowField, shapes: getFlowShapes },
    pinBoxes: () => drawnPinBoxes(map, pins),
  });
  pins.addTo(map);
  // A zoom's bubbles split or merge after the move ends: the names are laid out again round where the pins settled.
  pins.on("animationend", redrawNames);

  let stopGap: { center: ReturnType<LeafletMapType["getCenter"]>; zoom: number } | null = null;
  const reportView = () => {
    const bounds = map.getBounds();
    hooks.onView({ south: bounds.getSouth(), west: bounds.getWest(), north: bounds.getNorth(), east: bounds.getEast() });
    // Kept for this tab, so "Back to map" (or the browser's back) opens the map where it was, and for the next visit;
    // never the archipelago stand-in for an empty site list, which would keep later visits off FIRST_VIEW.
    const center = map.getCenter();
    if (stopGap && map.getZoom() === stopGap.zoom && center.distanceTo(stopGap.center) < 1) return;
    saveStartView({ lat: center.lat, lon: center.lng, zoom: map.getZoom() });
  };
  map.on("zoomend", () => {
    hooks.onZoom(map.getZoom());
  });
  map.on("moveend", reportView);

  // Where this tab or the last visit left the map; a first visit opens round Malé with arrows showing.
  const saved = loadStartView();
  if (saved) map.setView(L.latLng(saved.lat, saved.lon), saved.zoom);
  else if (siteGlances.length > 0) map.setView(L.latLng(FIRST_VIEW.lat, FIRST_VIEW.lon), FIRST_VIEW.zoom);
  else {
    frameArchipelago(L, map);
    stopGap = { center: map.getCenter(), zoom: map.getZoom() };
  }
  // Layers credit themselves once the map has a view, so this goes after them: the open credits start with the
  // imagery credit.
  const detachCredits = attachMapKey(map);

  // The one owner of a map click: placing a new site's pin, else picking a boat destination, else dismissing the
  // spotlight ring, else reading the sea state where the sheltered-water layer is on.
  map.on("click", (event: LeafletMouseEvent) => {
    const { lat, lng } = event.latlng;
    if (hooks.isAdding()) hooks.onPick({ lat, lon: lng });
    else if (!hooks.navPoint({ lat, lon: lng }) && !hooks.clearSpotlight()) readSea(lat, lng);
  });

  const resize = new ResizeObserver(() => {
    map.invalidateSize();
  });
  resize.observe(container);
  map.invalidateSize();
  hooks.onZoom(map.getZoom());
  reportView();

  return {
    map,
    pins,
    setFlowArrows,
    setSeaHour,
    redrawNames,
    destroy: () => {
      resize.disconnect();
      detachCredits();
      map.remove();
    },
  };
}

/** Frame bounds in the part of the map the list or panel does not cover, at most `maxZoom` (framePadding's by default). */
function frameOn(
  map: LeafletMapType,
  bounds: ReturnType<LeafletLib["latLngBounds"]>,
  maxZoom?: number,
  fly = false,
  phoneBottom?: number,
) {
  const padding = framePadding(phoneBottom);
  const options = maxZoom == null ? padding : { ...padding, maxZoom };
  if (fly) map.flyToBounds(bounds, { ...options, duration: 0.8 });
  else map.fitBounds(bounds, options);
}

/**
 * Ring one site and fly to it: centred, close enough that pins no longer cluster (spotlightZoom). The ring carries
 * the site's label as a permanent tooltip, so it reads at once even while the pin is still inside a cluster. A map
 * click clears it (through mountDiveMap's click handler). Returns the cleanup, which removes the ring.
 */
function attachSpotlight(L: LeafletLib, map: LeafletMapType, item: SiteGlance): Marker {
  const point = L.latLng(item.site.lat, item.site.lon);
  const ring = L.marker(point, {
    icon: L.divIcon({ className: "dive-spotlight", html: "<span></span>", iconSize: [52, 52], iconAnchor: [26, 26] }),
    interactive: false,
    keyboard: false,
    zIndexOffset: -1000,
  })
    .bindTooltip(escapeHtml(withAge(item.glance.spoken, item.age)), { permanent: true, direction: "top", offset: [0, -26] })
    .addTo(map);
  frameOn(map, L.latLngBounds(point, point), spotlightZoom(map.getZoom()), true);
  return ring;
}

/** The whole archipelago, for a first visit when no sites are loaded (else the map opens on FIRST_VIEW). */
function frameArchipelago(L: LeafletLib, map: LeafletMapType) {
  map.fitBounds(L.latLngBounds([L.latLng(-0.7, 72.6), L.latLng(7.1, 73.8)]));
}

/**
 * The boxes on screen of the pins and bubbles drawn now, each with all it shows (a pin's strength word hangs below it),
 * for the place names to keep clear of.
 */
function drawnPinBoxes(map: LeafletMapType, pins: MarkerClusterGroup): ScreenBox[] {
  const drawn = new Set<HTMLElement>();
  for (const marker of pins.getLayers() as Marker[]) {
    const element = (pins.getVisibleParent(marker) as Marker | null)?.getElement();
    if (element) drawn.add(element);
  }
  const origin = map.getContainer().getBoundingClientRect();
  return [...drawn].map((element) => {
    const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (const part of [element, ...element.querySelectorAll("*")]) {
      const rect = part.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      box.left = Math.min(box.left, rect.left - origin.left);
      box.top = Math.min(box.top, rect.top - origin.top);
      box.right = Math.max(box.right, rect.right - origin.left);
      box.bottom = Math.max(box.bottom, rect.bottom - origin.top);
    }
    return box;
  }).filter((box) => box.left < box.right);
}

/** A numbered bubble for several pins; tapping it zooms in (the cluster group's default). */
function clusterIcon(L: LeafletLib, count: number) {
  return L.divIcon({
    className: "dive-cluster-icon",
    html: `<div class="dive-cluster" aria-label="${count} sites. Zoom in to see them">${count}</div>`,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  });
}

function placeSiteMarkers(
  L: LeafletLib,
  pins: MarkerClusterGroup,
  siteGlances: readonly SiteGlance[],
  showStrength: boolean,
  onOpen: (id: string) => void,
): Marker[] {
  const markers = siteGlances.map(({ site, glance, age }) => {
    const marker = L.marker([site.lat, site.lon], {
      icon: pinIcon(L, glance, showStrength, age),
      bubblingMouseEvents: false,
      keyboard: true,
    });
    marker.bindTooltip(escapeHtml(withAge(glance.spoken, age)), { direction: "top" });
    marker.on("click", () => {
      onOpen(site.id);
    });
    return marker;
  });
  pins.addLayers(markers);
  return markers;
}

function placeDraftPin(L: LeafletLib, map: LeafletMapType, draft: Point): CircleMarker {
  const marker = L.circleMarker([draft.lat, draft.lon], {
    radius: 10,
    color: "var(--ink)",
    weight: 2,
    fillColor: "var(--outgoing)",
    fillOpacity: 0.95,
    bubblingMouseEvents: false,
  });
  marker.bindTooltip("New site", { direction: "top" });
  marker.addTo(map);
  return marker;
}

/** The pins' arrows as the flow animation reads them: heading and the band's speed, by site id. */
function flowArrows(siteGlances: readonly SiteGlance[]): FlowArrows {
  const arrows = new Map<string, FlowVector>();
  for (const { site, glance } of siteGlances) {
    if (glance.arrowBearing == null || glance.strength == null) continue;
    arrows.set(site.id, { lat: site.lat, lon: site.lon, headingDeg: glance.arrowBearing, knots: FLOW_KNOTS[glance.strength] });
  }
  return arrows;
}

function glancesFor(
  sites: readonly Site[],
  nowcasts: readonly SiteNowcast[],
  maldivesWall: string,
): SiteGlance[] {
  const byId = new Map(nowcasts.map((item) => [item.siteId, item]));
  // Spoken line includes strength. The pin hides that word when zoomed out.
  return sites.map((site) => {
    const nowcast = byId.get(site.id);
    const glance = nowcastGlance(site.name, nowcast, true);
    return { site, glance, age: staleAge(glance, nowcast?.stale, maldivesWall) };
  });
}

/** glancesFor at a picked hour of the week. */
function weekGlances(sites: readonly Site[], week: ReadonlyMap<string, WeekSite>, picked: string, maldivesWall: string): SiteGlance[] {
  return sites.map((site) => {
    const saved = week.get(site.id);
    const hour = saved ? weekHour(saved, picked) : null;
    const glance = saved && hour ? hourGlance(site.name, hour, saved, true) : nowcastGlance(site.name, undefined, true);
    return { site, glance, age: staleAge(glance, saved?.stale, maldivesWall) };
  });
}

function staleAge(glance: NowcastGlance, stale: boolean | undefined, maldivesWall: string): string | null {
  return stale && glance.confidence != null ? (shortSeriesAge(glance.fetchedAt, maldivesWall) ?? "old") : null;
}

/** A request lost on a boat's signal must not hold up the flow for good; an hour made from scratch has taken 26 s. */
const FLOW_TIMEOUT_MS = 60 * 1000;

/**
 * An hour's flow, over the app API and not a server action: actions run one at a time, and the first look at an hour
 * can take many seconds, which would hold up the next picked hour and everything else the page asks for.
 */
async function loadFlowField(time: string): Promise<FlowFieldView> {
  const response = await fetch(`/api/v1/flow?time=${encodeURIComponent(time)}`, { signal: AbortSignal.timeout(FLOW_TIMEOUT_MS) });
  if (response.status === 429) throw new FlowLimited("The server asked to wait");
  if (!response.ok) throw new Error(`The server answered ${response.status}`);
  return response.json() as Promise<FlowFieldView>;
}

/** A slider on the move passes many hours: the flow, one request each, waits for the one it stops on. */
const FLOW_SETTLE_MS = 350;

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
/** Maldives is UTC+5. The wall clock is those digits with no zone. */
const MALDIVES_OFFSET_MS = 5 * HOUR_MS;

/** Minutes, hours, or days since the marine fetch. */
function shortSeriesAge(fetchedAt: number | null, maldivesWall: string): string | null {
  if (fetchedAt == null || !Number.isFinite(fetchedAt)) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(maldivesWall);
  if (!match) return null;
  const wallMs = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
  );
  const ageMs = wallMs - MALDIVES_OFFSET_MS - fetchedAt;
  if (!Number.isFinite(ageMs)) return null;
  const minutes = Math.floor(Math.max(0, ageMs) / MINUTE_MS);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
/** Leaflet touches window. dynamic() is the only loader; the canvas is created on mount. */
const LeafletMap = dynamic(
  async () => {
    // The cluster plugin adds MarkerClusterGroup to the global L. An ES module namespace is frozen, so it gets a
    // plain copy of Leaflet's exports (same classes), and the map uses that copy.
    const L: LeafletLib = { ...leafletApi(await import("leaflet")) };
    (globalThis as { L?: LeafletLib }).L = L;
    await import("leaflet.markercluster");

    function MapCanvas({
      siteGlances,
      maldivesWall,
      pickedHour,
      nowWall,
      draft,
      adding,
      onPick,
      onOpen,
      onView,
      focus,
      spotlight,
      onSpotlightClear,
      nav,
      dim,
      navCover,
      onNavPoint,
    }: MapProps) {
      const onSpotlightClearRef = useRef(onSpotlightClear);
      // The spotlight ring while it is on the map: a map click clears it, a new forecast rewrites its label.
      const spotlightRef = useRef<Marker | null>(null);
      const containerRef = useRef<HTMLDivElement>(null);
      const mapRef = useRef<LeafletMapType | null>(null);
      const pinsRef = useRef<MarkerClusterGroup | null>(null);
      const setFlowRef = useRef<((time: string, arrows: FlowArrows) => void) | null>(null);
      const flowHourRef = useRef<string | null>(null);
      const setSeaHourRef = useRef<((picked: string | null, now: string) => void) | null>(null);
      const seaHourSetRef = useRef(false);
      const redrawNamesRef = useRef<(() => void) | null>(null);
      const onViewRef = useRef(onView);
      const markersRef = useRef<Marker[]>([]);
      const placedRef = useRef("");
      const draftMarkerRef = useRef<CircleMarker | null>(null);
      const onPickRef = useRef(onPick);
      const onOpenRef = useRef(onOpen);
      const addingRef = useRef(adding);
      const onNavPointRef = useRef(onNavPoint);
      // 0 until the map exists, so marker effects wait for mount.
      const [mapEpoch, setMapEpoch] = useState(0);
      const [zoom, setZoom] = useState(0);
      // Strength word on the pin from zoom 12; any further out the words of a busy rim overlap. The tooltip keeps the
      // full spoken line.
      const showStrength = zoom >= 12;

      useEffect(() => {
        onPickRef.current = onPick;
        onOpenRef.current = onOpen;
        onViewRef.current = onView;
        onSpotlightClearRef.current = onSpotlightClear;
        addingRef.current = adding;
        onNavPointRef.current = onNavPoint;
      }, [onPick, onOpen, onView, onSpotlightClear, adding, onNavPoint]);

      // W4: one canvas; this effect returns mounted.destroy. Marker updates stay below.
      useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        const mounted = mountDiveMap(L, container, siteGlances, {
          isAdding: () => addingRef.current,
          onPick: (point) => onPickRef.current(point),
          navPoint: (point) => {
            const pick = onNavPointRef.current;
            if (!pick) return false;
            pick(point);
            return true;
          },
          clearSpotlight: () => {
            if (!spotlightRef.current) return false;
            onSpotlightClearRef.current();
            return true;
          },
          onZoom: (next) => setZoom(next),
          onView: (view) => onViewRef.current(view),
        });
        mapRef.current = mounted.map;
        pinsRef.current = mounted.pins;
        setFlowRef.current = mounted.setFlowArrows;
        setSeaHourRef.current = mounted.setSeaHour;
        redrawNamesRef.current = mounted.redrawNames;
        setMapEpoch((epoch) => epoch + 1);
        return mounted.destroy;
      // eslint-disable-next-line react-hooks/exhaustive-deps -- W4 mounts the canvas once; marker sync is the next effect.
      }, []);

      useEffect(() => {
        const pins = pinsRef.current;
        if (!pins || mapEpoch === 0) return;
        // W11: the same pins in the same places get their icons in place; anything else rebuilds them.
        const placed = siteGlances.map(({ site }) => `${site.id} ${site.lat} ${site.lon}`).join("\n");
        if (markersRef.current.length > 0 && placedRef.current === placed) {
          for (let index = 0; index < siteGlances.length; index++) {
            const marker = markersRef.current[index];
            const item = siteGlances[index];
            if (!marker || !item) continue;
            marker.setIcon(pinIcon(L, item.glance, showStrength, item.age));
            marker.setTooltipContent(escapeHtml(withAge(item.glance.spoken, item.age)));
          }
        } else {
          pins.clearLayers();
          placedRef.current = placed;
          markersRef.current = placeSiteMarkers(L, pins, siteGlances, showStrength, (id) => {
            onOpenRef.current(id);
          });
        }
        // The pins changed (a strength word under each, or new pins): the place names make room round them again.
        redrawNamesRef.current?.();
      }, [siteGlances, mapEpoch, showStrength]);

      // The flow animation follows the pins: the same hour, and each channel's and wall's arrow.
      useEffect(() => {
        const hour = nearestWallHour(maldivesWall);
        if (!setFlowRef.current || mapEpoch === 0 || !hour) return;
        const apply = () => {
          flowHourRef.current = hour;
          setFlowRef.current?.(hour, flowArrows(siteGlances));
        };
        if (flowHourRef.current == null || flowHourRef.current === hour) return apply();
        const timer = setTimeout(apply, FLOW_SETTLE_MS);
        return () => clearTimeout(timer);
      }, [siteGlances, maldivesWall, mapEpoch]);

      // The sheltered water shows the pins' hour too, until its own legend is stepped to another.
      useEffect(() => {
        if (mapEpoch === 0) return;
        const apply = () => {
          seaHourSetRef.current = true;
          setSeaHourRef.current?.(pickedHour, nearestHour(nowWall));
        };
        if (!seaHourSetRef.current) return apply();
        const timer = setTimeout(apply, FLOW_SETTLE_MS);
        return () => clearTimeout(timer);
      }, [pickedHour, nowWall, mapEpoch]);

      useEffect(() => {
        const map = mapRef.current;
        if (!map || mapEpoch === 0) return;
        draftMarkerRef.current?.remove();
        draftMarkerRef.current = null;
        if (!draft) return;
        draftMarkerRef.current = placeDraftPin(L, map, draft);
      }, [draft, mapEpoch]);

      useEffect(() => {
        const map = mapRef.current;
        if (!map || mapEpoch === 0 || !focus) return;
        const points = siteGlances
          .filter(({ site }) => site.atollId === focus.atollId)
          .map(({ site }) => L.latLng(site.lat, site.lon));
        // The atoll is picked in the open list, which covers the lower part of a phone's map: frame above it.
        const sheet = document.querySelector<HTMLElement>('.now-sheet[data-open="true"]');
        // Only while it leaves room to frame in (not the tall add form, or a short landscape window): else the default.
        const covered = sheet ? Math.round(sheet.getBoundingClientRect().height) + 12 : 0;
        const cover = covered > 0 && map.getSize().y - 48 - covered >= 160 ? covered : undefined;
        if (points.length > 0) frameOn(map, L.latLngBounds(points), undefined, false, cover);
        // Reframe only when a new atoll is picked, not when the forecast refreshes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [focus, mapEpoch]);

      // "Show on map": React's spotlight state is the only owner of the ring; a map click asks to clear it.
      useEffect(() => {
        const map = mapRef.current;
        if (!map || mapEpoch === 0 || !spotlight) return;
        const item = siteGlances.find(({ site }) => site.id === spotlight.siteId);
        if (!item) return;
        const ring = attachSpotlight(L, map, item);
        spotlightRef.current = ring;
        return () => {
          spotlightRef.current = null;
          ring.remove();
        };
        // Fly only when a site is picked, not when the forecast refreshes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [spotlight, mapEpoch]);

      // The ring's label follows the forecast in place, as the pins do, when the page moves on to the next hour.
      useEffect(() => {
        const item = siteGlances.find(({ site }) => site.id === spotlight?.siteId);
        if (item) spotlightRef.current?.setTooltipContent(escapeHtml(withAge(item.glance.spoken, item.age)));
      }, [siteGlances, spotlight]);

      // Boat navigation: drawn afresh on each fix, above the pins.
      const navLayerRef = useRef<LayerGroup | null>(null);
      useEffect(() => {
        const map = mapRef.current;
        if (!map || mapEpoch === 0) return;
        navLayerRef.current?.remove();
        navLayerRef.current = nav ? drawNav(L, map, nav) : null;
      }, [nav, mapEpoch]);

      useEffect(() => {
        const map = mapRef.current;
        if (!map || mapEpoch === 0 || !nav || nav.frame === 0) return;
        // The site sheet covers the bottom instead while the panel is hidden on the Map tab.
        frameOn(map, navBounds(L, nav), 15, true, navCover > 0 ? navCover + 12 : undefined);
        // Frame only when asked (first route, "Show route"), not on every fix.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [nav?.frame, mapEpoch]);

      return <div ref={containerRef} className="dive-map absolute inset-0" data-dim={dim ? "true" : undefined} />;
    }

    return { default: MapCanvas };
  },
  {
    ssr: false,
    loading: () => (
      <div className="absolute inset-0 flex items-center justify-center text-sm text-foam/80">Loading map…</div>
    ),
  },
);

export function SiteMap({
  sites,
  nowcasts,
  maldivesWall,
  atollNames,
}: {
  sites: Site[];
  nowcasts: SiteNowcast[];
  maldivesWall: string;
  /** Short atoll names by id, shown after site names that more than one site uses. */
  atollNames: Record<string, string>;
}) {
  const router = useRouter();
  const { navigating, site: navSite, trip, pick: pickNavSite, change: changeNavSite } = useNavigateTab(sites);
  const [draft, setDraft] = useState<Point | null>(null);
  const [adding, setAdding] = useState(false);
  useHourRefresh(maldivesWall, navigating || trip != null || adding);
  // Add-site mode belongs to the Map tab: opening Navigate ends it, so it is not waiting there on the way back.
  const [wasNavigating, setWasNavigating] = useState(navigating);
  if (navigating !== wasNavigating) {
    setWasNavigating(navigating);
    if (navigating) {
      setAdding(false);
      setDraft(null);
    }
  }
  const [view, setView] = useState<MapView | null>(null);
  const [focus, setFocus] = useState<{ atollId: string; count: number } | null>(null);
  const [spotlight, setSpotlight] = useState<{ siteId: string; count: number } | null>(null);
  const [navDraw, setNavDraw] = useState<NavDraw | null>(null);
  const [navCover, setNavCover] = useState(0);
  const time = useMapTime(maldivesWall, nowcasts);
  // Hundreds of pins and rows redraw for an hour: a drag moves the slider first and skips the hours it has passed.
  const drawnHour = useDeferredValue(time.shown);
  // The Route tab has no time on it, and its boat sails now.
  const shownHour = navigating ? null : drawnHour;
  const { week } = time;
  const siteGlances = useMemo(
    () => (shownHour && week ? weekGlances(sites, week, shownHour, maldivesWall) : glancesFor(sites, nowcasts, maldivesWall)),
    [sites, nowcasts, maldivesWall, week, shownHour],
  );

  function setAddingMode(open: boolean) {
    setAdding(open);
    if (!open) setDraft(null);
  }

  function finishAdd() {
    setDraft(null);
    setAdding(false);
    router.refresh();
  }

  // On a phone a docked panel lies over the bottom of the map. `--map-room` is the height it leaves clear, so the layer
  // menu and the map key end above it, also while it is swiped or its content grows.
  const frameRef = useRef<HTMLDivElement>(null);
  const hasTrip = trip != null;
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const panels = Array.from(frame.querySelectorAll<HTMLElement>("aside"));
    const measure = () => {
      const covered = Math.max(0, ...panels.map((panel) => panel.offsetHeight));
      frame.style.setProperty("--map-room", `${frame.clientHeight - covered}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [frame, ...panels]) observer.observe(element);
    return () => observer.disconnect();
  }, [navigating, hasTrip]);

  return (
    <div ref={frameRef} className="relative h-full min-h-0 w-full min-w-0 flex-1">
      <style>{MAP_STYLE}</style>
      <div className="absolute inset-0 flex min-h-0 flex-col overflow-hidden lg:flex-row">
        {navigating || trip ? (
          <NavigatePanel
            sites={sites}
            atollNames={atollNames}
            site={navigating ? navSite : trip}
            hidden={!navigating}
            onPick={pickNavSite}
            onChange={changeNavSite}
            onDraw={setNavDraw}
            onHeight={setNavCover}
          />
        ) : null}
        {/* The list holds two stops per site: a keyboard user can jump past all of them to the map. */}
        {navigating ? null : <SkipLink target="site-map">Skip to the map</SkipLink>}
        {navigating ? null : (
          <CurrentOverlay
            siteGlances={siteGlances}
            atollNames={atollNames}
            view={view}
            maldivesWall={maldivesWall}
            time={time}
            draft={draft}
            adding={adding}
            onAddingChange={setAddingMode}
            onAdded={finishAdd}
            onFocusAtoll={(atollId) => setFocus((current) => ({ atollId, count: (current?.count ?? 0) + 1 }))}
            onSpotlight={(siteId) =>
              setSpotlight((current) => (siteId ? { siteId, count: (current?.count ?? 0) + 1 } : null))
            }
          />
        )}
        {/* h-full: the page body is a 100dvh column. Without it the map collapses on a wide window. */}
        <div id="site-map" className="relative z-0 h-full min-h-0 min-w-0 flex-1 focus:outline-none">
          <LeafletMap
            siteGlances={siteGlances}
            maldivesWall={shownHour ?? maldivesWall}
            pickedHour={shownHour}
            nowWall={maldivesWall}
            draft={draft}
            adding={adding}
            onPick={setDraft}
            onView={setView}
            focus={focus}
            spotlight={spotlight}
            onSpotlightClear={() => setSpotlight(null)}
            nav={trip ? navDraw : null}
            dim={navigating}
            navCover={navCover}
            onNavPoint={navigating && !navSite ? (point) => pickNavSite(pointDestinationId(point)) : null}
            onOpen={(id) => {
              router.push(`/sites/${id}`);
            }}
          />
        </div>
      </div>
    </div>
  );
}
