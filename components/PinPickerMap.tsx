"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef } from "react";
import type { LayerGroup, Map as LeafletMapType } from "leaflet";
import "leaflet/dist/leaflet.css";
import { leafletApi } from "@/components/leaflet-api";
import type { LatLon } from "@/lib/types";

type LeafletLib = typeof import("leaflet");

type Props = {
  /** Where the pin is now: a red ring. */
  current: LatLon;
  /** The new spot: a green dot, with a dashed line from the pin now. Null before one is picked. */
  picked: LatLon | null;
  /** Where the pin was when the diver asked, if it moved since (moderators): a grey ring. */
  earlier?: LatLon | null;
  /** Lets the viewer pick the spot: a tap on the map puts it there, and the green dot can be dragged. Absent: read only. */
  onPick?: (spot: LatLon) => void;
  /** An accessible name for the map. */
  label: string;
};

function ringIcon(L: LeafletLib, color: string, title: string) {
  return L.divIcon({
    className: "pin-ring",
    html: `<span title="${title}" style="display:block;width:22px;height:22px;border-radius:999px;border:3px solid ${color};box-shadow:0 0 0 2px #07151d,0 2px 6px rgba(0,0,0,.5)"></span>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

function dotIcon(L: LeafletLib) {
  return L.divIcon({
    className: "pin-dot",
    html: `<span title="New spot" style="display:block;width:22px;height:22px;border-radius:999px;background:#5ee0a0;box-shadow:0 0 0 3px #07151d,0 2px 6px rgba(0,0,0,.5)"></span>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

/**
 * A small satellite map for moving a site's pin ("Wrong pin?"): the pin now as a red ring, the spot the diver picked as a
 * green dot joined to it by a dashed line, and for a moderator where the pin was when the diver asked. The map is
 * framed on both spots once, then left where the viewer pans it.
 */
const PinPickerCanvas = dynamic(
  async () => {
    const L = leafletApi(await import("leaflet"));
    function Canvas({ current, picked, earlier, onPick, label }: Props) {
      const containerRef = useRef<HTMLDivElement>(null);
      const mapRef = useRef<LeafletMapType | null>(null);
      const layerRef = useRef<LayerGroup | null>(null);
      const pickRef = useRef(onPick);
      const framed = useRef(false);
      const canPick = onPick != null;

      useEffect(() => {
        pickRef.current = onPick;
      }, [onPick]);

      useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        const map = L.map(container, { zoomControl: true, scrollWheelZoom: false, attributionControl: true });
        L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
          maxZoom: 18,
          attribution: "&copy; Esri, Maxar",
        }).addTo(map);
        map.attributionControl.setPrefix(false);
        map.on("click", (event) => pickRef.current?.({ lat: event.latlng.lat, lon: event.latlng.lng }));
        mapRef.current = map;
        return () => {
          map.remove();
          mapRef.current = null;
          framed.current = false;
        };
      }, []);

      useEffect(() => {
        const map = mapRef.current;
        if (!map) return;
        layerRef.current?.remove();
        const group = L.layerGroup();
        if (earlier) {
          L.marker([earlier.lat, earlier.lon], { icon: ringIcon(L, "#9fb3bf", "Pin when the diver asked"), keyboard: false, interactive: false }).addTo(group);
        }
        L.marker([current.lat, current.lon], { icon: ringIcon(L, "#ff6b5e", "Pin now"), keyboard: false, interactive: false }).addTo(group);
        if (picked) {
          L.polyline(
            [
              [current.lat, current.lon],
              [picked.lat, picked.lon],
            ],
            { color: "#ffffff", weight: 2, dashArray: "6 6", interactive: false },
          ).addTo(group);
          const marker = L.marker([picked.lat, picked.lon], { icon: dotIcon(L), draggable: canPick, keyboard: false });
          marker.on("dragend", () => {
            const at = marker.getLatLng();
            pickRef.current?.({ lat: at.lat, lon: at.lng });
          });
          marker.addTo(group);
        }
        group.addTo(map);
        layerRef.current = group;
        if (!framed.current) {
          framed.current = true;
          const points = [current, picked, earlier].filter((point): point is LatLon => point != null).map((point) => L.latLng(point.lat, point.lon));
          if (points.length === 1) map.setView(points[0], 15);
          else map.fitBounds(L.latLngBounds(points), { padding: [36, 36], maxZoom: 16 });
        }
      }, [current, picked, earlier, canPick]);

      return <div ref={containerRef} role="application" aria-label={label} className="h-full w-full" />;
    }
    return Canvas;
  },
  { ssr: false, loading: () => <div className="h-full w-full animate-pulse bg-foam/5" /> },
);

export function PinPickerMap(props: Props) {
  return (
    <div className="relative isolate h-64 w-full overflow-hidden rounded-2xl ring-1 ring-foam/15 sm:h-80">
      <PinPickerCanvas {...props} />
    </div>
  );
}

