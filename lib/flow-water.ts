/**
 * The sea of the map's current-flow layer as a moving water surface, drawn on the GPU (WebGL 1). Each pixel looks back
 * up the current that reaches it and gathers the ripples that current carries there, so the pattern streams along the
 * forecast's own field at its own pace; then the result is lit like water. Pure drawing: the field comes from
 * lib/flow-raster.ts through waterField, and lib/flow-layer.ts says when.
 */
import { rasterAt, SCREEN_EXPONENT, velocityAt, type FlowRaster } from "./flow-raster";

/** The view's water for the shader: per texel the speed east and north and how much of it is water, one byte each. */
export type WaterField = { columns: number; rows: number; bytes: Uint8Array };

/** Speeds are kept as signed square roots, so slack water is not lost in the byte's steps; this is the most it holds, knots. */
export const FIELD_KNOTS = 5;

/** Samples the rasters over a box, `rows` from the north. Land is left empty, and so has no say in its neighbours' speed. */
export function waterField(
  rasters: readonly FlowRaster[],
  box: { south: number; west: number; north: number; east: number },
  columns: number,
  rows: number,
): WaterField {
  const bytes = new Uint8Array(columns * rows * 4);
  const velocity = [0, 0];
  const code = (knots: number) => 128 + Math.round(127 * Math.sign(knots) * Math.sqrt(Math.min(1, Math.abs(knots) / FIELD_KNOTS)));
  for (let row = 0; row < rows; row += 1) {
    const lat = box.north - ((row + 0.5) / rows) * (box.north - box.south);
    for (let column = 0; column < columns; column += 1) {
      const lon = box.west + ((column + 0.5) / columns) * (box.east - box.west);
      const cell = (row * columns + column) * 4;
      bytes[cell] = 128;
      bytes[cell + 1] = 128;
      const at = rasterAt(rasters, lat, lon);
      if (at < 0 || !velocityAt(rasters[at], lat, lon, velocity)) continue;
      bytes[cell] = code(velocity[0]);
      bytes[cell + 1] = code(velocity[1]);
      bytes[cell + 2] = 255;
      bytes[cell + 3] = 255;
    }
  }
  softenShore(bytes, columns, rows);
  return { columns, rows, bytes };
}

/** Rounds the shore off: the rasters' cells are square, and their corners would show where the water ends. */
function softenShore(bytes: Uint8Array, columns: number, rows: number): void {
  const depth = new Float32Array(columns * rows);
  const pass = new Float32Array(columns * rows);
  for (let at = 0; at < depth.length; at += 1) depth[at] = bytes[at * 4 + 2];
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
  // Kept beside the water share, which the speeds are read back by.
  for (let at = 0; at < depth.length; at += 1) bytes[at * 4 + 3] = depth[at];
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
};

/** Side of the noise the ripples start from, texels; it repeats, so its size is a power of two. */
const NOISE = 256;
/** Pixels to a texel of the noise: the width of the finest ripples. */
const GRAIN_PX = 3;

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
uniform sampler2D field;
// Knots east and south, how much of the point is water, and how far it is off the shore (0 to 1, over a few pixels).
vec4 water(vec2 p) {
  vec4 raw = texture2D(field, (p - box.xy) / box.zw);
  vec2 root = (raw.rg * 255.0 - 128.0) / 127.0 / max(raw.b, 0.02);
  root = clamp(root, -1.0, 1.0);
  return vec4(vec2(root.x * abs(root.x), -root.y * abs(root.y)) * ${FIELD_KNOTS.toFixed(1)}, raw.b, smoothstep(0.5, 0.95, raw.a));
}`;

/** First pass: what the current carries to each pixel. Red the fine ripples, green the broad ones, blue the speed, alpha water. */
const CARRY = `${FIELD}
uniform vec2 corner;
uniform float seconds;
uniform float pace;
uniform sampler2D noise;
const int STEPS = 34;
// Every step back up the current is a little under a grain, so none is passed over and no comb shows where steps and
// grains fall in line; in slack water it is this many seconds instead.
const float STEP_PX = ${(GRAIN_PX * 0.77).toFixed(2)};
const float SLACK_S = 0.35;
// The water takes a fresh print of the noise this often, in slow water and in fast, and carries it along until the next.
const float SLOW_PRINT_S = 4.2;
const float FAST_PRINT_S = 1.5;
// How much of what left a place 'age' seconds ago is seen: prints are short, so what they hold is seen to move and not
// only to shimmer; a new one shows by and by, and an old one goes.
float print(float turn, float seconds, float age, float every) {
  float beat = 0.5 - 0.5 * cos(6.2832 * (turn + (seconds - age) / every));
  float old = age / every;
  return beat * beat * smoothstep(0.0, 0.3, old) * (1.0 - smoothstep(0.8, 1.3, old));
}
// Each patch of water takes its print at a time of its own, or the whole sea would beat as one.
float turnAt(vec2 q) {
  q = q / 100.0 - 0.5;
  vec2 f = fract(q);
  f = f * f * (3.0 - 2.0 * f);
  return 1.3 * texture2D(noise, (floor(q) + 0.5 + f) / ${NOISE.toFixed(1)}).a;
}
void main() {
  vec4 here = water(at);
  float knots = length(here.xy);
  if (here.z < 0.02) { gl_FragColor = vec4(0.0); return; }
  // Slow eddies push the lines aside a little, more in open water than in a strong jet.
  vec2 w = at + corner;
  float sway = 9.0 * min(1.0, knots / 0.6) / (1.0 + knots * 0.35);
  vec2 p = at + sway * vec2(sin(w.y / 47.0 + seconds * 0.45 + 1.3 * sin(w.x / 83.0)), cos(w.x / 53.0 - seconds * 0.38 + 1.4 * sin(w.y / 71.0)));
  float fine = 0.0;
  float broad = 0.0;
  float full = 0.0;
  float hurry = smoothstep(0.7, 2.0, knots);
  float turn = turnAt(p + corner);
  float age = 0.0;
  vec2 run = here.xy;
  for (int i = 0; i < STEPS; i++) {
    vec2 q = p + corner;
    // Past the shore the trace runs straight on, as the water did beside it, so the ripples stream out from under the reef.
    vec4 v = water(p);
    if (v.z > 0.6) run = v.xy;
    // The far end tapers off, for no comb.
    float window = mix(print(turn, seconds, age, SLOW_PRINT_S), print(turn, seconds, age, FAST_PRINT_S), hurry) * min(1.0, float(STEPS - i) / 9.0);
    fine += texture2D(noise, q / ${(NOISE * GRAIN_PX).toFixed(1)}).r * window;
    broad += texture2D(noise, q / ${(NOISE * GRAIN_PX * 3.4).toFixed(1)} + 0.37).b * window;
    full += window;
    float speed = max(length(run), 0.0001);
    float px = pow(speed, ${SCREEN_EXPONENT}) * pace;
    float stepS = min(STEP_PX / px, SLACK_S);
    p -= run / speed * px * stepS;
    age += stepS;
  }
  // The averages crowd round a half: spread them out again. A set not yet risen is calm.
  float risen = smoothstep(0.0, 1.6, full);
  full = max(full, 0.001);
  fine = smoothstep(0.3, 0.72, fine / full) * risen;
  broad = smoothstep(0.25, 0.75, broad / full) * risen;
  gl_FragColor = vec4(fine, broad, sqrt(clamp(knots / ${FIELD_KNOTS.toFixed(1)}, 0.0, 1.0)), here.a);
}`;

/** Second pass: the ripples as a surface, lit from the north-west, in the colour of the water's speed. */
const LIGHT = `
precision highp float;
varying vec2 at;
uniform vec2 size;
uniform vec2 corner;
uniform float seconds;
uniform sampler2D carried;
uniform vec4 tones[4];
uniform vec3 edges;
vec4 seen(vec2 p) { return texture2D(carried, vec2(p.x, size.y - p.y) / size); }
float height(vec4 c) { return c.r * (0.35 + 0.65 * c.g); }
void main() {
  vec4 c = seen(at);
  if (c.a < 0.004) { gl_FragColor = vec4(0.0); return; }
  float knots = c.b * c.b * ${FIELD_KNOTS.toFixed(1)};
  vec4 tone = mix(tones[0], tones[1], smoothstep(edges.x * 0.86, edges.x, knots));
  tone = mix(tone, tones[2], smoothstep(edges.y * 0.86, edges.y, knots));
  tone = mix(tone, tones[3], smoothstep(edges.z * 0.86, edges.z, knots));
  float h = height(c);
  vec2 slope = vec2(height(seen(at + vec2(1.0, 0.0))) - height(seen(at - vec2(1.0, 0.0))), height(seen(at + vec2(0.0, 1.0))) - height(seen(at - vec2(0.0, 1.0))));
  vec3 normal = normalize(vec3(-slope * 6.0, 1.0));
  vec2 w = at + corner;
  // The sun breaks through in slow patches.
  float cloud = 0.55 + 0.45 * sin(w.x / 131.0 + seconds * 0.33 + 1.7 * sin(w.y / 97.0 - seconds * 0.21));
  float lean = dot(normal, normalize(vec3(-0.45, -0.6, 0.66)));
  float shine = pow(clamp(lean, 0.0, 1.0), 14.0);
  float glitter = smoothstep(0.86, 1.0, lean) * smoothstep(0.35, 0.8, h) * cloud;
  float crest = smoothstep(0.25, 0.9, h);
  float foam = smoothstep(1.7, 4.0, knots) * smoothstep(0.45, 0.85, h);
  // Mild water is lagoon green, so it is never taken for strong; past that edge, its band's colour shows, and it glows a little.
  float fast = smoothstep(edges.y * 0.8, edges.y * 1.1, knots);
  vec3 body = mix(vec3(0.26, 0.80, 0.84), tone.rgb, fast * 0.85);
  vec3 lit = body * (crest * (0.72 + 0.43 * fast) + shine * 0.5 + fast * 0.2) * tone.a + vec3(0.88, 0.98, 1.0) * glitter * 0.9 * tone.a + mix(body, vec3(1.0), 0.45) * foam * 0.45;
  lit = min(lit, vec3(1.0));
  // Added to the map like light: where the water is dark, the map shows through.
  float cover = max(lit.r, max(lit.g, lit.b));
  gl_FragColor = vec4(lit, cover) * c.a;
}`;

export type WaterTone = { rgb: string; strength: number; from: number };

/** The ripples are gathered at one point to a CSS pixel, and at no more than this many: a big screen gets them a little softer. */
const MOST_POINTS = 700_000;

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
  const carry = compile(gl, CARRY);
  const light = compile(gl, LIGHT);
  if (!carry || !light) return null;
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
  const noise = texture(gl.REPEAT);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, NOISE, NOISE, 0, gl.RGBA, gl.UNSIGNED_BYTE, grain());
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  const field = texture(gl.CLAMP_TO_EDGE);
  const carried = texture(gl.CLAMP_TO_EDGE);
  const target = gl.createFramebuffer();
  let targetWidth = 0;
  let targetHeight = 0;
  let filled = false;

  const flatTones = new Float32Array(tones.flatMap((tone) => [...tone.rgb.split(",").map((part) => Number(part) / 255), tone.strength]));

  const sizeTarget = (width: number, height: number) => {
    if (width === targetWidth && height === targetHeight) return;
    targetWidth = width;
    targetHeight = height;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, carried);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, carried, 0);
  };

  const clear = () => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  };

  return {
    setField(next) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, field);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, next.columns, next.rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, next.bytes);
      filled = true;
    },
    draw(frame) {
      if (!filled || gl.isContextLost()) return;
      const share = Math.min(1, Math.sqrt(MOST_POINTS / Math.max(1, frame.width * frame.height)));
      sizeTarget(Math.max(1, Math.round(frame.width * share)), Math.max(1, Math.round(frame.height * share)));
      gl.activeTexture(gl.TEXTURE0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      gl.viewport(0, 0, targetWidth, targetHeight);
      gl.useProgram(carry.program);
      gl.uniform2f(carry.at("size"), frame.width, frame.height);
      gl.uniform2f(carry.at("corner"), frame.cornerX, frame.cornerY);
      gl.uniform4f(carry.at("box"), frame.field.left, frame.field.top, frame.field.width, frame.field.height);
      gl.uniform1f(carry.at("seconds"), frame.seconds);
      gl.uniform1f(carry.at("pace"), pxPerKnot);
      gl.uniform1i(carry.at("field"), 0);
      gl.uniform1i(carry.at("noise"), 1);
      gl.bindTexture(gl.TEXTURE_2D, field);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, noise);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.activeTexture(gl.TEXTURE0);
      clear();
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.useProgram(light.program);
      gl.uniform2f(light.at("size"), frame.width, frame.height);
      gl.uniform2f(light.at("corner"), frame.cornerX, frame.cornerY);
      gl.uniform1f(light.at("seconds"), frame.seconds);
      gl.uniform1i(light.at("carried"), 0);
      gl.uniform4fv(light.at("tones[0]"), flatTones);
      gl.uniform3f(light.at("edges"), tones[1].from, tones[2].from, tones[3].from);
      gl.bindTexture(gl.TEXTURE_2D, carried);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    clear,
    close() {
      // A page may hold only a few of these at once, and a browser is slow to take back a dropped one.
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

/** The noise the ripples start from: how tall each is and when it rises, twice. The same on every visit. */
function grain(): Uint8Array {
  const bytes = new Uint8Array(NOISE * NOISE * 4);
  let state = 20261230;
  for (let index = 0; index < bytes.length; index += 1) {
    state = (state * 48271) % 2147483647;
    const value = state / 2147483647;
    bytes[index] = Math.round(255 * value);
  }
  return bytes;
}
