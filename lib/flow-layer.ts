import type { Control, LatLng, Layer, Map as LeafletMap, ZoomAnimEvent } from "leaflet";
import { parseWall } from "./forecast";
import { buildFlowRaster, buildSeaRaster, DEFAULT_CHANNEL_KM, FlowParticles, screenFactor, stopsBetween, velocityAt, cellAt, landAt, shoreBetween, type FlowChannel, type FlowRaster, type FlowShapes, type FlowVector, type OceanPoint } from "./flow-raster";
import { fieldInParts, openWater, type Water } from "./flow-water";
import { FLOW_LIMITED_RETRY_MS, isFlowLimited, type FlowAtoll, type FlowFieldView } from "./flow-wire";

type LeafletLib = typeof import("leaflet");

/** The server actions the layer reads through, passed in by the map so this module stays free of server code. */
export type FlowSource = {
  load: (time: string) => Promise<FlowFieldView>;
  shapes: (wayId: string) => Promise<FlowShapes | null>;
};

/** The map's forecast arrows this hour, by site id: channels' and walls' heading and band speed. */
export type FlowArrows = ReadonlyMap<string, FlowVector>;

export type FlowLayer = {
  layer: Layer;
  /** The hour the map shows and its arrows; the layer loads that hour's field and rebuilds when either changes. */
  setArrows: (time: string, arrows: FlowArrows) => void;
};

/** Below this zoom an atoll is a few pixels wide and the trails would be noise. */
export const FLOW_MIN_ZOOM = 7;
/** On-screen speed: pixels per second for one knot, at every zoom, so the flow reads the same zoomed in or out. */
const PX_PER_KNOT = 22;
/** A full trail is this long, seconds of path. */
const TRAIL_S = 3.6;
/** A strand this long, seconds of path, has its full brightness. */
const GROWN_S = 2;
/** Trail points are kept this often; the trail's end slides between them, so it draws in smoothly and never jumps. */
const TRAIL_EVERY_S = 0.12;
const TRAIL = Math.ceil(TRAIL_S / TRAIL_EVERY_S) + 2;
/** Screen area per particle, px². */
const AREA_PER_PARTICLE = 800;
const MIN_PARTICLES = 150;
const MAX_PARTICLES = 1000;
/** Zoomed far out the whole country's sea is in view: this share of the strands there, or it is all lines. */
const FAR_ZOOM = 9;
const FAR_SHARE = 0.6;
/** Over the water surface the strands only say which way it runs: this share of them (a small view needs more), and no sheen. */
const OVER_WATER_SHARE = 0.5;
const OVER_WATER_SHARE_SMALL = 0.75;
/**
 * The water's field: CSS pixels to a sample, how far past the view it reaches, as a share of the view, so a drag stays on it,
 * and the most samples, since taking them holds the page up.
 */
const FIELD_STEP_PX = 4;
const FIELD_MARGIN = 0.25;
const FIELD_MOST = 45_000;
/** On screen a new field is made in parts, this many ms of each frame, while the water runs on the last one. */
const FIELD_PART_MS = 3;
/** The water needs no more than this many of a sharp screen's pixels to a CSS pixel, nor more than this many in all. */
const WATER_RATIO = 2;
const WATER_RATIO_SMALL = 1.5;
const WATER_MOST = 3_000_000;
/** The strands the water is lit by are soft too: at most this many pixels to a CSS pixel, as they are handed over every frame. */
const STRAND_RATIO = 1.25;
/** Phones and small windows: fewer particles, so the map stays smooth and the battery lasts. */
const MAX_PARTICLES_SMALL = 400;
/** A failed, empty or partial field is asked for again on a move this long after; any field is reloaded after RELOAD_MS. */
const RETRY_MS = 15 * 1000;
const RELOAD_MS = 5 * 60 * 1000;
/** Loads at once: the server makes a new hour from scratch, and finishes it even when another was picked meanwhile. */
const MAX_LOADS = 2;
/** Longest step a frame may take; a slow frame or a tab coming back does not throw the particles. */
const MAX_STEP_S = 0.05;
/** On a phone, frames closer together than this are skipped, ms: a 120 Hz screen draws the flow at 60, a 90 Hz one at 90. */
const MIN_FRAME_MS = 9.5;
/** With the map left alone this long, ms, frames come at half the pace: the drift looks the same and the battery lasts. */
const REST_AFTER_MS = 20_000;
const REST_FRAME_MS = 28;
/**
 * Frames usually further apart than this, ms, and the water is drawn coarser; if they still are, the flow is drawn without
 * it, with this share of the strands and without their sheen.
 */
const TIRED_MS = 26;
const TIRED_SHARE = 0.6;
/** The flow melts away before the map zooms or shows another hour, and in again once the new one is ready, ms. */
const LEAVE_MS = 160;
const ENTER_MS = 450;
/** How long a new view waits for the atolls in it, ms, so they come in together with the sea. */
const HOLD_MS = 700;
/** When an atoll joins a flow already on screen, this share of the particles moves to where the crowd is thinnest. */
const JOIN_SHARE = 0.35;
/** The particles stay as they are while the number the view wants is within this share of them. */
const COUNT_SLACK = 0.2;
/** The water's pattern hangs from a place on the map this near, px: farther off, the shader's numbers run out of digits. */
const ANCHOR_REACH_PX = 20_000;
/** A move that leaves fewer than this share of the particles in view starts the flow again there. */
const KEPT_SHARE = 0.4;

/**
 * Speed classes for drawing (knots, lower bound): slack and drifting, mild, strong, very strong. The edges sit between
 * the band speeds (lib/flow-wire.ts FLOW_KNOTS), so a channel's jet draws in its band's class; a wide gap
 * with no site's arrow is drawn at the slower speed its water has (wideGapShare), often a class lower. Very strong is a fixed
 * pink near the map's stop colour (the canvas cannot read the theme's --stop). Each step changes hue or lightness as well as width, so the legend's four strokes
 * (and the trails) can be told apart: grey slack, white mild, blue strong, red very strong.
 */
export const FLOW_CLASSES: readonly { from: number; label: string; rgb: string; width: number; alpha: number }[] = [
  { from: 0, label: "Slack", rgb: "150, 182, 194", width: 1.1, alpha: 0.5 },
  { from: 0.4, label: "Mild", rgb: "214, 243, 248", width: 1.5, alpha: 0.72 },
  { from: 2, label: "Strong", rgb: "120, 200, 255", width: 1.9, alpha: 0.88 },
  { from: 3.5, label: "Very strong", rgb: "255, 140, 152", width: 2.3, alpha: 0.95 },
];

export function flowClass(knots: number): number {
  let chosen = 0;
  for (let index = 1; index < FLOW_CLASSES.length; index += 1) if (knots >= FLOW_CLASSES[index].from) chosen = index;
  return chosen;
}

/** The legend's words; the lagoon part is approximate, and none of it is for navigation. */
export const FLOW_NOTE =
  "How the water moves this hour: through every reef gap and along the outer reefs from the forecast, the open sea from the ocean model. Inside the lagoon the flow is indicative only. Not for navigation.";

/** Strands swell from nothing to full in this many steps of width and brightness. */
const FADE_STEPS = 20;
/** Reduced motion's still lines: this many steps of this long, seconds, a trail's length in all. */
const STILL_STEPS = 24;
const STILL_STEP_S = TRAIL_S / STILL_STEPS;
/** A strand's width at its ends as a share of its crest's. */
const END_WIDTH = 0.3;
/** Pieces of a trail shorter than this are drawn as one, px. */
const LEAST_PIECE_PX = 2;
/** Under the fuller part of a strand (from this fade step up) lies a sheen, this many times as wide and this much as bright. */
const SHEEN_FROM = 11;
const SHEEN_WIDTH = 4;
const SHEEN_ALPHA = 0.12;
/** How far neighbouring pieces of a trail overlap, px. */
const SEAM_PX = 0.3;
/** Within this short of the next class, as a share of its edge, the two colours are mixed in BLEND_STEPS shades. */
const BLEND_REACH = 0.12;
const BLEND_STEPS = 3;

type Box = { south: number; west: number; north: number; east: number };

type Tone = { rgb: string; width: number; alpha: number };

/** What trails are drawn in, slowest first: each class's own colour, and between two classes the shades from one to the other. */
export const FLOW_TONES: readonly Tone[] = FLOW_CLASSES.flatMap((style, index) => {
  const next = FLOW_CLASSES[index + 1];
  if (!next) return [style];
  const mix = (a: number, b: number, share: number) => a + (b - a) * share;
  const from = style.rgb.split(",").map(Number);
  const to = next.rgb.split(",").map(Number);
  const shades = Array.from({ length: BLEND_STEPS }, (_, step) => {
    const share = (step + 1) / (BLEND_STEPS + 1);
    return {
      rgb: from.map((value, channel) => Math.round(mix(value, to[channel], share))).join(", "),
      width: mix(style.width, next.width, share),
      alpha: mix(style.alpha, next.alpha, share),
    };
  });
  return [style, ...shades];
});

/**
 * The tone a speed in knots is drawn in: its class's own, but just short of the next class the shades toward it. At the
 * edge itself it is the next class's in full, so fast water never looks slower than it is.
 */
export function flowTone(knots: number): number {
  const own = flowClass(knots);
  const next = FLOW_CLASSES[own + 1];
  const short = next ? (next.from - knots) / (next.from * BLEND_REACH) : 1;
  const shade = short < 1 ? BLEND_STEPS - Math.min(BLEND_STEPS - 1, Math.floor(short * BLEND_STEPS)) : 0;
  return own * (BLEND_STEPS + 1) + shade;
}

const eased = (t: number) => t * t * (3 - 2 * t);

/** Where along a strand, tail to head, it is widest and brightest. */
const CREST = 0.66;
/** Over the water they say which way it runs, so they are fullest close behind the head, with a long thin tail. */
const CREST_OVER_WATER = 0.82;

/** How full a strand is at `along` (0 its tail, 1 its head): it swells to its `crest` and slips away again ahead of it. */
const swell = (along: number, crest: number) => eased(Math.max(0, Math.min(1, along < crest ? along / crest : (1 - along) / (1 - crest))));

/** Light playing on the water: slow bright patches, a few hundred pixels wide, that drift over the strands. */
const glint = (x: number, y: number, seconds: number, depth: number) => 1 - depth + depth * Math.sin(x / 83 + seconds * 0.5 + 1.6 * Math.sin(y / 67 - seconds * 0.35));

/** Lit by the water the strands are streams of light: this much wider by class, and the faint ones brighter. */
const BOLD = [2.1, 1.6, 1.35, 1.25];

/**
 * One frame's trails, sorted by tone and by how full each piece is, so a frame is a few dozen strokes
 * however many trails there are.
 */
class Brush {
  private readonly paths: (Path2D | null)[] = new Array(FLOW_TONES.length * FADE_STEPS).fill(null);
  private last = -1;

  /** Lifts the pen: the next piece starts a new trail. */
  lift(): void {
    this.last = -1;
  }

  private static at(tone: number, share: number): number {
    return tone * FADE_STEPS + Math.max(0, Math.min(FADE_STEPS - 1, Math.floor(share * FADE_STEPS)));
  }

  private static width(at: number): number {
    const share = ((at % FADE_STEPS) + 1) / FADE_STEPS;
    return FLOW_TONES[Math.floor(at / FADE_STEPS)].width * (END_WIDTH + (1 - END_WIDTH) * share);
  }

  /** A piece of a trail from one point to the next, as full as `share` (0 to 1). */
  piece(tone: number, share: number, x0: number, y0: number, x1: number, y1: number): void {
    const at = Brush.at(tone, share);
    const path = (this.paths[at] ??= new Path2D());
    if (at !== this.last) {
      // Reaching a hair back into the piece before it, so no dark seam shows where the two meet.
      const back = this.last < 0 ? 0 : SEAM_PX / Math.max(SEAM_PX, Math.hypot(x1 - x0, y1 - y0));
      path.moveTo(x0 - (x1 - x0) * back, y0 - (y1 - y0) * back);
    }
    path.lineTo(x1, y1);
    this.last = at;
  }

  paint(context: CanvasRenderingContext2D, rich: boolean, bold: boolean): void {
    context.lineJoin = "round";
    // Butt ends, so neighbouring pieces do not overlap and show as beads.
    context.lineCap = "butt";
    // First a wide, faint sheen under the fuller parts, then the strands themselves.
    for (const sheen of rich ? [true, false] : [false]) {
      for (let at = 0; at < this.paths.length; at += 1) {
        const path = this.paths[at];
        if (!path || (sheen && at % FADE_STEPS < SHEEN_FROM)) continue;
        const { rgb, alpha } = FLOW_TONES[Math.floor(at / FADE_STEPS)];
        const share = ((at % FADE_STEPS) + 1) / FADE_STEPS;
        const lift = bold ? BOLD[Math.floor(at / FADE_STEPS / (BLEND_STEPS + 1))] : 1;
        context.lineWidth = Brush.width(at) * lift * (sheen ? SHEEN_WIDTH : 1);
        context.strokeStyle = `rgba(${rgb}, ${(Math.min(1, alpha * lift) * share ** 1.4 * (sheen ? SHEEN_ALPHA : 1)).toFixed(3)})`;
        context.stroke(path);
      }
    }
  }
}


function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function smallScreen(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(max-width: 767px), (pointer: coarse)").matches;
}

/** "Thu 14:00" from a Maldives wall hour. */
function shortHour(time: string): string {
  const ms = parseWall(time);
  if (!Number.isFinite(ms)) return "";
  // parseWall reads the wall clock as if it were UTC, so format in UTC to get the Maldives day and hour back.
  const wall = new Date(ms);
  return `${wall.toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" })} ${time.slice(11, 16)}`;
}

/**
 * The current-flow layer: particles with fading trails that drift through each atoll at the map's hour, fast through
 * the channels and along the walls, slow in the middle of the lagoon (lib/flow-raster.ts). Drawn on one canvas in its
 * own pane, under the pins. With reduced motion it draws still streamlines instead and redraws only when the map
 * moves. A legend keys the speeds and says how far to trust it.
 */
export function flowLayer(L: LeafletLib, map: LeafletMap, source: FlowSource | undefined): FlowLayer {
  const layer = new L.Layer();
  const paneName = "flowPane";
  let canvas: HTMLCanvasElement | null = null;
  /** The moving water under the strands: null where the browser cannot draw it, or the device could not keep up. */
  let waterCanvas: HTMLCanvasElement | null = null;
  let water: Water | null = null;
  let waterSeconds = 0;
  /** The box the water's field was last sampled over, and the map place its pattern hangs from; null before the first. */
  let sampled: Box | null = null;
  /** The rasters or the zoom changed since; and the field being made, with its box. */
  let stale = true;
  let making: { box: Box; part: ReturnType<typeof fieldInParts> } | null = null;
  /** The water's pixels are cut to one a CSS pixel: the first thing to go when frames come late. */
  let coarse = false;
  /** When the map was last moved or shown another hour, for resting. */
  let touched = 0;
  const onMove = () => {
    touched = performance.now();
  };
  /** Off while the map is scrolled out of the window: nobody sees it run. */
  let inSight = true;
  let sight: IntersectionObserver | null = null;
  let anchor: { zoom: number; x: number; y: number } | null = null;
  let legend: Control | null = null;
  let parts: { time: HTMLElement; note: HTMLElement } | null = null;
  /** Whether the legend's key and note show; null until the viewer folds or opens it. */
  let legendOpen: boolean | null = null;
  let time: string | null = null;
  let arrows: FlowArrows = new Map();
  let field: FlowFieldView | null = null;
  /** The hours whose loads are on the way, those since left included: one come back to waits for its own. */
  const onTheWay = new Set<string>();
  let failed = false;
  /** Set while the server has asked to wait (FlowLimited): the hour in view is then asked for again without a move. */
  let waiting: ReturnType<typeof setTimeout> | null = null;
  const stopWaiting = () => {
    if (waiting) clearTimeout(waiting);
    waiting = null;
  };
  /** When the field was last asked for (a load that came back or failed), for the retries in refresh. */
  let askedAt = 0;
  /** Rasters built for the current field and arrows, by way id; null while one is being built. */
  let rasters = new Map<string, FlowRaster | null>();
  let active: FlowRaster[] = [];
  /** Every atoll's ring points (the open sea's current) and the open-sea raster blended from them, made once per field. */
  let ocean: { for: FlowFieldView; points: OceanPoint[]; raster: FlowRaster | null | undefined } | null = null;
  const oceanFor = (current: FlowFieldView) => {
    if (ocean?.for !== current) ocean = { for: current, points: current.atolls.flatMap((atoll) => atoll.ocean), raster: undefined };
    return ocean;
  };
  let particles: FlowParticles | null = null;
  let frame = 0;
  let last = 0;
  let sinceTrail = 0;
  let zooming = false;
  /** The usual time between frames lately, ms, and whether this device could not keep up, so the flow is drawn lighter. */
  let pace = 0;
  let tired = false;
  /** Whether the flow on the canvas is the view's own and shown; false from when it is sent away until the next is ready. */
  let shown = false;
  /** Until when the next flow waits for the atolls in view (HOLD_MS). */
  let holdUntil = 0;
  let wiping: ReturnType<typeof setTimeout> | null = null;
  /** Where the canvas's corner was, and at what zoom, when a zoom began: the last frame scales with the map from there. */
  let frozen: { corner: LatLng; zoom: number } | null = null;
  let buildQueue: string[] = [];
  let buildTimer: ReturnType<typeof setTimeout> | null = null;
  const shapes = new Map<string, Promise<FlowShapes | null>>();
  const motion = typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

  const setNote = (text: string) => {
    if (parts) parts.note.textContent = text;
  };

  const shapesFor = (wayId: string): Promise<FlowShapes | null> => {
    let kept = shapes.get(wayId);
    if (!kept) {
      const asked = source ? source.shapes(wayId) : Promise.resolve(null);
      kept = asked;
      shapes.set(wayId, asked);
      asked.catch(() => {
        if (shapes.get(wayId) === asked) shapes.delete(wayId);
      });
    }
    return kept.catch(() => null);
  };

  const on = () => map.hasLayer(layer);

  const viewBox = () => {
    const bounds = map.getBounds();
    return { south: bounds.getSouth(), west: bounds.getWest(), north: bounds.getNorth(), east: bounds.getEast() };
  };

  const sizeCanvas = () => {
    if (!canvas) return;
    const size = map.getSize();
    const sharp = Math.min(2, window.devicePixelRatio || 1);
    const soft = Math.min(coarse ? 1 : smallScreen() ? WATER_RATIO_SMALL : WATER_RATIO, sharp, Math.sqrt(WATER_MOST / Math.max(1, size.x * size.y)));
    // Lit by the water, the strands are only what it reads them from, and soft: the canvas itself is not shown.
    const lit = water != null && !prefersReducedMotion();
    const ratio = lit ? Math.min(STRAND_RATIO, soft) : sharp;
    canvas.style.visibility = lit ? "hidden" : "";
    canvas.width = Math.round(size.x * ratio);
    canvas.height = Math.round(size.y * ratio);
    canvas.style.width = `${size.x}px`;
    canvas.style.height = `${size.y}px`;
    if (waterCanvas) {
      waterCanvas.width = Math.round(size.x * soft);
      waterCanvas.height = Math.round(size.y * soft);
      waterCanvas.style.width = `${size.x}px`;
      waterCanvas.style.height = `${size.y}px`;
    }
    place();
  };

  /** Keeps both canvases over the view while the map's own pane moves under a drag. */
  const place = () => {
    const corner = map.containerPointToLayerPoint([0, 0]);
    if (canvas) L.DomUtil.setPosition(canvas, corner);
    if (waterCanvas) L.DomUtil.setPosition(waterCanvas, corner);
  };

  const particleCount = () => {
    const size = map.getSize();
    const wanted = Math.round((size.x * size.y) / AREA_PER_PARTICLE);
    const most = smallScreen() ? MAX_PARTICLES_SMALL : MAX_PARTICLES;
    return Math.max(MIN_PARTICLES, Math.round(Math.min(most, wanted) * (tired ? TIRED_SHARE : water ? (smallScreen() ? OVER_WATER_SHARE_SMALL : OVER_WATER_SHARE) * (map.getZoom() <= FAR_ZOOM ? FAR_SHARE : 1) : 1)));
  };

  /** The atolls whose raster reaches into the view. */
  const inView = (): string[] => {
    if (!field) return [];
    const view = viewBox();
    const pad = 0.06;
    return field.atolls
      .filter((atoll) => {
        const box = atoll.box ?? shapeBoxes.get(atoll.wayId);
        return !box || (box.north + pad >= view.south && box.south - pad <= view.north && box.east + pad >= view.west && box.west - pad <= view.east);
      })
      .map((atoll) => atoll.wayId);
  };

  /** Outline boxes from the shapes, for fields saved before the server sent `box`. */
  const shapeBoxes = new Map<string, { south: number; north: number; west: number; east: number }>();

  const refreshActive = () => {
    const wanted = new Set(inView());
    const before = active;
    active = [...rasters.values()].filter((raster): raster is FlowRaster => raster != null && wanted.has(raster.wayId));
    // The open sea last, so where an atoll's raster covers a point that one takes the particle.
    const sea = field ? oceanFor(field) : null;
    if (sea) {
      if (sea.raster === undefined) {
        // Islands out on the open sea, and each outline's box (the atoll's own raster, once built, covers more).
        const outlines = sea.for.atolls.flatMap((atoll) => {
          const box = atoll.box ?? shapeBoxes.get(atoll.wayId);
          return box ? [box] : [];
        });
        sea.raster = buildSeaRaster(sea.points, [...(sea.for.land ?? []), ...outlines]);
      }
      if (sea.raster) active.push(sea.raster);
    }
    stale = true;
    making = null;
    if (!particles || !shown) return;
    // The flow on screen goes on: only particles whose raster is gone are placed again, and some move to a new atoll.
    particles.rebase(before.map((raster) => active.indexOf(raster)));
    if (active.some((raster) => !raster.regional && !before.includes(raster))) particles.retire(JOIN_SHARE);
  };

  /** Atolls in view whose raster is still to come. */
  const building = () => inView().some((wayId) => rasters.get(wayId) == null);

  const setOpacity = (value: string, ms: number) => {
    const pane = map.getPane(paneName);
    if (!pane) return;
    pane.style.transition = prefersReducedMotion() ? "none" : `opacity ${ms}ms ease-out`;
    pane.style.opacity = value;
  };

  /** Sends the flow away; the last frame stays on the canvas while it melts. */
  const leave = () => {
    shown = false;
    holdUntil = performance.now() + HOLD_MS;
    setOpacity("0", LEAVE_MS);
  };

  const enter = () => {
    if (shown) return;
    shown = true;
    setOpacity("1", ENTER_MS);
  };

  const keepCanvas = () => {
    if (wiping) clearTimeout(wiping);
    wiping = null;
  };

  /** Sends the flow away and wipes it: at once with reduced motion, where nothing should fade. */
  const wipe = () => {
    keepCanvas();
    stop();
    leave();
    if (prefersReducedMotion()) return clear();
    wiping = setTimeout(() => {
      wiping = null;
      clear();
    }, LEAVE_MS);
  };

  /** Builds the next raster in the queue, one per tick, so the map does not stall on a big atoll. */
  const buildNext = () => {
    buildTimer = null;
    const wayId = buildQueue.shift();
    if (!wayId || !field || !on()) return;
    const atoll = field.atolls.find((item) => item.wayId === wayId);
    const builtFor = field;
    const builtInto = rasters;
    if (!atoll || rasters.has(wayId)) {
      scheduleBuild();
      return;
    }
    rasters.set(wayId, null);
    void shapesFor(wayId).then((shape) => {
      // A new field or new arrows since: this build belongs to a map that is gone.
      if (field !== builtFor || rasters !== builtInto) return;
      if (!shape) {
        rasters.delete(wayId);
        scheduleBuild();
        return;
      }
      const box = shape.outline.reduce(
        (acc, [lat, lon]) => ({ south: Math.min(acc.south, lat), north: Math.max(acc.north, lat), west: Math.min(acc.west, lon), east: Math.max(acc.east, lon) }),
        { south: Infinity, north: -Infinity, west: Infinity, east: -Infinity },
      );
      shapeBoxes.set(wayId, box);
      const view = viewBox();
      const near = box.north + 0.06 >= view.south && box.south - 0.06 <= view.north && box.east + 0.06 >= view.west && box.west - 0.06 <= view.east;
      if (!near) {
        rasters.delete(wayId);
        scheduleBuild();
        return;
      }
      rasters.set(wayId, buildFlowRaster(atoll, shape, gatesOf(atoll, arrows), oceanFor(builtFor).points, wallsOf(builtFor, arrows)));
      refreshActive();
      start();
      scheduleBuild();
    });
  };

  const scheduleBuild = () => {
    if (buildTimer || buildQueue.length === 0) return;
    buildTimer = setTimeout(buildNext, 0);
  };

  const queueVisible = () => {
    const missing = inView().filter((wayId) => !rasters.has(wayId));
    buildQueue = [...missing, ...buildQueue.filter((wayId) => !missing.includes(wayId))];
    scheduleBuild();
  };

  const loadField = async () => {
    if (!source || !time) return;
    const asked = time;
    onTheWay.add(asked);
    failed = false;
    stopWaiting();
    setNote("Loading the flow…");
    showTime();
    try {
      const next = await source.load(asked);
      if (time !== asked) return;
      askedAt = Date.now();
      // A reload that brings the same field keeps the rasters built for it.
      if (!field || !sameField(field, next)) {
        // Its atolls are built one by one: the flow comes back once they are there, not lagoon by lagoon.
        if (shown) wipe();
        else holdUntil = performance.now() + HOLD_MS;
        field = next;
        rasters = new Map();
        active = [];
        buildQueue = [];
      }
      showTime();
    } catch (error) {
      if (time === asked) {
        askedAt = Date.now();
        failed = true;
        if (isFlowLimited(error)) {
          waiting = setTimeout(() => {
            waiting = null;
            failed = false;
            refresh();
            showTime();
          }, FLOW_LIMITED_RETRY_MS);
        }
        setNote(waiting ? "Many new hours were opened at once. The flow comes back by itself in a moment." : "The flow is unavailable right now");
        showTime();
      }
    } finally {
      onTheWay.delete(asked);
      // An hour picked while MAX_LOADS were on the way is asked for now; those passed in between never are. The load of
      // an hour since left changes nothing on a map that has its flow: refresh would start that flow over.
      if (time === asked || !field) refresh();
    }
  };

  /**
   * Loads the field when there is none, and again when the last load failed or came back with atolls left out (a while
   * later, RETRY_MS) or is older than RELOAD_MS: atolls whose series were not cached yet join on a later load.
   * When a load ends, refresh runs again, so an hour that changed meanwhile gets its own field.
   */
  const ensureField = (): boolean => {
    // No hour yet (the arrows come after the layer is added): nothing to load until setArrows.
    if (!time) return false;
    if (onTheWay.has(time) || onTheWay.size >= MAX_LOADS) {
      if (!field) setNote("Loading the flow…");
      return false;
    }
    const since = Date.now() - askedAt;
    const partial = field != null && (field.atolls.length === 0 || (field.missing ?? 0) > 0);
    const retry = (failed || partial) && since >= RETRY_MS;
    if (field && !retry && since < RELOAD_MS) return true;
    if (failed && !retry) return false;
    void loadField();
    return field != null;
  };

  /** The hour, and whether its flow is on the way: said here too because the note is folded away on a phone. */
  const showTime = () => {
    if (!parts) return;
    const state = field ? "" : waiting ? " · waiting…" : failed ? " · unavailable" : time && (onTheWay.has(time) || onTheWay.size >= MAX_LOADS) ? " · loading…" : "";
    parts.time.textContent = time ? `${shortHour(time)}${state}` : "";
  };

  /** After a move, zoom, new field or new arrows: what to build, and the words in the legend. */
  const refresh = () => {
    if (!on()) return;
    if (!source) return setNote("Not available here");
    if (map.getZoom() < FLOW_MIN_ZOOM) {
      clear();
      return setNote("Zoom in on an atoll to see it");
    }
    const settled = ensureField();
    // A field in hand goes on moving while a newer one is on the way, or did not come.
    if (!field) return;
    if (settled) setNote(field.atolls.length === 0 ? "The flow for this hour is still loading. Move the map in a moment." : FLOW_NOTE);
    refreshActive();
    queueVisible();
    start();
  };

  const clear = () => {
    const context = canvas?.getContext("2d");
    if (canvas && context) context.clearRect(0, 0, canvas.width, canvas.height);
    water?.clear();
  };

  /** Canvas pixel offsets for the frame: world pixel (at this zoom) minus these is the canvas position. */
  const projection = () => {
    const zoom = map.getZoom();
    const scale = 256 * 2 ** zoom;
    const origin = map.getPixelOrigin();
    const offset = map.containerPointToLayerPoint([0, 0]);
    return { scale, ox: origin.x + offset.x, oy: origin.y + offset.y };
  };

  const projectX = (lon: number, scale: number) => (scale * (lon + 180)) / 360;
  const projectY = (lat: number, scale: number) => {
    const sin = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
    return scale * (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI));
  };

  /** Draws every particle's trail as a strand of water: slim at both ends, fullest at its crest, light playing over it. */
  const drawParticles = (context: CanvasRenderingContext2D, flock: FlowParticles) => {
    const { scale, ox, oy } = projection();
    // Mercator's y is read off a parabola through the view's middle, under a pixel out at the corners of the widest view the
    // flow is drawn in: a sine and a logarithm for every point of every trail took a third of the frame.
    const view = viewBox();
    const middle = (view.south + view.north) / 2;
    const middleY = projectY(middle, scale) - oy;
    const slope = -scale / 360 / Math.cos((middle * Math.PI) / 180);
    const bend = (slope * Math.tan((middle * Math.PI) / 180) * Math.PI) / 360;
    const xPerLon = scale / 360;
    const x0 = 180 * xPerLon - ox;
    const seconds = last / 1000;
    const brush = new Brush();
    const trail = flock.trail;
    const crest = water ? CREST_OVER_WATER : CREST;
    const play = water ? 0.12 : 0.26;
    for (let index = 0; index < flock.count; index += 1) {
      const filled = flock.filled[index];
      const fading = eased(flock.opacity(index));
      if (filled < 1 || fading <= 0) continue;
      const head = flock.head[index];
      // Every point's age, seconds: the newest was kept sinceTrail ago, each older one TRAIL_EVERY_S before the next.
      const length = Math.min(TRAIL_S, sinceTrail + (filled - 1) * TRAIL_EVERY_S);
      if (length <= 0) continue;
      // A strand brightens as it grows: a short new one at full strength is a dot, not water.
      const visible = fading * Math.min(1, length / GROWN_S);
      const oldest = Math.min(filled - 1, Math.ceil((length - sinceTrail) / TRAIL_EVERY_S));
      brush.lift();
      let x = 0;
      let y = 0;
      let age = 0;
      for (let step = oldest; step >= -1; step -= 1) {
        const at = index * trail + ((head - step + trail) % trail);
        const up = (step < 0 ? flock.lat[index] : flock.trailLat[at]) - middle;
        const nx = x0 + (step < 0 ? flock.lon[index] : flock.trailLon[at]) * xPerLon;
        const ny = middleY + up * (slope + up * bend);
        const nextAge = step < 0 ? 0 : sinceTrail + step * TRAIL_EVERY_S;
        if (step < oldest) {
          // Slack water's points lie almost on one another: one piece does for several.
          if (step >= 0 && age <= length && Math.abs(nx - x) + Math.abs(ny - y) < LEAST_PIECE_PX) continue;
          // The trail ends part way along its oldest piece.
          if (age > length) {
            const cut = (age - length) / (age - nextAge);
            x += (nx - x) * cut;
            y += (ny - y) * cut;
            age = length;
          }
          // Coloured by the water under this piece, not under its head, so a fast patch shows where it is.
          const tone = flowTone(step < 0 ? flock.water[index] : flock.trailSpeed[at]);
          brush.piece(tone, swell(1 - (age + nextAge) / 2 / length, crest) * visible * glint(nx + ox, ny + oy, seconds, play), x, y, nx, ny);
        }
        x = nx;
        y = ny;
        age = nextAge;
      }
    }
    brush.paint(context, !tired && !water, water != null);
  };

  /** Runs a new flock ahead by a trail's length, out of sight, so the flow comes in whole and not as a field of dots. */
  const settle = (flock: FlowParticles, view: ReturnType<typeof viewBox>, degPerKnotSecond: number) => {
    flock.reset();
    sinceTrail = 0;
    for (let step = 0; step < TRAIL; step += 1) flock.step(TRAIL_EVERY_S, active, view, degPerKnotSecond, true);
  };

  /** Draws the water under the strands. Its field is made again when the rasters or the zoom change, or a drag nears its edge. */
  const drawWater = (seconds: number, view: ReturnType<typeof viewBox>) => {
    if (!water || !canvas) return;
    const size = map.getSize();
    const zoom = map.getZoom();
    const { scale, ox, oy } = projection();
    const high = (view.north - view.south) * FIELD_MARGIN;
    const wide = (view.east - view.west) * FIELD_MARGIN;
    // Made anew in good time: when a drag has used up half the margin.
    const near = !sampled || view.south - high / 2 < sampled.south || view.north + high / 2 > sampled.north || view.west - wide / 2 < sampled.west || view.east + wide / 2 > sampled.east;
    if ((stale || near) && !making) {
      stale = false;
      const box = { south: view.south - high, north: view.north + high, west: view.west - wide, east: view.east + wide };
      const reach = Math.min((1 + 2 * FIELD_MARGIN) / FIELD_STEP_PX, Math.sqrt(FIELD_MOST / Math.max(1, size.x * size.y)));
      making = { box, part: fieldInParts(active, box, Math.round(size.x * reach), Math.round(size.y * reach)) };
    }
    if (making) {
      const made = making.part(sampled && shown ? FIELD_PART_MS : Infinity);
      if (made) {
        water.setField(made);
        sampled = making.box;
        making = null;
      }
    }
    if (!sampled) return;
    if (!anchor || anchor.zoom !== zoom || Math.abs(ox - anchor.x) + Math.abs(oy - anchor.y) > ANCHOR_REACH_PX) anchor = { zoom, x: ox, y: oy };
    waterSeconds += seconds;
    const left = projectX(sampled.west, scale) - ox;
    const top = projectY(sampled.north, scale) - oy;
    const field = { left, top, width: projectX(sampled.east, scale) - ox - left, height: projectY(sampled.south, scale) - oy - top };
    water.draw({ width: size.x, height: size.y, seconds: waterSeconds, cornerX: ox - anchor.x, cornerY: oy - anchor.y, field, strands: canvas });
  };

  /** Opens the water's canvas, where the browser can draw it and motion is welcome. */
  const fillSea = () => {
    if (!waterCanvas || tired || prefersReducedMotion()) return;
    water = openWater(waterCanvas, FLOW_CLASSES, PX_PER_KNOT);
    sampled = null;
    making = null;
    sizeCanvas();
  };
  /** Without the water the strands carry the picture alone, as many as before and with their sheen. */
  const drainSea = () => {
    water?.clear();
    water?.close();
    water = null;
    sizeCanvas();
  };

  const tick = (now: number) => {
    frame = 0;
    if (!inSight) return;
    if (!canvas || !on() || zooming || active.length === 0 || map.getZoom() < FLOW_MIN_ZOOM) {
      if (!wiping && !zooming) clear();
      return;
    }
    if (!shown && now < holdUntil && building()) {
      frame = requestAnimationFrame(tick);
      return;
    }
    keepCanvas();
    if (prefersReducedMotion()) {
      drawStill();
      enter();
      return;
    }
    if (last && now - last < MIN_FRAME_MS && smallScreen()) {
      frame = requestAnimationFrame(tick);
      return;
    }
    const resting = now - touched > REST_AFTER_MS;
    if (resting && last && now - last < REST_FRAME_MS) {
      frame = requestAnimationFrame(tick);
      return;
    }
    // A device that keeps missing frames gets coarser water, then none and fewer strands, for as long as the map is open.
    if (last && shown && !tired && !resting) {
      pace += (Math.min(TIRED_MS * 2, now - last) - pace) * 0.02;
      if (pace > TIRED_MS && water && !coarse) {
        coarse = true;
        pace = 0;
        sizeCanvas();
      } else if (pace > TIRED_MS) {
        tired = true;
        drainSea();
        leave();
      }
    }
    const seconds = last ? Math.min(MAX_STEP_S, (now - last) / 1000) : 0;
    last = now;
    const count = particleCount();
    // A phone's address bar sliding away changes the size a little: that is no reason to start the flow over.
    const fresh = !particles || Math.abs(particles.count - count) > count * COUNT_SLACK;
    if (!particles || fresh) particles = new FlowParticles(count, TRAIL, Math.random, { even: true, eddies: true });
    const view = viewBox();
    const height = map.getSize().y;
    const degPerKnotSecond = (PX_PER_KNOT * (view.north - view.south)) / Math.max(1, height);
    if (fresh || !shown) settle(particles, view, degPerKnotSecond);
    sinceTrail += seconds;
    const record = sinceTrail >= TRAIL_EVERY_S;
    // The point kept is the particle's place now, so its age starts from nothing.
    if (record) sinceTrail = 0;
    particles.step(seconds, active, view, degPerKnotSecond, record);
    place();
    const context = canvas.getContext("2d");
    if (!context) return;
    const ratio = canvas.width / Math.max(1, map.getSize().x);
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawParticles(context, particles);
    drawWater(seconds, view);
    enter();
    frame = requestAnimationFrame(tick);
  };

  /** Reduced motion: still streamlines from a grid of seeds, each traced a trail's length forward. */
  const drawStill = () => {
    if (!canvas) return;
    place();
    const context = canvas.getContext("2d");
    if (!context) return;
    const size = map.getSize();
    const ratio = canvas.width / Math.max(1, size.x);
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const view = viewBox();
    const degPerKnotSecond = (PX_PER_KNOT * (view.north - view.south)) / Math.max(1, size.y);
    const lonScale = 1 / Math.cos((((view.south + view.north) / 2) * Math.PI) / 180);
    const { scale, ox, oy } = projection();
    const spacing = 30;
    const velocity = new Float64Array(2);
    const brush = new Brush();
    for (let gridY = spacing / 2; gridY < size.y; gridY += spacing) {
      for (let gridX = spacing / 2; gridX < size.x; gridX += spacing) {
        // Seeds jittered by a fixed hash of their place, so the lines do not stand in rows and do not jump on a redraw.
        const hash = Math.sin(gridX * 12.9898 + gridY * 78.233) * 43758.5453;
        const jitter = hash - Math.floor(hash);
        const x = gridX + (jitter - 0.5) * spacing * 0.9;
        const y = gridY + ((jitter * 7.13) % 1 - 0.5) * spacing * 0.9;
        const start = map.containerPointToLatLng([x, y]);
        let lat = start.lat;
        let lon = start.lng;
        const raster = active.find((item) => {
          const cell = cellAt(item, lat, lon);
          return cell >= 0 && !landAt(item, lat, lon);
        });
        if (!raster) continue;
        const points: [number, number][] = [[projectX(lon, scale) - ox, projectY(lat, scale) - oy]];
        let speed = 0;
        for (let step = 0; step < STILL_STEPS; step += 1) {
          if (!velocityAt(raster, lat, lon, velocity)) break;
          speed = Math.hypot(velocity[0], velocity[1]);
          const screen = screenFactor(speed);
          const nextLat = lat + velocity[1] * screen * degPerKnotSecond * STILL_STEP_S;
          const nextLon = lon + velocity[0] * screen * degPerKnotSecond * lonScale * STILL_STEP_S;
          const from = cellAt(raster, lat, lon);
          const to = cellAt(raster, nextLat, nextLon);
          if (stopsBetween(raster, from, to) || shoreBetween(raster, lat, lon, nextLat, nextLon)) break;
          lat = nextLat;
          lon = nextLon;
          points.push([projectX(lon, scale) - ox, projectY(lat, scale) - oy]);
        }
        if (points.length < 2) continue;
        // Standing still, a line has to say by its shape which way the water runs: fullest at its head.
        const tone = flowTone(speed);
        brush.lift();
        for (let at = 1; at < points.length; at += 1) {
          brush.piece(tone, eased((at - 0.5) / (points.length - 1)), points[at - 1][0], points[at - 1][1], points[at][0], points[at][1]);
        }
      }
    }
    brush.paint(context, true, false);
  };

  const start = () => {
    if (frame || !inSight || !on() || zooming) return;
    last = 0;
    frame = requestAnimationFrame(tick);
  };

  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };

  const buildLegend = () => {
    const control = new L.Control({ position: "topright" });
    control.onAdd = () => {
      const box = L.DomUtil.create("div", "dive-atlas-legend dive-flow-legend");
      L.DomEvent.disableClickPropagation(box);
      L.DomEvent.disableScrollPropagation(box);
      // The title is a button that folds the key and note away: folded from the start on a phone, where the map is small.
      const head = L.DomUtil.create("button", "dive-atlas-legend-title dive-flow-head", box) as HTMLButtonElement;
      head.type = "button";
      head.append("Current flow ");
      const at = L.DomUtil.create("span", "dive-flow-time", head);
      const chevron = L.DomUtil.create("span", "dive-flow-chevron", head);
      chevron.setAttribute("aria-hidden", "true");
      const body = L.DomUtil.create("div", "dive-flow-body", box);
      body.id = "dive-flow-legend-body";
      head.setAttribute("aria-controls", body.id);
      const list = L.DomUtil.create("ul", "dive-flow-key", body);
      for (const item of FLOW_CLASSES) {
        const row = L.DomUtil.create("li", "", list);
        const swatch = L.DomUtil.create("span", "dive-flow-swatch", row);
        // A strand as the map draws it, slim at both ends.
        swatch.style.background = `linear-gradient(90deg, rgba(${item.rgb}, 0), rgb(${item.rgb}) 55%, rgba(${item.rgb}, 0.2))`;
        swatch.style.height = `${item.width * 2}px`;
        row.append(item.label);
      }
      const note = L.DomUtil.create("p", "dive-atlas-legend-note dive-flow-note", body);
      const setOpen = (open: boolean) => {
        legendOpen = open;
        body.hidden = !open;
        head.setAttribute("aria-expanded", String(open));
        box.dataset.open = String(open);
      };
      setOpen(legendOpen ?? !smallScreen());
      L.DomEvent.on(head, "click", () => setOpen(!legendOpen));
      parts = { time: at, note };
      showTime();
      return box;
    };
    return control;
  };

  const onZoomStart = () => {
    onMove();
    zooming = true;
    stop();
    frozen = { corner: map.containerPointToLatLng([0, 0]), zoom: map.getZoom() };
    leave();
  };
  /** Holds the last frame on the water while the map zooms: it grows or shrinks with the tiles as it melts away. */
  const scaleWith = (center: LatLng, zoom: number) => {
    if (!canvas || !frozen) return;
    const pane = map.containerPointToLayerPoint([0, 0]);
    const middle = map.getSize().divideBy(2);
    const corner = map.project(frozen.corner, zoom).subtract(map.project(center, zoom)).add(middle).add(pane);
    L.DomUtil.setTransform(canvas, corner, map.getZoomScale(zoom, frozen.zoom));
    if (waterCanvas) L.DomUtil.setTransform(waterCanvas, corner, map.getZoomScale(zoom, frozen.zoom));
  };
  const onZoomAnim = (event: ZoomAnimEvent) => scaleWith(event.center, event.zoom);
  const onZoom = () => scaleWith(map.getCenter(), map.getZoom());
  const onZoomEnd = () => {
    zooming = false;
    frozen = null;
    // The field was made for the last zoom: closer in it would be coarse.
    stale = true;
    making = null;
    clear();
    place();
    refresh();
  };
  const onResize = () => {
    sizeCanvas();
    stale = true;
    making = null;
    refresh();
  };
  const onMotionChange = () => {
    stop();
    water?.clear();
    if (!water) fillSea();
    sizeCanvas();
    refresh();
  };
  const onMoveEnd = () => {
    if (prefersReducedMotion()) {
      start();
    } else if (shown && particles) {
      // A jump elsewhere: the new view's flow comes in whole. A drag keeps the flow it has.
      const view = viewBox();
      const flock = particles;
      let kept = 0;
      for (let index = 0; index < flock.count; index += 1) {
        if (flock.lat[index] >= view.south && flock.lat[index] <= view.north && flock.lon[index] >= view.west && flock.lon[index] <= view.east) kept += 1;
      }
      if (kept < flock.count * KEPT_SHARE) leave();
    }
    refresh();
  };

  layer.onAdd = () => {
    if (!map.getPane(paneName)) {
      const pane = map.createPane(paneName);
      pane.style.zIndex = "450";
      pane.style.pointerEvents = "none";
    }
    waterCanvas = L.DomUtil.create("canvas", "dive-flow-canvas leaflet-zoom-animated", map.getPane(paneName)) as HTMLCanvasElement;
    waterCanvas.setAttribute("aria-hidden", "true");
    // A phone takes the graphics chip back from a page in the background, and gives it again.
    L.DomEvent.on(waterCanvas, "webglcontextlost", (event: Event) => {
      event.preventDefault();
      water = null;
      sizeCanvas();
    });
    L.DomEvent.on(waterCanvas, "webglcontextrestored", fillSea);
    fillSea();
    canvas = L.DomUtil.create("canvas", "dive-flow-canvas leaflet-zoom-animated", map.getPane(paneName));
    canvas.setAttribute("aria-hidden", "true");
    sizeCanvas();
    leave();
    legend = buildLegend();
    legend.addTo(map);
    map.on("zoomstart", onZoomStart);
    map.on("zoomanim", onZoomAnim);
    map.on("zoom", onZoom);
    map.on("zoomend", onZoomEnd);
    onMove();
    map.on("move", onMove);
    map.on("moveend", onMoveEnd);
    if (typeof IntersectionObserver === "function") {
      sight = new IntersectionObserver((entries) => {
        inSight = entries[entries.length - 1].isIntersecting;
        if (inSight) start();
      });
      sight.observe(map.getContainer());
    }
    map.on("resize", onResize);
    motion?.addEventListener?.("change", onMotionChange);
    refresh();
    return layer;
  };

  layer.onRemove = () => {
    stop();
    keepCanvas();
    // Switched on again, it asks at once: there is no timer left to do it.
    if (waiting) failed = false;
    stopWaiting();
    map.off("zoomstart", onZoomStart);
    map.off("zoomanim", onZoomAnim);
    map.off("zoom", onZoom);
    map.off("zoomend", onZoomEnd);
    map.off("move", onMove);
    map.off("moveend", onMoveEnd);
    sight?.disconnect();
    sight = null;
    inSight = true;
    map.off("resize", onResize);
    motion?.removeEventListener?.("change", onMotionChange);
    if (buildTimer) clearTimeout(buildTimer);
    buildTimer = null;
    buildQueue = [];
    if (waterCanvas) L.DomEvent.off(waterCanvas);
    water?.close();
    water = null;
    waterCanvas?.remove();
    waterCanvas = null;
    canvas?.remove();
    canvas = null;
    legend?.remove();
    legend = null;
    parts = null;
    particles = null;
    return layer;
  };

  const setArrows = (nextTime: string, next: FlowArrows) => {
    const changedTime = nextTime !== time;
    const changedArrows = !sameArrows(arrows, next);
    if (changedTime) onMove();
    time = nextTime;
    arrows = next;
    if (changedTime) {
      field = null;
      failed = false;
      stopWaiting();
      showTime();
    }
    if (changedTime || changedArrows) {
      wipe();
      rasters = new Map();
      active = [];
      buildQueue = [];
      refresh();
    }
  };

  return { layer, setArrows };
}

function sameArrows(a: FlowArrows, b: FlowArrows): boolean {
  if (a.size !== b.size) return false;
  for (const [id, value] of a) {
    const other = b.get(id);
    if (!other || other.headingDeg !== value.headingDeg || other.knots !== value.knots || other.lat !== value.lat || other.lon !== value.lon) return false;
  }
  return true;
}

/** Whether two loads of a field carry the same flow, compared without serialising the lagoon grids. */
function sameField(a: FlowFieldView, b: FlowFieldView): boolean {
  if (a.time !== b.time || a.atolls.length !== b.atolls.length) return false;
  return a.atolls.every((atoll, index) => {
    const other = b.atolls[index];
    return (
      atoll.wayId === other.wayId &&
      atoll.lagoon?.vectors === other.lagoon?.vectors &&
      JSON.stringify([atoll.lagoon && { ...atoll.lagoon, vectors: "" }, atoll.ocean, atoll.channels, atoll.walls, atoll.gaps, atoll.reef]) ===
        JSON.stringify([other.lagoon && { ...other.lagoon, vectors: "" }, other.ocean, other.channels, other.walls, other.gaps, other.reef])
    );
  });
}

/**
 * Every wall site's arrow this hour (outer walls and strait walls, FlowAtoll.walls, of every atoll in the field): near
 * its pin the water along the reef runs as its own forecast says. A neighbour's walls count too, so a strait between two
 * atolls follows its pins on either side.
 */
export function wallsOf(field: Pick<FlowFieldView, "atolls">, arrows: FlowArrows): FlowVector[] {
  const walls: FlowVector[] = [];
  for (const atoll of field.atolls) {
    for (const id of atoll.walls ?? []) {
      const arrow = arrows.get(id);
      if (arrow) walls.push(arrow);
    }
  }
  return walls;
}

/**
 * An atoll's gates this hour: every reef gap at its own heading, speed and width, except that a gap with a catalog
 * channel site in it takes that site's forecast (its band speed, and its flood or ebb along the gap's own axis, so the
 * water still crosses the whole gap); and each catalog channel site in no gap at its own arrow and width, as before.
 */
export function gatesOf(atoll: FlowAtoll, arrows: FlowArrows): FlowChannel[] {
  const inGap = new Set<string>();
  const gates: FlowChannel[] = (atoll.gaps ?? []).map((gap) => {
    gap.siteIds.forEach((id) => inGap.add(id));
    const own = gap.siteIds.map((id) => arrows.get(id)).find((arrow) => arrow != null);
    let headingDeg = gap.headingDeg;
    let knots = gap.knots;
    if (own) {
      const turn = (((own.headingDeg - gap.headingDeg) % 360) + 540) % 360 - 180;
      if (Math.abs(turn) > 90) headingDeg = (gap.headingDeg + 180) % 360;
      knots = own.knots;
    }
    const band = !own && gap.bandKnots != null ? { bandKnots: gap.bandKnots } : {};
    return { lat: gap.lat, lon: gap.lon, headingDeg, knots, widthKm: gap.widthM / 1000, ...band };
  });
  for (const { id, widthM } of atoll.channels) {
    if (inGap.has(id)) continue;
    const arrow = arrows.get(id);
    if (arrow) gates.push({ ...arrow, widthKm: widthM != null ? widthM / 1000 : DEFAULT_CHANNEL_KM });
  }
  return gates;
}
