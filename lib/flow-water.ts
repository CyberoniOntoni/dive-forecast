/**
 * The sea of the map's current-flow layer as a moving water surface, drawn on the GPU (WebGL 1): small waves that ride the
 * forecast's own field at its own pace, lit as clear water is. Pure drawing: the field comes from lib/flow-raster.ts
 * through waterField, and lib/flow-layer.ts says when.
 */
import { rasterAt, SCREEN_EXPONENT, velocityAt, type FlowRaster } from "./flow-raster";

/**
 * The view's water for the shader. `speed` holds each texel's knots east and north, two bytes each (a single byte's steps
 * would show as grain in the waves), and nothing but zeros on land; `shore` how much of its neighbourhood is water.
 */
export type WaterField = { columns: number; rows: number; speed: Uint8Array; shore: Uint8Array };

/** The fastest water the field holds, knots. */
export const FIELD_KNOTS = 5;

/**
 * Samples the rasters over a box a few rows at a time, `rows` from the north, so a busy map never stops for it. Land is left
 * empty, and so has no say in its neighbours' speed. Each call works for about `budget` ms and gives the field once whole.
 */
export function fieldInParts(
  rasters: readonly FlowRaster[],
  box: { south: number; west: number; north: number; east: number },
  columns: number,
  rows: number,
): (budget: number) => WaterField | null {
  const speed = new Uint8Array(columns * rows * 4);
  const shore = new Uint8Array(columns * rows);
  const velocity = [0, 0];
  const write = (at: number, knots: number) => {
    const code = 32768 + Math.round(32767 * Math.max(-1, Math.min(1, knots / FIELD_KNOTS)));
    speed[at] = code >> 8;
    speed[at + 1] = code & 255;
  };
  let row = 0;
  return (budget) => {
    const until = performance.now() + budget;
    do {
      const lat = box.north - ((row + 0.5) / rows) * (box.north - box.south);
      for (let column = 0; column < columns; column += 1) {
        const lon = box.west + ((column + 0.5) / columns) * (box.east - box.west);
        const cell = row * columns + column;
        const at = rasterAt(rasters, lat, lon);
        if (at < 0 || !velocityAt(rasters[at], lat, lon, velocity)) continue;
        write(cell * 4, velocity[0]);
        write(cell * 4 + 2, velocity[1]);
        shore[cell] = 255;
      }
      row += 1;
    } while (row < rows && performance.now() < until);
    if (row < rows) return null;
    softenShore(shore, columns, rows);
    return { columns, rows, speed, shore };
  };
}

/** Rounds the shore off: the rasters' cells are square, and their corners would show where the water ends. */
function softenShore(shore: Uint8Array, columns: number, rows: number): void {
  const depth = Float32Array.from(shore);
  const pass = new Float32Array(columns * rows);
  const blur = (from: Float32Array, to: Float32Array, step: number, along: (at: number) => number, count: number) => {
    for (let at = 0; at < from.length; at += 1) {
      const place = along(at);
      const back = Math.min(2, place);
      const ahead = Math.min(2, count - 1 - place);
      let sum = 0;
      for (let near = -back; near <= ahead; near += 1) sum += from[at + near * step];
      to[at] = sum / (back + ahead + 1);
    }
  };
  blur(depth, pass, 1, (at) => at % columns, columns);
  blur(pass, depth, columns, (at) => Math.floor(at / columns), rows);
  shore.set(depth);
}

/** What the shader is told each frame. Lengths are CSS pixels. */
export type WaterFrame = {
  width: number;
  height: number;
  /** Seconds the water has run. */
  seconds: number;
  /** The view's corner from a fixed point of the map near it, so the pattern stays on the water while the map moves. */
  cornerX: number;
  cornerY: number;
  /** Where the field's box lies in the view. */
  field: { left: number; top: number; width: number; height: number };
  /** The view's strands, drawn on a canvas of their own: the light the water shows. */
  strands: HTMLCanvasElement;
};

/** Side of the wave tile, texels; it repeats, so its size is a power of two. */
const TILE = 256;
/** Waves in the tile, and what a slope is multiplied by to fill its byte. */
const WAVES = 34;
const STEEP = 6;

const VERTEX = `
attribute vec2 corner;
uniform vec2 size;
varying vec2 at;
void main() {
  at = vec2(corner.x * 0.5 + 0.5, 0.5 - corner.y * 0.5) * size;
  gl_Position = vec4(corner, 0.0, 1.0);
}`;

const FIELD = `
precision highp float;
varying vec2 at;
uniform vec2 size;
uniform vec4 box;
uniform sampler2D speeds;
uniform vec2 cells;
// One texel's knots east and south and whether it is water: land's are left out, so they never slow the water beside it.
vec3 texel(vec2 cell) {
  vec4 raw = floor(texture2D(speeds, (cell + 0.5) / cells) * 255.0 + 0.5);
  if (raw.r + raw.g < 0.5) return vec3(0.0);
  vec2 knots = (vec2(raw.r * 256.0 + raw.g, raw.b * 256.0 + raw.a) - 32768.0) / 32767.0 * ${FIELD_KNOTS.toFixed(1)};
  return vec3(knots.x, -knots.y, 1.0);
}
// The same between texels. Blended here and not by the graphics chip, which would round the two bytes apart.
vec3 water(vec2 p) {
  vec2 place = clamp((p - box.xy) / box.zw * cells - 0.5, vec2(0.0), cells - 1.001);
  vec2 cell = floor(place);
  vec2 f = place - cell;
  vec3 sum = mix(mix(texel(cell), texel(cell + vec2(1.0, 0.0)), f.x), mix(texel(cell + vec2(0.0, 1.0)), texel(cell + 1.0), f.x), f.y);
  return vec3(sum.xy / max(sum.z, 0.001), sum.z);
}`;

/**
 * The surface: two sizes of wave, carried by the current under each pixel and running over it on their own, lit by a low
 * sun from the north-west. Only what light does to clear water is drawn (glints, sky, shade), so the map stays the sea.
 */
const SURFACE = `${FIELD}
uniform vec2 corner;
uniform float seconds;
uniform float pace;
uniform sampler2D waves;
uniform sampler2D shores;
uniform vec3 tones[4];
uniform vec3 edges;
uniform sampler2D strands;
// Screen pixels a second.
vec2 drift(vec2 knots) {
  float speed = max(length(knots), 0.0001);
  return knots / speed * pow(speed, ${SCREEN_EXPONENT}) * pace;
}
const mat2 TURN = mat2(0.79, 0.61, -0.61, 0.79);
// Slopes east and south (xy) and height (z) of the waves that sit on the water at q; the small ones lie at an angle to the
// large, and each runs its own way, so the surface never looks like a sheet being pulled along.
vec3 swell(vec2 q, float jump) {
  vec3 large = texture2D(waves, (q + seconds * vec2(1.2, 1.6)) / 260.0 + jump).xyz * 2.0 - 1.0;
  vec3 small = texture2D(waves, (TURN * q + seconds * vec2(-2.6, -1.4)) / 104.0 + jump * 1.7).xyz * 2.0 - 1.0;
  return vec3(large.xy + 0.8 * (small.xy * TURN), large.z + 0.5 * small.z);
}
void main() {
  float shore = smoothstep(0.5, 0.95, texture2D(shores, (at - box.xy) / box.zw).a);
  vec3 here = water(at);
  if (shore < 0.004 || here.z < 0.004) { gl_FragColor = vec4(0.0); return; }
  float knots = length(here.xy);
  vec2 v = drift(here.xy);
  vec2 w = at + corner;
  // The waves ride the current for a few seconds, then start again where they were: two sets, one fading as the other
  // comes, and each patch of sea at a time of its own.
  float every = 2.8;
  float turn = texture2D(waves, w / 1900.0).a * 3.0;
  float one = fract(seconds / every + turn);
  float two = fract(one + 0.5);
  float share = abs(1.0 - 2.0 * one);
  // By the current on the way here, not only at the end of it.
  vec3 mid = water(at - v * every * 0.35);
  if (mid.z > 0.6) v = mix(v, drift(mid.xy), 0.5);
  vec3 a = swell(w - v * one * every, 0.0);
  vec3 b = swell(w - v * two * every, 0.43);
  // Two sets halfway are flatter than one: their height is given back.
  vec3 wave = mix(a, b, share) / sqrt(share * share + (1.0 - share) * (1.0 - share));
  // Slack water is glassy, fast water is rough, and gusts ruffle it in wide slow patches.
  float gust = texture2D(waves, w / 830.0 + seconds * 0.002).a;
  float rough = (0.13 + 0.16 * smoothstep(0.0, 1.2, knots) + 0.03 * smoothstep(1.2, 4.0, knots)) * (0.75 + 0.5 * gust);
  vec3 normal = normalize(vec3(-wave.xy * rough, 1.0));
  vec3 sun = normalize(vec3(-0.50, -0.62, 0.78));
  // Seen from straight above: the half way between the eye and the sun.
  float mirror = max(dot(normal, normalize(sun + vec3(0.0, 0.0, 1.0))), 0.0);
  float glint = smoothstep(0.35, 1.0, pow(mirror, 170.0));
  float sheen = pow(mirror, 26.0);
  float shade = clamp(0.5 - dot(normal.xy, vec2(-0.63, -0.78)) * 1.6, 0.0, 1.0);
  vec3 tone = mix(tones[0], tones[1], smoothstep(edges.x * 0.86, edges.x, knots));
  tone = mix(tone, tones[2], smoothstep(edges.y * 0.86, edges.y, knots));
  tone = mix(tone, tones[3], smoothstep(edges.z * 0.86, edges.z, knots));
  float fast = smoothstep(edges.y * 0.8, edges.y * 1.1, knots);
  // The strands are light in the water: bent by the waves above it, spreading as it comes up, and it is there that the
  // surface catches the sun, so the current is seen by what it does to the water and the still sea stays quiet.
  // The bend is a long slow swell of its own: the waves' would tear a strand where the current shears.
  vec2 bend = texture2D(waves, (w + seconds * vec2(4.0, 5.0)) / 520.0).xy * 2.0 - 1.0;
  vec2 seen = at - bend * (3.2 - 1.6 * fast);
  vec4 core = texture2D(strands, seen / size);
  vec4 near = texture2D(strands, (seen + vec2(2.4, 0.9)) / size) + texture2D(strands, (seen + vec2(-0.9, 2.4)) / size)
    + texture2D(strands, (seen + vec2(-2.4, -0.9)) / size) + texture2D(strands, (seen + vec2(0.9, -2.4)) / size);
  vec4 soft = core * 0.5 + near * 0.125;
  vec4 glow = near * 0.22;
  vec3 body = mix(vec3(0.08, 0.38, 0.50), tone * 0.7, fast * 0.7);
  // White at its heart, sea-coloured where it spreads.
  vec3 stream = soft.rgb * soft.a * (0.85 + 0.4 * sheen) + glow.rgb * vec3(0.42, 0.88, 1.0) * (0.6 + 0.45 * sheen);
  // The light grows a little with the current; the brightest is held back, so none glares.
  stream *= 0.95 + 0.2 * smoothstep(0.4, 2.2, knots);
  stream /= 1.0 + 0.32 * max(stream.r, max(stream.g, stream.b));
  vec3 lit = body * (0.08 + 0.08 * fast + 0.3 * sheen) + stream + vec3(0.95, 0.99, 1.0) * glint * (0.04 + 0.6 * min(glow.a, 0.6));
  lit = min(lit, vec3(1.0));
  // The far side of a wave holds the light back, and the map with it.
  float cover = max(max(lit.r, max(lit.g, lit.b)), smoothstep(0.55, 1.0, shade) * 0.24);
  gl_FragColor = vec4(lit, cover) * shore;
}`;

export type WaterTone = { rgb: string; from: number };

type Program = { program: WebGLProgram; at: (name: string) => WebGLUniformLocation | null };

/** The surface on one canvas. `null` from openWater where the browser has no WebGL (or too weak a one) to draw it with. */
export type Water = {
  setField: (field: WaterField) => void;
  draw: (frame: WaterFrame) => void;
  clear: () => void;
  close: () => void;
};

export function openWater(canvas: HTMLCanvasElement, tones: readonly WaterTone[], pxPerKnot: number): Water | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
  } catch {
    return null;
  }
  if (!gl) return null;
  return build(gl, tones, pxPerKnot);
}

function compile(gl: WebGLRenderingContext, fragment: string): Program | null {
  const program = gl.createProgram();
  if (!program) return null;
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      if (!gl.isContextLost()) console.warn("The water could not be drawn:", gl.getShaderInfoLog(shader));
      return null;
    }
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, "corner");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  const places = new Map<string, WebGLUniformLocation | null>();
  const at = (name: string) => {
    if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name));
    return places.get(name) ?? null;
  };
  return { program, at };
}

function build(gl: WebGLRenderingContext, tones: readonly WaterTone[], pxPerKnot: number): Water | null {
  const surface = compile(gl, SURFACE);
  if (!surface) return null;
  const corners = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, corners);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const texture = (wrap: number) => {
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return made;
  };
  const waves = texture(gl.REPEAT);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, TILE, TILE, 0, gl.RGBA, gl.UNSIGNED_BYTE, waveTile());
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  const speeds = texture(gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const shores = texture(gl.CLAMP_TO_EDGE);
  const strands = texture(gl.CLAMP_TO_EDGE);
  let cells = [1, 1];
  let filled = false;

  const flatTones = new Float32Array(tones.flatMap((tone) => tone.rgb.split(",").map((part) => Number(part) / 255)));

  const clear = () => {
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  };

  return {
    setField(next) {
      gl.activeTexture(gl.TEXTURE0);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.bindTexture(gl.TEXTURE_2D, speeds);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, next.columns, next.rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, next.speed);
      gl.bindTexture(gl.TEXTURE_2D, shores);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.ALPHA, next.columns, next.rows, 0, gl.ALPHA, gl.UNSIGNED_BYTE, next.shore);
      cells = [next.columns, next.rows];
      filled = true;
    },
    draw(frame) {
      if (!filled || gl.isContextLost()) return;
      clear();
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.useProgram(surface.program);
      gl.uniform2f(surface.at("size"), frame.width, frame.height);
      gl.uniform2f(surface.at("corner"), frame.cornerX, frame.cornerY);
      gl.uniform4f(surface.at("box"), frame.field.left, frame.field.top, frame.field.width, frame.field.height);
      gl.uniform2f(surface.at("cells"), cells[0], cells[1]);
      gl.uniform1f(surface.at("seconds"), frame.seconds);
      gl.uniform1f(surface.at("pace"), pxPerKnot);
      gl.uniform3fv(surface.at("tones[0]"), flatTones);
      gl.uniform3f(surface.at("edges"), tones[1].from, tones[2].from, tones[3].from);
      [speeds, shores, waves, strands].forEach((bound, unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, bound);
      });
      gl.uniform1i(surface.at("speeds"), 0);
      gl.uniform1i(surface.at("shores"), 1);
      gl.uniform1i(surface.at("waves"), 2);
      gl.uniform1i(surface.at("strands"), 3);
      // The last one bound: this frame's strands. A canvas is premultiplied already, and is taken as it is.
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame.strands);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    clear,
    close() {
      // A page may hold only a few of these at once, and a browser is slow to take back a dropped one.
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

/**
 * A square of sea that repeats without a seam: many small waves from all round, most from one side, added up, with their
 * crests drawn sharp and their troughs flat as water's are. Slopes in red and green, height in blue, and in alpha a slow
 * unevenness. The same on every visit.
 */
export function waveTile(): Uint8Array {
  let state = 20261230;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const height = new Float32Array(TILE * TILE);
  const slow = new Float32Array(TILE * TILE);
  const add = (into: Float32Array, east: number, south: number, size: number) => {
    // One turn of the wave, looked up: whole waves to the tile, so every texel falls on one of its steps.
    const start = random() * 2 * Math.PI;
    const turn = Float32Array.from({ length: TILE }, (_, step) => size * Math.sin((2 * Math.PI * step) / TILE + start));
    for (let row = 0; row < TILE; row += 1) {
      for (let column = 0; column < TILE; column += 1) into[row * TILE + column] += turn[(east * column + south * row) & (TILE - 1)];
    }
  };
  for (let wave = 0; wave < WAVES; wave += 1) {
    const count = 4 + 17 * (wave / WAVES) ** 1.3;
    const toward = 0.9 + (random() + random() + random() - 1.5) * 2.2;
    add(height, Math.round(count * Math.cos(toward)), Math.round(count * Math.sin(toward)), 1 / count ** 1.1);
  }
  for (const [east, south] of [[1, 2], [2, -1], [3, 1], [-1, 3]]) add(slow, east, south, 0.25);
  let most = 0;
  for (const at of height) most = Math.max(most, Math.abs(at));
  for (let at = 0; at < height.length; at += 1) height[at] = (Math.exp((height[at] / most) * 1.6) - 1) / 1.8;
  const bytes = new Uint8Array(TILE * TILE * 4);
  const byte = (value: number) => Math.round(255 * Math.min(1, Math.max(0, value * 0.5 + 0.5)));
  for (let row = 0; row < TILE; row += 1) {
    for (let column = 0; column < TILE; column += 1) {
      const at = row * TILE + column;
      const read = (y: number, x: number) => height[((y + TILE) % TILE) * TILE + ((x + TILE) % TILE)];
      bytes[at * 4] = byte((read(row, column + 1) - read(row, column - 1)) * STEEP);
      bytes[at * 4 + 1] = byte((read(row + 1, column) - read(row - 1, column)) * STEEP);
      bytes[at * 4 + 2] = byte(height[at]);
      bytes[at * 4 + 3] = byte(slow[at]);
    }
  }
  return bytes;
}
