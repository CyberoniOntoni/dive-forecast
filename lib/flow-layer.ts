import { SECTION_TO_CORE } from "./flow-balance";
import type { Control, LatLng, Layer, Map as LeafletMap, ZoomAnimEvent } from "leaflet";
import { parseWall } from "./forecast";
import { flowRasterSteps, buildSeaRaster, DEFAULT_CHANNEL_KM, FlowParticles, screenFactor, stopsBetween, velocityAt, cellAt, landAt, shoreBetween, type FlowBeside, type FlowChannel, type FlowRaster, type FlowShapes, type FlowVector, type OceanPoint } from "./flow-raster";
import { gridInParts, Motes, openPlankton, sameChance, type Plankton, type ViewBoxPx, type WaterGrid } from "./flow-plankton";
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
/** A drifter's path is kept this long, seconds: the longest a spark it leaves behind glows, where the water is strong. */
const TRAIL_S = 1.7;
/** Where the water is still, one glows this long. */
const GLOW_LEAST_S = 0.8;
/** A spark flares up in this many seconds, then dies away. */
const FLARE_S = 0.24;
/** Of the points a drifter passes, about one in this many px of its path lights a spark, and never more than this share. */
const SPARK_EVERY_PX = 3.4;
const SPARK_MOST = 0.8;
/** A drifter's own spark is this wide, px, glow and all, before its size and the water's speed; one it leaves behind, less. */
const DRIFTER_PX = 23;
const SPARK_PX = 12.5;
/** Fainter than this a spark is not worth drawing. */
const LEAST_GLOW = 0.06;
/** No two drifters run closer than about this, px: of two that do, the later one fades out, and back in once there is room. */
const ROOM_PX = 5;
/** The share of a path that may lie on others: more for one already drawn, so none flickers. */
const ROOM_SHARE = 0.4;
const ROOM_SHARE_DRAWN = 0.65;
const ROOM_FADE_S = 0.35;
/** Trail points are kept this often; the trail's end slides between them, so it draws in smoothly and never jumps. */
const TRAIL_EVERY_S = 0.12;
const TRAIL = Math.ceil(TRAIL_S / TRAIL_EVERY_S) + 2;
/** Screen area per particle, px². */
const AREA_PER_PARTICLE = 1050;
const MIN_PARTICLES = 150;
const MAX_PARTICLES = 680;
/** Zoomed far out the whole country's sea is in view: this share of the drifters there, or it is all sparks. */
const FAR_ZOOM = 9;
const FAR_SHARE = 0.6;
/** Phones and small windows: fewer particles, so the map stays smooth and the battery lasts. */
const MAX_PARTICLES_SMALL = 400;
/**
 * Where the browser can draw with the graphics chip the sea is full of plankton (lib/flow-plankton.ts): a mote to this many
 * px² of its water, and at most this many. Elsewhere, and with reduced motion, the drifters above are drawn on a plain canvas.
 */
const AREA_PER_MOTE = 38;
const MAX_MOTES = 15_000;
const MAX_MOTES_SMALL = 6_500;
/** The plankton's canvas has no more pixels than this. */
const SEA_MOST = 4_000_000;
/** The water is sampled this far past the view, as a share of it, so a drag stays on it. */
const GRID_MARGIN = 0.25;
/** A new sampling is made in parts, this many ms of each frame: few while the last one is on screen, more while nothing is. */
const GRID_PART_MS = 3;
/** An atoll's raster is built this long at a time, ms, with the page free to draw and answer in between. */
const BUILD_PART_MS = 8;
const GRID_PART_UNSEEN_MS = 14;
/** A new flow runs this many steps this long, seconds, out of sight, a few a frame, so it comes in whole with its glow. */
const SOAK_STEPS = 12;
const SOAK_STEP_S = 0.2;
const SOAK_A_FRAME = 3;
/** The map's pixels are counted from a corner this near the view, px: far off, a phone's shader runs out of digits. */
const ANCHOR_REACH_PX = 50_000;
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
/** Frames usually further apart than this, ms, and the flow is drawn with this share of the drifters. */
const TIRED_MS = 26;
const TIRED_SHARE = 0.6;
/** The plankton is let go only past this, ms: a phone saving its battery shows 30 frames a second however little is drawn. */
const SEA_TIRED_MS = 37;
/** The flow melts away before the map zooms or shows another hour, and in again once the new one is ready, ms. */
const LEAVE_MS = 160;
const ENTER_MS = 450;
/** How long a new view waits for the atolls in it, ms, so they come in together with the sea. */
const HOLD_MS = 700;
/** When an atoll joins a flow already on screen, this share of the particles moves to where the crowd is thinnest. */
const JOIN_SHARE = 0.35;
/** The particles stay as they are while the number the view wants is within this share of them. */
const COUNT_SLACK = 0.2;
/** A move that leaves fewer than this share of the particles in view starts the flow again there. */
const KEPT_SHARE = 0.4;

/**
 * Speed classes for drawing (knots, lower bound): slack and drifting, mild, strong, very strong. The edges sit between
 * the band speeds (lib/flow-wire.ts FLOW_KNOTS), so a channel's jet draws in its band's class; a wide gap
 * with no site's arrow is drawn at the slower speed its water has (wideGapShare), often a class lower. Very strong is a fixed
 * rose near the map's stop colour (the canvas cannot read the theme's --stop). `glow` is the light around a spark, `heart` the
 * spark itself: deep blue slack, blue mild, ice blue strong, rose very strong, each brighter than the one before.
 */
export const FLOW_CLASSES: readonly { from: number; label: string; heart: string; glow: string }[] = [
  { from: 0, label: "Slack", heart: "150, 200, 255", glow: "50, 115, 255" },
  { from: 0.55, label: "Mild", heart: "220, 243, 255", glow: "38, 142, 255" },
  { from: 1.8, label: "Strong", heart: "240, 254, 255", glow: "70, 205, 255" },
  { from: 4.6, label: "Very strong", heart: "255, 236, 242", glow: "255, 84, 140" },
];

export function flowClass(knots: number): number {
  let chosen = 0;
  for (let index = 1; index < FLOW_CLASSES.length; index += 1) if (knots >= FLOW_CLASSES[index].from) chosen = index;
  return chosen;
}

/** The legend's words; the lagoon part is approximate, and none of it is for navigation. */
export const FLOW_NOTE =
  "How the water moves this hour: through every reef gap and along the outer reefs from the forecast, the open sea from the ocean model. Inside the lagoon the flow is indicative only. Not for navigation.";

/** Still lines are traced in this many steps. */
const STILL_STEPS = 14;
const STILL_STEP_S = TRAIL_S / STILL_STEPS;
const eased = (t: number) => t * t * (3 - 2 * t);

/** How brightly the water lights its plankton at a speed in knots, 0 to 1: never less for more. */
export const stirred = (knots: number) => Math.min(1, 0.34 + 0.66 * (Math.max(0, knots) / 2.2) ** 0.65);

/** A number from 0 to 1 that is always the same for the same place or drifter: what makes each spark its own. */
const chance = (own: number) => {
  const x = Math.sin(own * 12.9898) * 43758.5453;
  return x - Math.floor(x);
};

/**
 * A drifter's path on the screen, newest point first: where, how long ago, the water's speed there, and a number of its own
 * for each point. Used again for every drifter.
 */
type Path = { xs: number[]; ys: number[]; ages: number[]; speeds: number[]; owns: number[] };
const newPath = (): Path => ({ xs: [], ys: [], ages: [], speeds: [], owns: [] });

/** Which parts of the view already have a drifter in them. */
class Room {
  private readonly columns: number;
  private readonly taken: Uint8Array;

  constructor(width: number, height: number) {
    this.columns = Math.ceil(width / ROOM_PX) + 2;
    this.taken = new Uint8Array(this.columns * (Math.ceil(height / ROOM_PX) + 2));
  }

  private at(x: number, y: number): number {
    const column = Math.floor(x / ROOM_PX + 0.5);
    const row = Math.floor(y / ROOM_PX + 0.5);
    return column < 0 || row < 0 || column > this.columns - 2 ? -1 : row * this.columns + column;
  }

  /** Whether the path has room of its own; if it does, it is taken from those after it. */
  take({ xs, ys }: Path, drawn: boolean): boolean {
    let met = 0;
    for (let at = 0; at < xs.length; at += 1) {
      const cell = this.at(xs[at], ys[at]);
      if (cell >= 0 && this.taken[cell]) met += 1;
    }
    if (met > xs.length * (drawn ? ROOM_SHARE_DRAWN : ROOM_SHARE)) return false;
    for (let at = 0; at < xs.length; at += 1) {
      const cell = this.at(xs[at], ys[at]);
      if (cell < 0) continue;
      // The four cells that meet nearest the point.
      const right = xs[at] / ROOM_PX + 0.5 - Math.floor(xs[at] / ROOM_PX + 0.5) > 0.5 ? 1 : -1;
      const down = (ys[at] / ROOM_PX + 0.5 - Math.floor(ys[at] / ROOM_PX + 0.5) > 0.5 ? 1 : -1) * this.columns;
      this.taken[cell] = this.taken[cell + right] = this.taken[cell + down] = this.taken[cell + down + right] = 1;
    }
    return true;
  }
}

/** Sparks are drawn once, this wide, px, and stamped: a clear heart in a soft glow, and a dying one with no heart left. */
const STAMP_PX = 64;

function stamp(heart: string, glow: string, dying: boolean): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = STAMP_PX;
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  const half = STAMP_PX / 2;
  const light = context.createRadialGradient(half, half, 0, half, half, half);
  const core = dying ? glow : heart;
  light.addColorStop(0, `rgba(${core}, 1)`);
  light.addColorStop(0.085, `rgba(${core}, ${dying ? 0.9 : 1})`);
  light.addColorStop(0.16, `rgba(${glow}, 0.72)`);
  light.addColorStop(0.3, `rgba(${glow}, 0.3)`);
  light.addColorStop(0.55, `rgba(${glow}, 0.09)`);
  light.addColorStop(1, `rgba(${glow}, 0)`);
  context.fillStyle = light;
  context.fillRect(0, 0, STAMP_PX, STAMP_PX);
  return canvas;
}

/** Plankton blooms: wide slow patches, a few hundred px across, where the drifters are a little brighter. 0.7 to 1. */
const bloom = (x: number, y: number, now: number) => 0.85 + 0.15 * Math.sin(x / 97 + now * 0.22 + 1.7 * Math.sin(y / 83 - now * 0.17));

type Stamps = readonly { live: HTMLCanvasElement; dying: HTMLCanvasElement }[];
const makeStamps = (): Stamps => FLOW_CLASSES.map(({ heart, glow }) => ({ live: stamp(heart, glow, false), dying: stamp(heart, glow, true) }));

/**
 * Draws one drifter as the plankton that glows in the Maldives at night: its own spark, and those it stirred on its way,
 * which flare up and die where they are. They thin out and fade behind it, so even a still picture shows which way it runs.
 * `own` tells it from the others, `now` (seconds) lets it shimmer.
 */
function drawPlankton(context: CanvasRenderingContext2D, stamps: Stamps, { xs, ys, ages, speeds, owns }: Path, own: number, strength: number, now: number): void {
  // Few are big and most are small, as with stars.
  const size = 0.72 + 0.75 * chance(own + 0.5) ** 3;
  const put = (kind: number, x: number, y: number, wide: number, light: number) => {
    if (light < LEAST_GLOW) return;
    // A fainter spark is smaller and bluer rather than see-through: white let down turns grey.
    const across = wide * (0.62 + 0.38 * Math.min(1, light));
    const seen = Math.min(1, light * 1.7);
    // Its clear heart comes and goes over the last of the light, not at once.
    const heart = Math.max(0, Math.min(1, (light - 0.32) / 0.2));
    if (heart < 1) {
      context.globalAlpha = seen * (1 - heart);
      context.drawImage(stamps[kind].dying, x - across / 2, y - across / 2, across, across);
    }
    if (heart > 0) {
      context.globalAlpha = seen * heart;
      context.drawImage(stamps[kind].live, x - across / 2, y - across / 2, across, across);
    }
  };
  for (let at = xs.length - 1; at > 0; at -= 1) {
    const knots = speeds[at];
    const lit = stirred(knots);
    const life = GLOW_LEAST_S + (TRAIL_S - GLOW_LEAST_S) * lit;
    const age = ages[at];
    const mine = owns[at];
    if (age >= life) continue;
    const apart = PX_PER_KNOT * knots * screenFactor(knots) * TRAIL_EVERY_S;
    if (chance(mine) > Math.min(SPARK_MOST, apart / SPARK_EVERY_PX)) continue;
    // Beside the path, not on it, and drifting off it as it dies.
    const turn = 2 * Math.PI * chance(mine + 0.3);
    const off = (1.1 + 2.6 * (age / life)) * chance(mine + 0.7);
    // One in a few flares nearly as bright as the drifter itself.
    const flare = 0.42 + 0.6 * chance(mine + 0.5) ** 3;
    const light = strength * lit * flare * eased(Math.min(1, age / FLARE_S)) * (1 - age / life) ** 1.4 * 1.5;
    put(flowClass(knots), xs[at] + off * Math.cos(turn), ys[at] + off * Math.sin(turn), SPARK_PX * (0.75 + 0.7 * chance(mine + 0.2)) * (0.8 + 0.35 * lit), light);
  }
  const lit = stirred(speeds[0]);
  const shimmer = 0.86 + 0.14 * Math.sin(now * (1.6 + 2.2 * chance(own + 0.1)) + 2 * Math.PI * chance(own + 0.9));
  put(flowClass(speeds[0]), xs[0], ys[0], DRIFTER_PX * size * (0.7 + 0.45 * lit), strength * lit * shimmer * (0.75 + 0.35 * size));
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
  /** When the map was last moved or shown another hour, for resting. */
  let touched = 0;
  const onMove = () => {
    touched = performance.now();
  };
  /** Off while the map is scrolled out of the window: nobody sees it run. */
  let inSight = true;
  let sight: IntersectionObserver | null = null;
  /** The plankton, drawn by the graphics chip: null where the browser cannot, or the device could not keep up. */
  let seaCanvas: HTMLCanvasElement | null = null;
  let sea: Plankton | null = null;
  let motes: Motes | null = null;
  let grid: WaterGrid | null = null;
  let making: ReturnType<typeof gridInParts> | null = null;
  /** The rasters changed since the grid was sampled. */
  let stale = true;
  let anchor: { zoom: number; x: number; y: number } | null = null;
  let lastView: ViewBoxPx | null = null;
  /** Steps a new flow still has to run out of sight; null when it has not begun. */
  let soaking: number | null = null;
  /** Fewer motes and pixels: the first thing to go when frames come late. */
  let coarse = false;
  /** How much room each drifter has had of late, 0 to 1. */
  let space: number[] = [];
  /** The stamps the sparks are drawn with, made when first needed. */
  let stamps: Stamps | null = null;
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
    canvas.width = Math.round(size.x * sharp);
    canvas.height = Math.round(size.y * sharp);
    canvas.style.width = `${size.x}px`;
    canvas.style.height = `${size.y}px`;
    if (seaCanvas) {
      const fine = Math.min(coarse ? 1 : 2, sharp, Math.sqrt(SEA_MOST / Math.max(1, size.x * size.y)));
      seaCanvas.width = Math.round(size.x * fine);
      seaCanvas.height = Math.round(size.y * fine);
      seaCanvas.style.width = `${size.x}px`;
      seaCanvas.style.height = `${size.y}px`;
    }
    place();
  };

  /** Keeps the canvas over the view while the map's own pane moves under a drag. */
  const place = () => {
    const corner = map.containerPointToLayerPoint([0, 0]);
    if (canvas) L.DomUtil.setPosition(canvas, corner);
    if (seaCanvas) L.DomUtil.setPosition(seaCanvas, corner);
  };

  const particleCount = () => {
    const size = map.getSize();
    const wanted = Math.round((size.x * size.y) / AREA_PER_PARTICLE);
    const most = smallScreen() ? MAX_PARTICLES_SMALL : MAX_PARTICLES;
    return Math.max(MIN_PARTICLES, Math.round(Math.min(most, wanted) * (tired ? TIRED_SHARE : map.getZoom() <= FAR_ZOOM ? FAR_SHARE : 1)));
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
    const open = field ? oceanFor(field) : null;
    if (open) {
      if (open.raster === undefined) {
        // Islands out on the open sea, and each outline's box (the atoll's own raster, once built, covers more).
        const outlines = open.for.atolls.flatMap((atoll) => {
          const box = atoll.box ?? shapeBoxes.get(atoll.wayId);
          return box ? [box] : [];
        });
        open.raster = buildSeaRaster(open.points, [...(open.for.land ?? []), ...outlines], open.for.sea);
      }
      if (open.raster) active.push(open.raster);
    }
    if (active.length !== before.length || active.some((raster, at) => raster !== before[at])) {
      stale = true;
      making = null;
    }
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
    soaking = null;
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
      const steps = flowRasterSteps(atoll, shape, gatesOf(atoll, arrows), oceanFor(builtFor).points, wallsOf(builtFor, arrows), {
        sea: builtFor.sea,
        ...atollsBeside(builtFor, wayId, shape.neighbours ?? [], arrows),
      });
      const buildOn = () => {
        buildTimer = null;
        // A new hour or new arrows meanwhile: its own atolls wait for this one to stop.
        if (field !== builtFor || rasters !== builtInto) return scheduleBuild();
        const until = performance.now() + BUILD_PART_MS;
        let step = steps.next();
        while (!step.done && performance.now() < until) step = steps.next();
        if (!step.done) {
          buildTimer = setTimeout(buildOn, 0);
          return;
        }
        rasters.set(wayId, step.value);
        refreshActive();
        start();
        scheduleBuild();
      };
      buildOn();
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
    sea?.clear();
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

  /** Draws every drifter and the sparks behind it. */
  const drawFlock = (context: CanvasRenderingContext2D, flock: FlowParticles, seconds: number) => {
    const { scale, ox, oy } = projection();
    const size = map.getSize();
    // Mercator's y is read off a parabola through the view's middle, under a pixel out at the corners of the widest view the
    // flow is drawn in: a sine and a logarithm for every point of every trail took a third of the frame.
    const view = viewBox();
    const middle = (view.south + view.north) / 2;
    const middleY = projectY(middle, scale) - oy;
    const slope = -scale / 360 / Math.cos((middle * Math.PI) / 180);
    const bend = (slope * Math.tan((middle * Math.PI) / 180) * Math.PI) / 360;
    const xPerLon = scale / 360;
    const x0 = 180 * xPerLon - ox;
    const place = (lat: number) => middleY + (lat - middle) * (slope + (lat - middle) * bend);
    const room = new Room(size.x, size.y);
    const path = newPath();
    const { xs, ys, ages, speeds, owns } = path;
    stamps ??= makeStamps();
    context.globalCompositeOperation = "lighter";
    for (let index = 0; index < flock.count; index += 1) {
      const fading = eased(flock.opacity(index));
      if (flock.filled[index] < 1 || fading <= 0) continue;
      xs.length = ys.length = ages.length = speeds.length = owns.length = 0;
      xs.push(x0 + flock.lon[index] * xPerLon);
      ys.push(place(flock.lat[index]));
      ages.push(0);
      speeds.push(flock.water[index]);
      owns.push(index);
      for (let step = 0; step < flock.filled[index]; step += 1) {
        const age = sinceTrail + step * TRAIL_EVERY_S;
        if (age >= TRAIL_S) break;
        const at = index * flock.trail + ((flock.head[index] - step + flock.trail) % flock.trail);
        const lat = flock.trailLat[at];
        const lon = flock.trailLon[at];
        xs.push(x0 + lon * xPerLon);
        ys.push(place(lat));
        ages.push(age);
        speeds.push(flock.trailSpeed[at]);
        // The point's own place on the map: it stays the same spark for as long as it glows.
        owns.push(lat * 9173 + lon * 7919);
      }
      const had = space[index] ?? 1;
      const free = Math.max(0, Math.min(1, had + (room.take(path, had > 0.5) ? seconds : -seconds) / ROOM_FADE_S));
      space[index] = free;
      if (free > 0) drawPlankton(context, stamps, path, index, fading * eased(free) * bloom(xs[0] + ox, ys[0] + oy, last / 1000), last / 1000);
    }
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
  };

  /** Runs a new flock ahead by a trail's length, out of sight, so the flow comes in whole and not as a field of dots. */
  const settle = (flock: FlowParticles, view: ReturnType<typeof viewBox>, degPerKnotSecond: number) => {
    flock.reset();
    space = [];
    sinceTrail = 0;
    for (let step = 0; step < TRAIL; step += 1) flock.step(TRAIL_EVERY_S, active, view, degPerKnotSecond, true);
  };

  /** Draws the plankton; false while its water is still being sampled and there is nothing to show. `still`: all of it now, as one picture. */
  const drawSea = (surface: Plankton, seconds: number, still = false): boolean => {
    const { scale, ox, oy } = projection();
    const size = map.getSize();
    const zoom = map.getZoom();
    if (!anchor || anchor.zoom !== zoom || Math.abs(ox - anchor.x) + Math.abs(oy - anchor.y) > ANCHOR_REACH_PX) {
      anchor = { zoom, x: Math.round(ox), y: Math.round(oy) };
      grid = making = null;
      if (shown) leave();
    }
    const { x: fromX, y: fromY } = anchor;
    const view = { left: ox - fromX, top: oy - fromY, width: size.x, height: size.y };
    const wide = size.x * GRID_MARGIN;
    const high = size.y * GRID_MARGIN;
    // Sampled anew in good time: when a drag has used up half the margin.
    const near =
      !grid ||
      view.left - wide / 2 < grid.left ||
      view.top - high / 2 < grid.top ||
      view.left + view.width + wide / 2 > grid.left + grid.columns * grid.cell ||
      view.top + view.height + high / 2 > grid.top + grid.rows * grid.cell;
    if ((stale || near) && !making) {
      stale = false;
      making = gridInParts(
        active,
        { left: view.left - wide, top: view.top - high, width: size.x + 2 * wide, height: size.y + 2 * high },
        (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + fromY)) / scale))) * 180) / Math.PI,
        (x) => ((x + fromX) / scale) * 360 - 180,
        active.reduce(
          (known, raster) => ({
            left: Math.min(known.left, projectX(raster.west, scale) - fromX),
            right: Math.max(known.right, projectX(raster.west + raster.columns * raster.stepLon, scale) - fromX),
            top: Math.min(known.top, projectY(raster.south + raster.rows * raster.stepLat, scale) - fromY),
            bottom: Math.max(known.bottom, projectY(raster.south, scale) - fromY),
          }),
          { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity },
        ),
        PX_PER_KNOT,
      );
    }
    if (making) {
      const made = making(still ? Infinity : shown ? GRID_PART_MS : GRID_PART_UNSEEN_MS);
      if (made) {
        grid = made;
        making = null;
        // A flow still on its way in starts over on the new water.
        if (!shown) soaking = null;
      } else if (!shown) return false;
    }
    if (!grid) return false;
    const count = Math.round(Math.min(smallScreen() ? MAX_MOTES_SMALL : MAX_MOTES, (size.x * size.y) / AREA_PER_MOTE));
    if (still || !motes || Math.abs(motes.count - count) > count * COUNT_SLACK) {
      motes = new Motes(count, stirred, PX_PER_KNOT, still ? sameChance() : Math.random);
      if (shown) leave();
    }
    // Fewer where the view is mostly land. The flow goes on: those too many go out, those missing come in.
    motes.wanted = Math.round(motes.count * Math.min(1, grid.share + 0.1) * (coarse ? 0.5 : 1));
    if (!shown) {
      if (soaking == null) {
        surface.clear();
        motes.fill(grid, view);
        lastView = null;
        soaking = SOAK_STEPS;
      }
      for (let step = 0; (still || step < SOAK_A_FRAME) && soaking > 0; step += 1, soaking -= 1) {
        motes.step(SOAK_STEP_S, grid, view);
        surface.soak(motes, size.x, size.y, SOAK_STEP_S);
      }
      if (soaking > 0) return false;
    }
    motes.step(seconds, grid, view);
    if (!surface.draw(motes, size.x, size.y, seconds, lastView ? view.left - lastView.left : 0, lastView ? view.top - lastView.top : 0)) {
      // No room for it on the graphics chip: the plain canvas takes over, once this one is given back.
      sea = null;
      surface.close();
      leave();
      return false;
    }
    lastView = view;
    return true;
  };

  const openSea = () => {
    if (!seaCanvas || tired) return;
    sea = openPlankton(seaCanvas, FLOW_CLASSES.map((item) => item.glow), FLOW_CLASSES.map((item) => item.from));
    seaCanvas.style.display = sea ? "" : "none";
    grid = making = motes = null;
    stale = true;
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
      if (sea) {
        // One moment of the same sea, made anew for this view.
        place();
        leave();
        if (!drawSea(sea, SOAK_STEP_S, true)) drawStill();
      } else drawStill();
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
    // A device that keeps missing frames gets fewer drifters, for as long as the map is open.
    if (last && shown && !tired && !resting) {
      pace += (Math.min(TIRED_MS * 2, now - last) - pace) * 0.02;
      const late = pace > (sea ? SEA_TIRED_MS : TIRED_MS);
      if (late && sea && !coarse) {
        coarse = true;
        pace = 0;
        sizeCanvas();
      } else if (late) {
        // The graphics chip cannot keep up either way: the drifters alone are far less to draw.
        sea?.clear();
        sea?.close();
        sea = null;
        tired = true;
        leave();
      }
    }
    const seconds = last ? Math.min(MAX_STEP_S, (now - last) / 1000) : 0;
    last = now;
    if (sea) {
      place();
      if (drawSea(sea, seconds)) enter();
      frame = requestAnimationFrame(tick);
      return;
    }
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
    drawFlock(context, particles, seconds);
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
    // Traced from the tail on, and kept head first.
    const add = (path: Path, lat: number, lon: number, speed: number, age: number) => {
      path.xs.unshift(projectX(lon, scale) - ox);
      path.ys.unshift(projectY(lat, scale) - oy);
      path.ages.unshift(age);
      path.speeds.unshift(speed);
      path.owns.unshift(lat * 9173 + lon * 7919);
    };
    stamps ??= makeStamps();
    context.globalCompositeOperation = "lighter";
    const room = new Room(size.x, size.y);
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
        const path = newPath();
        for (let step = 0; step < STILL_STEPS; step += 1) {
          if (!velocityAt(raster, lat, lon, velocity)) break;
          const speed = Math.hypot(velocity[0], velocity[1]);
          const screen = screenFactor(speed);
          const nextLat = lat + velocity[1] * screen * degPerKnotSecond * STILL_STEP_S;
          const nextLon = lon + velocity[0] * screen * degPerKnotSecond * lonScale * STILL_STEP_S;
          const from = cellAt(raster, lat, lon);
          const to = cellAt(raster, nextLat, nextLon);
          if (stopsBetween(raster, from, to) || shoreBetween(raster, lat, lon, nextLat, nextLon)) break;
          if (step === 0) add(path, lat, lon, speed, TRAIL_S);
          lat = nextLat;
          lon = nextLon;
          add(path, lat, lon, speed, TRAIL_S - (step + 1) * STILL_STEP_S);
        }
        if (path.xs.length > 1 && room.take(path, false)) drawPlankton(context, stamps, path, jitter, 1, 0);
      }
    }
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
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
        // Motes running right with their glow, as the map draws them: more, longer and brighter the faster the water.
        const own = flowClass(item.from);
        const long = 3 + 3 * own;
        const specks = [[34, 5.5], [22, 7.5], [13, 4], [28, 2.5], [38, 8.5], [17, 9.5], [31, 9.5], [8, 7], [25, 4.8]].slice(0, 3 + 2 * own);
        swatch.style.background = [
          ...specks.map(([x, y]) => `radial-gradient(circle at ${x}px ${y}px, rgb(${item.heart}) 0.6px, rgba(${item.heart}, 0) 1.2px)`),
          ...specks.map(([x, y]) => `linear-gradient(90deg, rgba(${item.glow}, 0), rgb(${item.glow})) ${x - long}px ${y - 0.5}px / ${long}px 1px no-repeat`),
          `radial-gradient(ellipse 18px 6px at 21px 6px, rgba(${item.glow}, ${0.2 + 0.12 * own}), rgba(${item.glow}, 0))`,
        ].join(", ");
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
    if (seaCanvas) L.DomUtil.setTransform(seaCanvas, corner, map.getZoomScale(zoom, frozen.zoom));
  };
  const onZoomAnim = (event: ZoomAnimEvent) => scaleWith(event.center, event.zoom);
  const onZoom = () => scaleWith(map.getCenter(), map.getZoom());
  const onZoomEnd = () => {
    zooming = false;
    frozen = null;
    clear();
    place();
    refresh();
  };
  const onResize = () => {
    sizeCanvas();
    refresh();
  };
  const onMotionChange = () => {
    stop();
    leave();
    clear();
    refresh();
  };
  const onMoveEnd = () => {
    if (prefersReducedMotion()) {
      start();
    } else if (sea && shown && grid && anchor) {
      // The same for the plankton: what of the view its water was sampled for.
      const { ox, oy } = projection();
      const size = map.getSize();
      const left = ox - anchor.x - grid.left;
      const top = oy - anchor.y - grid.top;
      const across = Math.max(0, Math.min(left + size.x, grid.columns * grid.cell) - Math.max(left, 0));
      const down = Math.max(0, Math.min(top + size.y, grid.rows * grid.cell) - Math.max(top, 0));
      if (anchor.zoom !== map.getZoom() || across * down < size.x * size.y * KEPT_SHARE) leave();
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
    seaCanvas = L.DomUtil.create("canvas", "dive-flow-canvas leaflet-zoom-animated", map.getPane(paneName));
    seaCanvas.setAttribute("aria-hidden", "true");
    // A phone takes the graphics chip back from a page in the background, and gives it again.
    L.DomEvent.on(seaCanvas, "webglcontextlost", (event: Event) => {
      event.preventDefault();
      sea = null;
      // A dead canvas is no longer see-through: Chrome paints it white with a sad face in the corner, over the whole map.
      if (seaCanvas) seaCanvas.style.display = "none";
      // Any drifters left from before know nothing of the maps loaded since.
      particles = null;
      // A still picture has no next frame to put this right.
      start();
    });
    L.DomEvent.on(seaCanvas, "webglcontextrestored", () => {
      openSea();
      leave();
      clear();
      start();
    });
    openSea();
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
    // One left half built is built again when the layer comes back.
    for (const [wayId, raster] of rasters) if (!raster) rasters.delete(wayId);
    canvas?.remove();
    canvas = null;
    if (seaCanvas) L.DomEvent.off(seaCanvas);
    sea?.close();
    sea = null;
    seaCanvas?.remove();
    seaCanvas = null;
    grid = making = motes = anchor = null;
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
  if (a.time !== b.time || a.atolls.length !== b.atolls.length || a.sea?.vectors !== b.sea?.vectors) return false;
  return a.atolls.every((atoll, index) => {
    const other = b.atolls[index];
    return (
      atoll.wayId === other.wayId &&
      atoll.lagoon?.vectors === other.lagoon?.vectors &&
      JSON.stringify([atoll.lagoon && { ...atoll.lagoon, vectors: "" }, atoll.ocean, atoll.channels, atoll.walls, atoll.gaps, atoll.reef, atoll.rim]) ===
        JSON.stringify([other.lagoon && { ...other.lagoon, vectors: "" }, other.ocean, other.channels, other.walls, other.gaps, other.reef, other.rim])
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

/** How far past a neighbour's outline (degrees) its openings are looked for. */
const BESIDE_DEG = 0.01;

/**
 * The outlines beside an atoll (FlowShapes.neighbours) whose atolls are in the field, and the openings on them, for the
 * water of the strait between. One left out this hour has no raster of its own, so it must not stop the sea.
 */
export function atollsBeside(
  field: Pick<FlowFieldView, "atolls">,
  wayId: string,
  neighbours: NonNullable<FlowShapes["neighbours"]>,
  arrows: FlowArrows,
): Pick<FlowBeside, "outlines" | "channels" | "rim"> {
  const drawn = new Set(field.atolls.map((atoll) => atoll.wayId));
  const outlines = neighbours.filter((other) => drawn.has(other.wayId)).map((other) => other.outline);
  if (outlines.length === 0) return {};
  const boxes = outlines.map((ring) => {
    const lats = ring.map(([lat]) => lat);
    const lons = ring.map(([, lon]) => lon);
    return { south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lons), east: Math.max(...lons) };
  });
  const near = ({ lat, lon }: { lat: number; lon: number }) =>
    boxes.some((box) => lat >= box.south - BESIDE_DEG && lat <= box.north + BESIDE_DEG && lon >= box.west - BESIDE_DEG && lon <= box.east + BESIDE_DEG);
  const others = field.atolls.filter((atoll) => atoll.wayId !== wayId);
  return {
    outlines,
    channels: others.flatMap((atoll) => gatesOf(atoll, arrows)).filter(near),
    rim: others.flatMap((atoll) => atoll.rim ?? []).filter(near),
  };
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
    const solved = gap.areaM2 != null && gap.meanKnots != null;
    let knots = solved ? gap.meanKnots! : gap.knots;
    let core: { coreKnots?: number } = {};
    let inward = gap.inward;
    if (own) {
      const turn = (((own.headingDeg - gap.headingDeg) % 360) + 540) % 360 - 180;
      if (Math.abs(turn) > 90) {
        headingDeg = (gap.headingDeg + 180) % 360;
        inward = !inward;
      }
      // An arrow has a band's speed; a solved gap's own is the water it carries, and turned round by a report it carries
      // as much. Where a report has moved the forecast to another band, its core is drawn at that band's speed.
      if (!solved) knots = own.knots;
      else if (flowClass(own.knots) !== flowClass(knots * SECTION_TO_CORE)) core = { coreKnots: own.knots };
    }
    const band = !own && gap.bandKnots != null ? { bandKnots: gap.bandKnots } : {};
    return { lat: gap.lat, lon: gap.lon, headingDeg, knots, widthKm: gap.widthM / 1000, ...(solved ? { areaM2: gap.areaM2, inward, ...core } : band) };
  });
  for (const { id, widthM } of atoll.channels) {
    if (inGap.has(id)) continue;
    const arrow = arrows.get(id);
    if (arrow) gates.push({ ...arrow, widthKm: widthM != null ? widthM / 1000 : DEFAULT_CHANNEL_KM });
  }
  return gates;
}
