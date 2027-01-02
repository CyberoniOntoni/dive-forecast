/**
 * The map's current flow as a sea full of glowing plankton, drawn on the GPU (WebGL 1): thousands of motes carried by the
 * forecast's own field at its own pace, each a point of light with the glow it leaves in the water behind it. Pure
 * drawing: where the water goes comes from lib/flow-raster.ts, and lib/flow-layer.ts says when.
 */
import { eddyAt, eddyStrength, rasterAt, screenFactor, shoreBetween, velocityAt, type FlowRaster } from "./flow-raster";

/** CSS pixels between samples of the water. */
const CELL_PX = 4;
/** The most samples: taking them holds the page up. */
const MOST_CELLS = 60_000;
/** WaterGrid.shut: no way straight to the sample on the right, and to the one below. */
export const SHUT_RIGHT = 1;
export const SHUT_BELOW = 2;
/** Samples farther apart than this many of a raster's cells are not searched between: whole reefs fall through there. */
const SHUT_CELLS = 2;

/** The view's water, in pixels of the map at this zoom from a fixed corner near the view. */
export type WaterGrid = {
  left: number;
  top: number;
  cell: number;
  columns: number;
  rows: number;
  /** Pixels a second on screen, and the water's own speed in knots; meaningless where `wet` is 0. */
  vx: Float32Array;
  vy: Float32Array;
  knots: Float32Array;
  wet: Uint8Array;
  /** Reef or land between a sample and the next one, though both are water: SHUT_RIGHT, SHUT_BELOW or both. */
  shut: Uint8Array;
  /** The share of the grid that is water. */
  share: number;
  /** The box the forecast covers: past it there is no water to draw, and the plankton thins out toward its sides. */
  known: { left: number; top: number; right: number; bottom: number };
};

/**
 * Samples the rasters over a box a few rows at a time, so a busy map never stops for it. Each call works for about
 * `budget` ms and gives the grid once whole. `toLat` and `toLon` read a pixel's place on the map.
 */
export function gridInParts(
  rasters: readonly FlowRaster[],
  box: { left: number; top: number; width: number; height: number },
  toLat: (y: number) => number,
  toLon: (x: number) => number,
  known: WaterGrid["known"],
  pxPerKnot: number,
): (budget: number) => WaterGrid | null {
  const cell = Math.max(CELL_PX, Math.sqrt((box.width * box.height) / MOST_CELLS));
  const columns = Math.max(2, Math.ceil(box.width / cell));
  const rows = Math.max(2, Math.ceil(box.height / cell));
  const cells = columns * rows;
  const grid: WaterGrid = { left: box.left, top: box.top, cell, columns, rows, vx: new Float32Array(cells), vy: new Float32Array(cells), knots: new Float32Array(cells), wet: new Uint8Array(cells), shut: new Uint8Array(cells), share: 0, known };
  const velocity = [0, 0];
  const drawn = new Int16Array(cells).fill(-1);
  /** Whether reef or land lies between two samples, by the raster each is read from. */
  const between = (a: number, latA: number, lonA: number, b: number, latB: number, lonB: number) =>
    [a, ...(b === a ? [] : [b])].some((at) => {
      const raster = rasters[at];
      if (Math.max(Math.abs(latB - latA) / raster.stepLat, Math.abs(lonB - lonA) / raster.stepLon) > SHUT_CELLS) return false;
      return shoreBetween(raster, latA, lonA, latB, lonB, true);
    });
  let row = 0;
  return (budget) => {
    const until = performance.now() + budget;
    do {
      const lat = toLat(box.top + (row + 0.5) * cell);
      for (let column = 0; column < columns; column += 1) {
        const lon = toLon(box.left + (column + 0.5) * cell);
        const at = rasterAt(rasters, lat, lon);
        if (at < 0 || !velocityAt(rasters[at], lat, lon, velocity)) continue;
        const into = row * columns + column;
        const speed = Math.hypot(velocity[0], velocity[1]);
        const pace = pxPerKnot * screenFactor(speed);
        grid.vx[into] = velocity[0] * pace;
        grid.vy[into] = -velocity[1] * pace;
        grid.knots[into] = speed;
        grid.wet[into] = 1;
        drawn[into] = at;
        if (column > 0 && drawn[into - 1] >= 0 && between(drawn[into - 1], lat, toLon(box.left + (column - 0.5) * cell), at, lat, lon)) grid.shut[into - 1] |= SHUT_RIGHT;
        if (row > 0 && drawn[into - columns] >= 0 && between(drawn[into - columns], toLat(box.top + (row - 0.5) * cell), lon, at, lat, lon)) grid.shut[into - columns] |= SHUT_BELOW;
        grid.share += 1 / cells;
      }
      row += 1;
    } while (row < rows && performance.now() < until);
    return row < rows ? null : grid;
  };
}

/** Whether water leads from one sample to another beside or cornering it with no reef or land between, either way round a corner. */
function joined(grid: WaterGrid, from: number, to: number): boolean {
  const { columns, shut, wet } = grid;
  if (from === to) return wet[to] === 1;
  const columnFrom = from % columns;
  const columnTo = to % columns;
  const rowFrom = (from - columnFrom) / columns;
  const rowTo = (to - columnTo) / columns;
  const across = (row: number) => (shut[row * columns + Math.min(columnFrom, columnTo)] & SHUT_RIGHT) === 0;
  const down = (column: number) => (shut[Math.min(rowFrom, rowTo) * columns + column] & SHUT_BELOW) === 0;
  if (!wet[to]) return false;
  if (rowFrom === rowTo) return across(rowFrom);
  if (columnFrom === columnTo) return down(columnFrom);
  return (wet[rowFrom * columns + columnTo] === 1 && across(rowFrom) && down(columnTo)) || (wet[rowTo * columns + columnFrom] === 1 && down(columnFrom) && across(rowTo));
}

/** Whether a mote can go straight from one point to another: water all the way, and no reef or land between its samples. */
export function wayOpen(grid: WaterGrid, x: number, y: number, nextX: number, nextY: number): boolean {
  const sample = (px: number, py: number) => {
    const column = Math.floor((px - grid.left) / grid.cell);
    const row = Math.floor((py - grid.top) / grid.cell);
    return column >= 0 && row >= 0 && column < grid.columns && row < grid.rows ? row * grid.columns + column : -1;
  };
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(nextX - x), Math.abs(nextY - y)) / grid.cell));
  let from = sample(x, y);
  for (let step = 1; step <= steps; step += 1) {
    const to = sample(x + ((nextX - x) * step) / steps, y + ((nextY - y) * step) / steps);
    if (to < 0 || !grid.wet[to]) return false;
    if (from >= 0 && from !== to && !joined(grid, from, to)) return false;
    from = to;
  }
  return true;
}

/** The water at a point: pixels a second right and down, and knots, into `out`; false on land and off the grid. */
export function waterAt(grid: WaterGrid, x: number, y: number, out: Float64Array | number[]): boolean {
  const gx = (x - grid.left) / grid.cell;
  const gy = (y - grid.top) / grid.cell;
  if (!(gx >= 0 && gy >= 0 && gx < grid.columns && gy < grid.rows)) return false;
  if (!grid.wet[Math.floor(gy) * grid.columns + Math.floor(gx)]) return false;
  const column = Math.max(0, Math.min(grid.columns - 2, Math.floor(gx - 0.5)));
  const row = Math.max(0, Math.min(grid.rows - 2, Math.floor(gy - 0.5)));
  const fx = Math.max(0, Math.min(1, gx - 0.5 - column));
  const fy = Math.max(0, Math.min(1, gy - 0.5 - row));
  const at = row * grid.columns + column;
  // Land has no say, so it never slows the water beside it.
  let a = (1 - fx) * (1 - fy) * grid.wet[at];
  let b = fx * (1 - fy) * grid.wet[at + 1];
  let c = (1 - fx) * fy * grid.wet[at + grid.columns];
  let d = fx * fy * grid.wet[at + grid.columns + 1];
  if (grid.shut[at] || grid.shut[at + 1] || grid.shut[at + grid.columns]) {
    // Nor has the water behind a reef.
    const own = Math.floor(gy) * grid.columns + Math.floor(gx);
    if (!joined(grid, own, at)) a = 0;
    if (!joined(grid, own, at + 1)) b = 0;
    if (!joined(grid, own, at + grid.columns)) c = 0;
    if (!joined(grid, own, at + grid.columns + 1)) d = 0;
  }
  const sum = a + b + c + d;
  if (!(sum > 0)) return false;
  const mix = (values: Float32Array) => (a * values[at] + b * values[at + 1] + c * values[at + grid.columns] + d * values[at + grid.columns + 1]) / sum;
  out[0] = mix(grid.vx);
  out[1] = mix(grid.vy);
  out[2] = mix(grid.knots);
  return true;
}

export type ViewBoxPx = { left: number; top: number; width: number; height: number };

/** A mote lives this long, seconds, and comes and goes over these. */
const LIFE_S = 3.2;
const LIFE_MORE_S = 4.2;
const APPEAR_S = 0.7;
const VANISH_S = 1.1;
/** Over this many px it thins out toward the end of what the forecast covers. */
const THIN_PX = 90;
/** Motes are kept this far past the view, px, so they come in over its edge rather than appear at it. */
const EDGE_PX = 24;
/** Numbers a mote hands the GPU: x, y, right, down (px a second), light, width, knots, its own number, its path's bend. */
export const MOTE_NUMBERS = 9;
/** Where the water runs together more motes than this meet in a square this wide, px: each is then fainter, or they draw a line. */
const CROWD = 6;
const CROWD_PX = 8;
/** A mote's bend and crowding follow the water's this quickly, a share a reading. */
const FOLLOW = 0.2;

/** Chance that falls the same way every time, for a still picture that is the same each time it is drawn. */
export const sameChance = () => {
  let state = 7;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
};

const smooth = (t: number) => t * t * (3 - 2 * t);

/** A smooth unevenness over the sea, 0 to 1, the same for the same place and moment. */
function cloud(x: number, y: number, t: number): number {
  const corner = (cx: number, cy: number) => {
    let h = Math.imul(cx, 374761393) + Math.imul(cy, 668265263) + Math.imul(t, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  const fx = smooth(x - cx);
  const fy = smooth(y - cy);
  return (corner(cx, cy) * (1 - fx) + corner(cx + 1, cy) * fx) * (1 - fy) + (corner(cx, cy + 1) * (1 - fx) + corner(cx + 1, cy + 1) * fx) * fy;
}

/** Threads are drawn out this far either way along the current, in steps this long, px. */
const THREAD_STEPS = 5;
const THREAD_STEP_PX = 9;

/**
 * How thick the plankton is where a mote is born, 0 to 1. The current combs it into long fine threads with clear water
 * between: an uneven sea, evened out along the way the water runs but not across it.
 */
export function plenty(grid: WaterGrid, x: number, y: number, seconds: number): number {
  const beat = seconds / 7;
  const from = Math.floor(beat);
  const turn = smooth(beat - from);
  let sum = 0;
  let met = 0;
  for (const way of [1, -1]) {
    let px = x;
    let py = y;
    for (let step = way > 0 ? 0 : 1; step <= THREAD_STEPS; step += 1) {
      const column = Math.floor((px - grid.left) / grid.cell);
      const row = Math.floor((py - grid.top) / grid.cell);
      if (column < 0 || row < 0 || column >= grid.columns || row >= grid.rows) break;
      const at = row * grid.columns + column;
      if (!grid.wet[at]) break;
      sum += cloud(px / 15, py / 15, from) * (1 - turn) + cloud(px / 15, py / 15, from + 1) * turn;
      met += 1;
      const pace = Math.hypot(grid.vx[at], grid.vy[at]);
      if (pace < 0.01) break;
      px += (way * THREAD_STEP_PX * grid.vx[at]) / pace;
      py += (way * THREAD_STEP_PX * grid.vy[at]) / pace;
    }
  }
  const thread = met > 0 ? sum / met : 0;
  const patch = cloud(x / 120 + 3.7, y / 120 + 9.2, from) * (1 - turn) + cloud(x / 120 + 3.7, y / 120 + 9.2, from + 1) * turn;
  return smooth(Math.max(0, Math.min(1, (thread + 0.22 * (patch - 0.5) - 0.44) / 0.2)));
}

/** The motes of one view: where each is, and what the GPU is told of it. */
export class Motes {
  readonly numbers: Float32Array;
  private readonly x: Float64Array;
  private readonly y: Float64Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  /** The light and width a mote was born with. */
  private readonly light: Float32Array;
  private readonly wide: Float32Array;
  private readonly water = new Float64Array(3);
  private readonly push = new Float64Array(2);
  /** How many of them there should be; the rest go out and wait. */
  wanted: number;
  private clock = 0;
  private beat = 0;
  /** How brightly each mote's water stirs it, from when that water was last read. */
  private readonly glow: Float32Array;
  /** How much of its light a mote keeps in a crowd, and how many are in each square of the view. */
  private readonly keeps: Float32Array;
  private crowd = new Uint8Array(0);

  constructor(readonly count: number, private readonly stirred: (knots: number) => number, private readonly pxPerKnot: number, private readonly random: () => number = Math.random) {
    this.wanted = count;
    this.numbers = new Float32Array(count * MOTE_NUMBERS);
    this.x = new Float64Array(count);
    this.y = new Float64Array(count);
    this.age = new Float32Array(count);
    this.life = new Float32Array(count);
    this.light = new Float32Array(count);
    this.wide = new Float32Array(count);
    this.glow = new Float32Array(count);
    this.keeps = new Float32Array(count).fill(1);
    for (let index = 0; index < count; index += 1) {
      this.numbers[index * MOTE_NUMBERS + 7] = random();
      // Few are big and bright and most are dust, as with stars.
      const rank = random();
      this.light[index] = rank > 0.99 ? 1.7 + random() : rank > 0.85 ? 0.8 + 0.5 * random() : 0.22 + 0.42 * random();
      this.wide[index] = rank > 0.99 ? 0.95 + 0.25 * random() : rank > 0.85 ? 0.66 + 0.16 * random() : 0.4 + 0.2 * random();
    }
  }

  /** Puts every mote somewhere new, in the middle of its life, so the sea is full from the first frame. */
  fill(grid: WaterGrid, view: ViewBoxPx): void {
    for (let index = 0; index < this.count; index += 1) {
      this.bear(index, grid, view);
      this.age[index] = this.random() * this.life[index];
    }
  }

  private bear(index: number, grid: WaterGrid, view: ViewBoxPx): void {
    this.age[index] = 0;
    this.life[index] = LIFE_S + this.random() * LIFE_MORE_S;
    for (let attempt = 0; attempt < 5 && index < this.wanted; attempt += 1) {
      const x = view.left - EDGE_PX + this.random() * (view.width + 2 * EDGE_PX);
      const y = view.top - EDGE_PX + this.random() * (view.height + 2 * EDGE_PX);
      if (this.settle(index, x, y, grid)) return;
    }
    // No room found: it waits unseen and tries again soon.
    this.life[index] = 0.15;
    this.numbers[index * MOTE_NUMBERS + 4] = 0;
    this.x[index] = Number.NaN;
  }

  /** Puts a mote at a point if there is water there and the plankton is thick enough for it. */
  private settle(index: number, x: number, y: number, grid: WaterGrid): boolean {
    if (!waterAt(grid, x, y, this.water)) return false;
    // More of it glows the harder the water is stirred, and a jet leaves less clear water between its threads.
    const stir = this.stirred(this.water[2]);
    const loose = 0.05 + 0.17 * stir * stir * stir;
    if (this.random() > (loose + (1 - loose) * plenty(grid, x, y, this.clock)) * stir) return false;
    this.x[index] = x;
    this.y[index] = y;
    this.keeps[index] = 1;
    this.read(index, x, y, 0);
    return true;
  }

  /** Reads the water a mote is in, `water` holding it already, with its eddies; `since` seconds after the last reading, 0 at the first. */
  private read(index: number, x: number, y: number, since: number): void {
    const { water, push, numbers } = this;
    const into = index * MOTE_NUMBERS;
    eddyAt(x / this.pxPerKnot, -y / this.pxPerKnot, this.clock, push);
    const swirl = eddyStrength(water[2]) * this.pxPerKnot;
    const vx = water[0] + push[0] * swirl;
    const vy = water[1] - push[1] * swirl;
    if (since > 0) {
      // How sharply its path turns, one over px: the turn of its heading over the way it went.
      const pace = Math.hypot(vx, vy);
      const bend = pace > 4 ? (numbers[into + 2] * vy - numbers[into + 3] * vx) / (pace * pace * pace * since) : 0;
      numbers[into + 8] += (bend - numbers[into + 8]) * FOLLOW;
    } else numbers[into + 8] = 0;
    numbers[into + 2] = vx;
    numbers[into + 3] = vy;
    numbers[into + 6] = water[2];
    this.glow[index] = 1.25 * this.stirred(water[2]) ** 1.6;
  }

  /** Moves every mote `seconds` on with the water, and writes what the GPU is told, places counted from the view's corner. */
  step(seconds: number, grid: WaterGrid, view: ViewBoxPx): void {
    this.clock += seconds;
    const { numbers, water } = this;
    this.beat += 1;
    const columns = Math.ceil(view.width / CROWD_PX) + 1;
    const rows = Math.ceil(view.height / CROWD_PX) + 1;
    if (this.crowd.length !== columns * rows) this.crowd = new Uint8Array(columns * rows);
    else this.crowd.fill(0);
    const square = (x: number, y: number) => {
      const across = Math.floor((x - view.left) / CROWD_PX);
      const down = Math.floor((y - view.top) / CROWD_PX);
      return across >= 0 && down >= 0 && across < columns && down < rows ? down * columns + across : -1;
    };
    for (let index = 0; index < this.count; index += 1) {
      const at = square(this.x[index], this.y[index]);
      if (at >= 0 && this.crowd[at] < 255) this.crowd[at] += 1;
    }
    const right = view.left + view.width + EDGE_PX;
    const bottom = view.top + view.height + EDGE_PX;
    const across = view.width + 2 * EDGE_PX;
    const down = view.height + 2 * EDGE_PX;
    for (let index = 0; index < this.count; index += 1) {
      const into = index * MOTE_NUMBERS;
      this.age[index] += seconds;
      if (this.age[index] >= this.life[index]) this.bear(index, grid, view);
      let x = this.x[index];
      let y = this.y[index];
      if (Number.isNaN(x)) continue;
      if (index >= this.wanted) this.life[index] = Math.min(this.life[index], this.age[index] + VANISH_S);
      if (x < right - across || x > right || y < bottom - down || y > bottom) {
        // Out of the view: one comes in over the other side, where a drag has opened new water.
        const wrap = (value: number, end: number, length: number) => end - ((((end - value) % length) + length) % length);
        this.age[index] = 0;
        if (!this.settle(index, wrap(x, right, across), wrap(y, bottom, down), grid)) this.bear(index, grid, view);
        x = this.x[index];
        y = this.y[index];
        if (Number.isNaN(x)) continue;
      }
      // Half of them read their water each frame: it changes little over a pixel or two, and the reading is most of the work.
      if (seconds > 0 && (index + this.beat) % 2 === 0 && waterAt(grid, x, y, water)) {
        this.read(index, x, y, seconds * 2);
        const at = square(x, y);
        const met = at >= 0 ? this.crowd[at] : 0;
        this.keeps[index] += ((met > CROWD ? CROWD / met : 1) - this.keeps[index]) * FOLLOW;
      }
      const nextX = x + numbers[into + 2] * seconds;
      const nextY = y + numbers[into + 3] * seconds;
      if (wayOpen(grid, x, y, nextX, nextY)) {
        x = this.x[index] = nextX;
        y = this.y[index] = nextY;
      } else {
        // Up against a reef it goes out where it is.
        this.life[index] = Math.min(this.life[index], this.age[index] + VANISH_S);
      }
      const seen = Math.max(0, Math.min(1, this.age[index] / APPEAR_S, (this.life[index] - this.age[index]) / VANISH_S));
      const { known } = grid;
      const inside = Math.max(0, Math.min(1, Math.min(x - known.left, known.right - x, y - known.top, known.bottom - y) / THIN_PX));
      numbers[into] = x - view.left;
      numbers[into + 1] = y - view.top;
      numbers[into + 4] = this.light[index] * smooth(seen) * smooth(inside) * this.glow[index] * this.keeps[index];
      numbers[into + 5] = this.wide[index];
    }
  }
}

/** Seconds of its path a mote is smeared over, as on film. */
const SHUTTER_S = 0.34;
/** The glow left in the water dies to a third in this many seconds. */
const WAKE_S = 0.8;
/** The shimmer's clock starts again this often, seconds: a phone's shader numbers lose their digits in a long one. */
const TURN_S = 600;
/** The glow is drawn at one pixel to this many CSS pixels: it is soft, and so costs little. */
const WAKE_PX = 2;

const MOTE_VERTEX = `
attribute vec2 corner;
attribute vec4 place;
attribute vec4 look;
attribute float bend;
uniform vec2 size;
uniform float least;
uniform float seconds;
uniform vec3 edges;
uniform vec3 glows[4];
varying vec2 at;
varying float reach;
varying float wide;
varying float light;
varying float curve;
varying vec3 tint;
void main() {
  float pace = length(place.zw);
  vec2 along = pace > 0.01 ? place.zw / pace : vec2(1.0, 0.0);
  // Slow water's motes are drawn out a little more than they moved, or a still picture could not say which way they go.
  reach = pace * ${SHUTTER_S.toFixed(2)} + 3.0 * smoothstep(1.0, 8.0, pace);
  wide = max(look.y, least);
  float pad = wide * 3.2;
  // The smear lies along the path it came by: aside by half the bend times the way back, squared, and never more than so far.
  curve = clamp(bend * reach * 0.5, -0.4, 0.4) / max(reach, 0.001);
  float aside = curve * reach * reach;
  at = vec2(mix(-reach - pad, pad, corner.x), mix(min(0.0, aside) - pad, max(0.0, aside) + pad, corner.y));
  vec2 spot = place.xy + along * at.x + vec2(-along.y, along.x) * at.y;
  // Each shimmers to its own beat, a little out of step with itself.
  float beat = look.w * 6.2832;
  // Every beat comes round whole in TURN_S, when the clock starts again.
  float turn = seconds * ${((2 * Math.PI) / TURN_S).toFixed(7)};
  float shimmer = 0.74 + 0.26 * sin(turn * floor(160.0 + 280.0 * look.w) + beat) * sin(turn * 108.0 + beat * 3.0);
  // Drawn wider than it is, a mote is that much fainter, so small ones do not flicker between pixels.
  light = look.x * shimmer * (look.y / wide) * ((look.y + reach) / (wide + reach));
  tint = glows[0];
  tint = mix(tint, glows[1], smoothstep(edges.x * 0.6, edges.x * 1.1, look.z));
  tint = mix(tint, glows[2], smoothstep(edges.y * 0.6, edges.y, look.z));
  tint = mix(tint, glows[3], smoothstep(edges.z * 0.88, edges.z, look.z));
  vec2 clip = spot / size * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, light > 0.002 ? 1.0 : 0.0);
}`;

/** The light of one mote at a pixel: round and clear at its head, thinning out along its smear. */
const MOTE_LIGHT = `
precision highp float;
varying vec2 at;
varying float reach;
varying float wide;
varying float light;
varying float curve;
varying vec3 tint;
float glowing() {
  float gone = clamp(-at.x, 0.0, reach);
  float back = gone / max(reach, 0.001);
  float off = at.y - curve * gone * gone;
  float ahead = max(at.x, max(-at.x - reach, 0.0));
  float thin = wide * mix(1.0, 0.34, sqrt(back));
  float d = (off * off + ahead * ahead) / (thin * thin);
  float tail = 1.0 - back;
  return light * exp(-d * 0.5) * tail * tail;
}`;

const MOTE_SHARP = `${MOTE_LIGHT}
void main() {
  float l = glowing();
  // The film's answer to light: colour first, then white as it burns through.
  vec3 c = 1.0 - exp(-(tint * l * 1.7 + vec3(0.75, 0.92, 1.0) * l * l * 1.5));
  gl_FragColor = vec4(c, max(c.r, max(c.g, c.b)));
}`;

const MOTE_WAKE = `${MOTE_LIGHT}
void main() {
  gl_FragColor = vec4(tint * glowing(), 1.0);
}`;

const FLAT_VERTEX = `
attribute vec2 corner;
varying vec2 uv;
void main() {
  uv = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

const FADE = `
precision highp float;
varying vec2 uv;
uniform sampler2D from;
uniform vec2 shift;
uniform float keep;
void main() {
  vec2 p = uv + shift;
  vec2 inside = step(vec2(0.0), p) * step(p, vec2(1.0));
  gl_FragColor = vec4(texture2D(from, p).rgb * keep * inside.x * inside.y, 1.0);
}`;

const BLUR = `
precision highp float;
varying vec2 uv;
uniform sampler2D from;
uniform vec2 pace;
void main() {
  vec3 sum = texture2D(from, uv).rgb * 0.227;
  sum += (texture2D(from, uv + pace * 1.385).rgb + texture2D(from, uv - pace * 1.385).rgb) * 0.3162;
  sum += (texture2D(from, uv + pace * 3.231).rgb + texture2D(from, uv - pace * 3.231).rgb) * 0.0703;
  gl_FragColor = vec4(sum, 1.0);
}`;

const DEVELOP = `
precision highp float;
varying vec2 uv;
uniform sampler2D wake;
uniform sampler2D near;
uniform sampler2D far;
void main() {
  vec3 light = texture2D(wake, uv).rgb * 0.5 + texture2D(near, uv).rgb * 1.5 + texture2D(far, uv).rgb * 1.3;
  float bright = dot(light, vec3(0.3, 0.5, 0.2));
  vec3 c = 1.0 - exp(-(light + bright * bright * vec3(0.25, 0.5, 0.6)));
  // A grain finer than one step of brightness, or soft light shows its steps as rings.
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  c = max(vec3(0.0), c + grain / 255.0);
  gl_FragColor = vec4(c, max(c.r, max(c.g, c.b)));
}`;

export type Plankton = {
  /**
   * Draws the motes over a view this big in CSS pixels, `seconds` after the last, the view moved `dx`, `dy` px since.
   * False when the graphics chip has no room for it.
   */
  draw: (motes: Motes, width: number, height: number, seconds: number, dx: number, dy: number) => boolean;
  /** Adds the motes' glow to the water and draws nothing: a new flow is run a while like this, so it comes in whole. */
  soak: (motes: Motes, width: number, height: number, seconds: number) => void;
  /** Wipes the canvas and the glow in the water. */
  clear: () => void;
  close: () => void;
};

type Target = { texture: WebGLTexture | null; frame: WebGLFramebuffer | null; width: number; height: number };

/** Opens the canvas for drawing, or null where the browser cannot: `glows` and `edges` are the speed classes' (rgb 0 to 255, knots). */
export function openPlankton(canvas: HTMLCanvasElement, glows: readonly string[], edges: readonly number[]): Plankton | null {
  let opened: WebGLRenderingContext | null = null;
  try {
    opened = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: true });
  } catch {
    return null;
  }
  if (!opened || opened.isContextLost()) return null;
  const surface = prepare(opened, glows, edges);
  // A page may hold only a few of these at once: one that is no use is given back.
  if (!surface) opened.getExtension("WEBGL_lose_context")?.loseContext();
  return surface;
}

function prepare(gl: WebGLRenderingContext, glows: readonly string[], edges: readonly number[]): Plankton | null {
  const instanced = gl.getExtension("ANGLE_instanced_arrays");
  // Light adds up far past white before it is developed, so the glow needs more than a byte a colour.
  const half = gl.getExtension("OES_texture_half_float");
  gl.getExtension("EXT_color_buffer_half_float");
  const smoothHalf = gl.getExtension("OES_texture_half_float_linear");
  const whole = gl.getExtension("EXT_float_blend") && gl.getExtension("OES_texture_float");
  const smoothWhole = gl.getExtension("OES_texture_float_linear");
  gl.getExtension("WEBGL_color_buffer_float");
  if (!instanced) return null;

  const target = (width: number, height: number, type: number): Target | null => {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, type, null);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const good = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    if (good) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (good) return { texture, frame, width, height };
    gl.deleteFramebuffer(frame);
    gl.deleteTexture(texture);
    return null;
  };
  const drop = (made: Target) => {
    gl.deleteFramebuffer(made.frame);
    gl.deleteTexture(made.texture);
  };
  const kinds = [half && smoothHalf ? half.HALF_FLOAT_OES : 0, whole && smoothWhole ? gl.FLOAT : 0].filter((type) => type > 0);
  const kind = kinds.find((type) => {
    const made = target(4, 4, type);
    if (made) drop(made);
    return made != null;
  });
  if (kind === undefined) return null;

  const program = (vertex: string, fragment: string) => {
    const made = gl.createProgram();
    if (!made) return null;
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(made, shader);
    }
    ["corner", "place", "look", "bend"].forEach((name, at) => gl.bindAttribLocation(made, at, name));
    gl.linkProgram(made);
    if (!gl.getProgramParameter(made, gl.LINK_STATUS)) return null;
    const known = new Map<string, WebGLUniformLocation | null>();
    const at = (name: string) => {
      if (!known.has(name)) known.set(name, gl.getUniformLocation(made, name));
      return known.get(name) ?? null;
    };
    return { made, at };
  };
  const sharp = program(MOTE_VERTEX, MOTE_SHARP);
  const soft = program(MOTE_VERTEX, MOTE_WAKE);
  const fade = program(FLAT_VERTEX, FADE);
  const blur = program(FLAT_VERTEX, BLUR);
  const develop = program(FLAT_VERTEX, DEVELOP);
  if (!sharp || !soft || !fade || !blur || !develop) return null;
  for (const each of [sharp, soft]) {
    gl.useProgram(each.made);
    gl.uniform3fv(each.at("glows[0]"), new Float32Array(glows.flatMap((rgb) => rgb.split(",").map((part) => (Number(part) / 255) ** 1.35))));
    gl.uniform3f(each.at("edges"), edges[1], edges[2], edges[3]);
  }

  const corners = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, corners);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const placed = gl.createBuffer();
  gl.disable(gl.DEPTH_TEST);

  let targets: { wake: [Target, Target]; near: [Target, Target]; far: [Target, Target] } | null = null;
  const sizeTargets = (width: number, height: number) => {
    const wide = Math.max(8, Math.ceil(width / WAKE_PX));
    const high = Math.max(8, Math.ceil(height / WAKE_PX));
    if (targets?.wake[0].width === wide && targets.wake[0].height === high) return true;
    if (targets) for (const made of Object.values(targets).flat()) drop(made);
    targets = null;
    const pair = (share: number): [Target, Target] | null => {
      const one = target(Math.ceil(wide / share), Math.ceil(high / share), kind);
      const two = target(Math.ceil(wide / share), Math.ceil(high / share), kind);
      return one && two ? [one, two] : null;
    };
    const wake = pair(1);
    const near = pair(2);
    const far = pair(6);
    if (!wake || !near || !far) return false;
    targets = { wake, near, far };
    return true;
  };

  const into = (made: Target | null) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, made ? made.frame : null);
    gl.viewport(0, 0, made ? made.width : gl.drawingBufferWidth, made ? made.height : gl.drawingBufferHeight);
  };
  const read = (unit: number, made: Target) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, made.texture);
  };
  const flat = () => {
    gl.disableVertexAttribArray(1);
    gl.disableVertexAttribArray(2);
    gl.disableVertexAttribArray(3);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
  const soften = (from: Target, by: [Target, Target]) => {
    gl.useProgram(blur.made);
    gl.uniform1i(blur.at("from"), 0);
    into(by[1]);
    read(0, from);
    gl.uniform2f(blur.at("pace"), 1 / by[0].width, 0);
    flat();
    into(by[0]);
    read(0, by[1]);
    gl.uniform2f(blur.at("pace"), 0, 1 / by[0].height);
    flat();
  };
  const scatter = (by: NonNullable<typeof sharp>, count: number, width: number, height: number, least: number, seconds: number) => {
    gl.useProgram(by.made);
    gl.uniform2f(by.at("size"), width, height);
    gl.uniform1f(by.at("least"), least);
    gl.uniform1f(by.at("seconds"), seconds);
    gl.bindBuffer(gl.ARRAY_BUFFER, placed);
    for (const at of [1, 2, 3]) {
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, at === 3 ? 1 : 4, gl.FLOAT, false, MOTE_NUMBERS * 4, (at - 1) * 16);
      instanced.vertexAttribDivisorANGLE(at, 1);
    }
    instanced.drawArraysInstancedANGLE(gl.TRIANGLE_STRIP, 0, 4, count);
  };

  let ran = 0;
  const wipe = () => {
    into(null);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  };
  /** The glow already in the water, moved with the map and a little fainter, and this moment's on top. */
  const glowOn = (motes: Motes, width: number, height: number, seconds: number, dx: number, dy: number) => {
    if (!targets) return;
    ran = (ran + seconds) % TURN_S;
    gl.bindBuffer(gl.ARRAY_BUFFER, placed);
    gl.bufferData(gl.ARRAY_BUFFER, motes.numbers, gl.DYNAMIC_DRAW);
    const [last, next] = targets.wake;
    gl.disable(gl.BLEND);
    into(next);
    gl.useProgram(fade.made);
    read(0, last);
    gl.uniform1i(fade.at("from"), 0);
    gl.uniform2f(fade.at("shift"), dx / width, -dy / height);
    gl.uniform1f(fade.at("keep"), Math.exp(-seconds / WAKE_S));
    flat();
    // What a moment adds is what the fading takes, so the glow is as bright at any frame rate.
    const share = 1 - Math.exp(-seconds / WAKE_S);
    gl.enable(gl.BLEND);
    gl.blendColor(share, share, share, 1);
    gl.blendFunc(gl.CONSTANT_COLOR, gl.ONE);
    scatter(soft, motes.count, width, height, WAKE_PX * 0.8, ran);
    gl.disable(gl.BLEND);
    targets.wake = [next, last];
  };
  return {
    soak(motes, width, height, seconds) {
      if (!gl.isContextLost() && sizeTargets(width, height)) glowOn(motes, width, height, seconds, 0, 0);
    },
    draw(motes, width, height, seconds, dx, dy) {
      if (gl.isContextLost()) return true;
      if (!sizeTargets(width, height) || !targets) return false;
      glowOn(motes, width, height, seconds, dx, dy);
      const { wake, near, far } = targets;
      soften(wake[0], near);
      soften(near[0], far);
      wipe();
      gl.useProgram(develop.made);
      read(0, wake[0]);
      read(1, near[0]);
      read(2, far[0]);
      gl.uniform1i(develop.at("wake"), 0);
      gl.uniform1i(develop.at("near"), 1);
      gl.uniform1i(develop.at("far"), 2);
      flat();
      // Light over light, never past white.
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
      scatter(sharp, motes.count, width, height, 0.55 * Math.max(1, (2 * width) / gl.drawingBufferWidth), ran);
      gl.disable(gl.BLEND);
      return true;
    },
    clear() {
      ran = 0;
      if (gl.isContextLost()) return;
      if (targets) {
        for (const made of targets.wake) {
          into(made);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
      }
      wipe();
    },
    close() {
      // A page may hold only a few of these at once, and a browser is slow to take back a dropped one.
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
