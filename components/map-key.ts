import type { Map as LeafletMapType } from "leaflet";
import { DATA_CREDIT_HTML } from "@/components/Attribution";

/**
 * The map's key and credits. On a phone (narrower than 1024 px) the overlay legends and the credits fold into one "i"
 * button under the layer button, so they take no room on the map until asked for; the sheltered-water legend stays
 * out, as it is also that layer's hour picker. On a wider screen the legends stay in the right-hand column and the
 * credits fold to a small "i" in the bottom-right corner. SiteMap calls attachMapKey.
 */

const PHONE_QUERY = "(max-width: 1023px)";

/** A centred "i" drawn as a dot and a stem, so it sits in the middle of its button whatever the font. */
const INFO_ICON =
  '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="12" cy="7" r="1.6" fill="currentColor"/><rect x="10.75" y="10.5" width="2.5" height="8" rx="1.25" fill="currentColor"/></svg>';

/** Key and credits styles; SiteMap puts them in its map style sheet. */
export const MAP_KEY_STYLE = `
.dive-map.leaflet-container .leaflet-control-attribution{max-width:min(70%, calc(100% - 4.5rem));white-space:normal;background:color-mix(in srgb, var(--ink) 80%, transparent);backdrop-filter:blur(8px);color:color-mix(in srgb, var(--foam) 85%, transparent);border-bottom-right-radius:10px}
.dive-map.leaflet-container .leaflet-control-attribution a{color:var(--foam)}
.dive-map.leaflet-container .leaflet-control-attribution{cursor:pointer;margin:6px!important;padding:3px 8px;border-radius:12px}
.dive-map.leaflet-container .leaflet-control-attribution:focus-visible{outline:2px solid var(--incoming);outline-offset:2px}
.dive-map.leaflet-container .leaflet-control-attribution:not(.dive-credit-open){font-size:0;width:32px;max-width:none;height:32px;padding:0;border-radius:999px;display:flex;align-items:center;justify-content:center}
.dive-map.leaflet-container .leaflet-control-attribution:not(.dive-credit-open)>*{display:none}
.dive-map.leaflet-container .leaflet-control-attribution:not(.dive-credit-open)::before{content:"";width:18px;height:18px;background:currentColor;color:var(--foam);-webkit-mask:url("data:image/svg+xml,${encodeURIComponent(INFO_ICON.replace(' aria-hidden="true"', ' xmlns="http://www.w3.org/2000/svg"'))}") center/contain no-repeat;mask:url("data:image/svg+xml,${encodeURIComponent(INFO_ICON.replace(' aria-hidden="true"', ' xmlns="http://www.w3.org/2000/svg"'))}") center/contain no-repeat}
.dive-map-key{display:flex;flex-direction:column;align-items:flex-end;gap:8px}
.dive-map-key-button{box-sizing:content-box;width:44px;height:44px;display:flex;align-items:center;justify-content:center;padding:0;border-radius:14px;border:1px solid color-mix(in srgb, var(--foam) 18%, transparent);background:var(--glass);backdrop-filter:blur(10px);color:var(--foam);box-shadow:0 8px 24px -10px rgba(0,0,0,.6);cursor:pointer}
.dive-map-key-button[aria-expanded="true"]{background:var(--foam);color:var(--ink)}
.dive-map-key-button:focus-visible{outline:2px solid var(--incoming);outline-offset:2px}
.dive-map-key-panel{width:min(260px, calc(100vw - 88px));max-height:max(160px, calc(100dvh - 300px));overflow:auto;overscroll-behavior:contain;background:var(--glass);backdrop-filter:blur(10px);color:var(--foam);border-radius:14px;border:1px solid color-mix(in srgb, var(--foam) 14%, transparent);box-shadow:0 8px 24px -10px rgba(0,0,0,.6);padding:10px 12px;font:500 12px/1.3 var(--font-geist-sans),ui-sans-serif,system-ui,sans-serif}
@media (max-width:1023px){.dive-map-key-panel{box-sizing:border-box;max-height:max(44px, calc(var(--map-room, 100dvh) - 232px))}}
.dive-map-key-panel[hidden]{display:none}
.dive-map-key-legends>.dive-atlas-legend{float:none;clear:none;margin:0 0 10px!important;padding:0 0 10px;background:none;backdrop-filter:none;border:0;border-bottom:1px solid color-mix(in srgb, var(--foam) 14%, transparent);border-radius:0;box-shadow:none;max-width:none}
.dive-map-key-credits-title{display:flex;align-items:center;gap:6px;width:100%;min-height:32px;margin:0;padding:0;background:none;border:0;color:inherit;font:inherit;font-weight:600;text-align:left;cursor:pointer}
.dive-map-key-credits-title:focus-visible{outline:2px solid var(--incoming);outline-offset:2px;border-radius:6px}
.dive-map-key-credits-title[aria-expanded="true"] .dive-flow-chevron{transform:rotate(-135deg);margin-top:3px}
.dive-map-key-panel .leaflet-control-attribution{float:none!important;clear:none!important;margin:0!important;padding:0!important;max-width:none!important;background:none!important;backdrop-filter:none!important;border-radius:0!important;cursor:auto!important;font-size:11px!important;line-height:16px!important}
`;

type Corner = "topright" | "bottomright";

/** Puts an element in a map corner the way Leaflet's addTo does: last at the top, first at the bottom. */
function moveToCorner(map: LeafletMapType, element: HTMLElement, corner: Corner) {
  const target = map.getContainer().querySelector(corner === "topright" ? ".leaflet-top.leaflet-right" : ".leaflet-bottom.leaflet-right");
  if (!target || element.parentElement === target) return;
  if (corner === "bottomright") target.insertBefore(element, target.firstChild);
  else target.appendChild(element);
}

/** A legend that goes in the key on a phone: every overlay legend but the sheltered-water one, which is also a control. */
function belongsInKey(element: Element): element is HTMLElement {
  return element instanceof HTMLElement && element.classList.contains("dive-atlas-legend") && !element.classList.contains("dive-shelter-legend");
}

/**
 * Adds the data credit after the layers' own (so the credits start with the imagery), builds the key button, and keeps
 * legends and credits where they belong as the phone turns or the window resizes. Returns the cleanup.
 */
export function attachMapKey(map: LeafletMapType): () => void {
  map.attributionControl.addAttribution(DATA_CREDIT_HTML);
  const credit = map.attributionControl.getContainer();
  const corner = map.getContainer().querySelector<HTMLElement>(".leaflet-top.leaflet-right");
  if (!credit || !corner) return () => {};

  // The key: a button under the layer button, and its panel under it.
  const key = document.createElement("div");
  key.className = "leaflet-control dive-map-key";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "dive-map-key-button";
  button.innerHTML = INFO_ICON;
  button.setAttribute("aria-label", "Map key and credits");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "dive-map-key-panel");
  const panel = document.createElement("div");
  panel.className = "dive-map-key-panel";
  panel.id = "dive-map-key-panel";
  panel.hidden = true;
  const legends = document.createElement("div");
  legends.className = "dive-map-key-legends";
  // The credits are long: folded under their own title until a second tap opens them.
  const creditsTitle = document.createElement("button");
  creditsTitle.type = "button";
  creditsTitle.className = "dive-map-key-credits-title";
  creditsTitle.textContent = "Map and data credits";
  creditsTitle.append(Object.assign(document.createElement("span"), { className: "dive-flow-chevron" }));
  creditsTitle.setAttribute("aria-expanded", "false");
  creditsTitle.setAttribute("aria-controls", "dive-map-key-credits");
  const credits = document.createElement("div");
  credits.id = "dive-map-key-credits";
  credits.hidden = true;
  creditsTitle.addEventListener("click", () => {
    credits.hidden = !credits.hidden;
    creditsTitle.setAttribute("aria-expanded", String(!credits.hidden));
  });
  panel.append(legends, creditsTitle, credits);
  key.append(button, panel);
  // Taps, drags and wheel turns in the key stay off the map, as in any Leaflet control.
  for (const type of ["click", "dblclick", "mousedown", "pointerdown", "touchstart", "wheel"]) {
    key.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
  }

  const setPanelOpen = (open: boolean) => {
    // Each opening starts with the credits folded again.
    if (open) {
      credits.hidden = true;
      creditsTitle.setAttribute("aria-expanded", "false");
    }
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  };
  const layersMenu = corner.querySelector<HTMLElement>(".leaflet-control-layers");
  button.addEventListener("click", () => {
    const open = panel.hidden;
    // One menu at a time: opening the key folds the layer menu (and opening that menu folds the key, below).
    if (open) layersMenu?.classList.remove("leaflet-control-layers-expanded");
    setPanelOpen(open);
  });
  const closePanel = () => setPanelOpen(false);
  // While the key is open, a tap on the map only closes it: caught before Leaflet, so it places no pin, picks no
  // destination and reads no sea state.
  const mapElement = map.getContainer();
  const onMapTap = (event: MouseEvent) => {
    // Only taps on the map itself: a control (zoom, layer menu, the key, the sheltered-water hour picker) works at once.
    if (panel.hidden || !(event.target instanceof Element) || event.target.closest(".leaflet-control")) return;
    event.stopPropagation();
    event.preventDefault();
    closePanel();
  };
  mapElement.addEventListener("click", onMapTap, true);
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !panel.hidden) {
      closePanel();
      button.focus();
    }
  };
  map.on("movestart", closePanel);
  key.addEventListener("keydown", onKey);
  layersMenu?.addEventListener("pointerdown", closePanel);
  layersMenu?.addEventListener("mouseenter", closePanel);

  const fold = foldCredit(credit);
  const phone = window.matchMedia(PHONE_QUERY);
  let observer: MutationObserver | null = null;

  // Legends a layer adds land in the corner; on a phone each one moves into the key as it arrives.
  let flowOpenedOnce = false;
  const gatherLegends = () => {
    for (const child of Array.from(corner.children)) {
      if (!belongsInKey(child)) continue;
      legends.appendChild(child);
      // The flow legend starts folded; in the key it opens once, by its own title button, which still folds it after.
      // Only the first time: the flow layer remembers a later fold across its legend being rebuilt.
      const head = child.querySelector<HTMLButtonElement>(".dive-flow-head");
      if (head && child.classList.contains("dive-flow-legend") && !flowOpenedOnce) {
        flowOpenedOnce = true;
        if (head.getAttribute("aria-expanded") === "false") head.click();
      }
    }
  };
  // Leaflet removes a legend by detaching its element, wherever it is, so moving them is safe both ways.
  const place = () => {
    observer?.disconnect();
    observer = null;
    if (phone.matches) {
      // Right under the layer button, above any sheltered-water legend.
      if (layersMenu?.parentElement === corner) layersMenu.after(key);
      else corner.appendChild(key);
      gatherLegends();
      credits.appendChild(credit);
      fold.setInKey(true);
      observer = new MutationObserver(gatherLegends);
      observer.observe(corner, { childList: true });
    } else {
      closePanel();
      key.remove();
      const shelter = corner.querySelector(".dive-shelter-legend");
      for (const legend of Array.from(legends.children)) corner.insertBefore(legend, shelter);
      fold.setInKey(false);
      moveToCorner(map, credit, "bottomright");
    }
  };
  place();
  // Old Safari (13 and before) has no addEventListener here; there the layout is fixed at load.
  const follows = typeof phone.addEventListener === "function";
  if (follows) phone.addEventListener("change", place);
  return () => {
    if (follows) phone.removeEventListener("change", place);
    observer?.disconnect();
    mapElement.removeEventListener("click", onMapTap, true);
    map.off("movestart", closePanel);
    key.removeEventListener("keydown", onKey);
    layersMenu?.removeEventListener("pointerdown", closePanel);
    layersMenu?.removeEventListener("mouseenter", closePanel);
    fold.detach();
  };
}

/** How long the credits show in full when the map opens on a wide screen, before they fold to the "i" button. */
const CREDIT_SHOWN_MS = 6000;

/**
 * On a wide screen the map and data credits fold to a small "i" that opens them; they show in full for a few seconds
 * when the map opens, so they are seen once without covering the map. Open, a link works as usual and a tap elsewhere
 * on them folds them again. In the phone's key they are always open: the key's button does the folding.
 */
function foldCredit(credit: HTMLElement): { setInKey: (inKey: boolean) => void; detach: () => void } {
  let inKey = false;
  // A button only while folded: open, it holds links, which a button would hide from screen readers.
  const setOpen = (open: boolean) => {
    credit.classList.toggle("dive-credit-open", open);
    if (open) {
      credit.removeAttribute("role");
      credit.removeAttribute("aria-expanded");
      credit.removeAttribute("aria-label");
    } else {
      credit.setAttribute("role", "button");
      credit.setAttribute("aria-expanded", "false");
      credit.setAttribute("aria-label", "Show map and data credits");
    }
  };
  setOpen(true);
  let fold: number | undefined;
  // Someone reading the credits, or tabbed into them, keeps them open.
  const hold = () => window.clearTimeout(fold);
  const onClick = (event: MouseEvent) => {
    if (inKey) return;
    hold();
    const open = credit.classList.contains("dive-credit-open");
    if (open && event.target instanceof Element && event.target.closest("a")) return;
    event.preventDefault();
    setOpen(!open);
  };
  const onKey = (event: KeyboardEvent) => {
    if (inKey || event.target !== credit || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    hold();
    setOpen(!credit.classList.contains("dive-credit-open"));
  };
  credit.addEventListener("click", onClick);
  credit.addEventListener("keydown", onKey);
  credit.addEventListener("pointerenter", hold);
  credit.addEventListener("focusin", hold);
  let started = false;
  return {
    setInKey(next: boolean) {
      inKey = next;
      if (next) {
        hold();
        credit.removeAttribute("tabindex");
        setOpen(true);
        return;
      }
      credit.tabIndex = 0;
      if (!started) {
        // Shown in full once, when the map first opens on a wide screen.
        started = true;
        fold = window.setTimeout(() => setOpen(false), CREDIT_SHOWN_MS);
      } else setOpen(false);
    },
    detach() {
      hold();
      credit.removeEventListener("click", onClick);
      credit.removeEventListener("keydown", onKey);
      credit.removeEventListener("pointerenter", hold);
      credit.removeEventListener("focusin", hold);
    },
  };
}
