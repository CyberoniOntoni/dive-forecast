package app.fiftybar.divecurrent.ui.map

import android.opengl.GLES20
import android.opengl.GLES30
import app.fiftybar.divecurrent.domain.Motes
import app.fiftybar.divecurrent.domain.PlanktonSurface
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.pow

/**
 * Draws the plankton (domain/FlowPlankton.kt) with OpenGL ES 3, as lib/flow-plankton.ts does with WebGL and with the same
 * shaders: each mote a point of light smeared along its path, over the glow it leaves in the water, which is kept in
 * half-float textures because light adds up far past white before it is developed. Every call belongs on the thread
 * whose context is current; [open] gives null where the graphics chip cannot draw it.
 */
internal class PlanktonGl private constructor(private val kind: Kind, private val sharp: Program, private val soft: Program, private val fade: Program, private val blur: Program, private val develop: Program, private val spare: Program) : PlanktonSurface {
  /** A texture format light can be added up in. */
  private class Kind(val internal: Int, val format: Int, val type: Int)

  private class Target(val texture: Int, val frame: Int, val width: Int, val height: Int)

  private class Program(val made: Int) {
    private val known = HashMap<String, Int>()

    fun at(name: String): Int = known.getOrPut(name) { GLES20.glGetUniformLocation(made, name) }
  }

  /** The canvas, px: set before drawing. */
  var canvasWidth = 1
  var canvasHeight = 1
  /** Round places left clear for the pins, which the map draws under all this: x, y and radius in dp of the view, and a spare number, each. */
  var pins = FloatArray(0)
  private val corners: Int
  private val placed: Int
  private var wake: Array<Target>? = null
  private var near: Array<Target>? = null
  private var far: Array<Target>? = null
  private var floats = ByteBuffer.allocateDirect(4).order(ByteOrder.nativeOrder()).asFloatBuffer()
  /** The shimmer's clock. */
  private var ran = 0.0

  init {
    val made = IntArray(2)
    GLES20.glGenBuffers(2, made, 0)
    corners = made[0]
    placed = made[1]
    val square = ByteBuffer.allocateDirect(32).order(ByteOrder.nativeOrder()).asFloatBuffer()
    square.put(floatArrayOf(0f, 0f, 1f, 0f, 0f, 1f, 1f, 1f)).position(0)
    GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, corners)
    GLES20.glBufferData(GLES20.GL_ARRAY_BUFFER, 32, square, GLES20.GL_STATIC_DRAW)
    GLES20.glEnableVertexAttribArray(0)
    GLES20.glVertexAttribPointer(0, 2, GLES20.GL_FLOAT, false, 0, 0)
    GLES20.glDisable(GLES20.GL_DEPTH_TEST)
  }

  private fun sizeTargets(width: Double, height: Double): Boolean {
    val wide = max(8, ceil(width / WAKE_DP).toInt())
    val high = max(8, ceil(height / WAKE_DP).toInt())
    val now = wake
    if (now != null && now[0].width == wide && now[0].height == high) return true
    dropTargets()
    fun pair(share: Int): Array<Target>? {
      val one = target((wide + share - 1) / share, (high + share - 1) / share, kind) ?: return null
      val two = target((wide + share - 1) / share, (high + share - 1) / share, kind)
      if (two == null) drop(one)
      return two?.let { arrayOf(one, it) }
    }
    wake = pair(1)
    near = pair(2)
    far = pair(6)
    if (wake != null && near != null && far != null) return true
    dropTargets()
    return false
  }

  private fun dropTargets() {
    for (pair in listOf(wake, near, far)) pair?.forEach { drop(it) }
    wake = null
    near = null
    far = null
  }

  private fun into(made: Target?) {
    GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, made?.frame ?: 0)
    GLES20.glViewport(0, 0, made?.width ?: canvasWidth, made?.height ?: canvasHeight)
  }

  private fun read(unit: Int, made: Target) {
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0 + unit)
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, made.texture)
  }

  private fun flat() {
    for (at in 1..3) GLES20.glDisableVertexAttribArray(at)
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
  }

  private fun soften(from: Target, by: Array<Target>) {
    GLES20.glUseProgram(blur.made)
    GLES20.glUniform1i(blur.at("from"), 0)
    into(by[1])
    read(0, from)
    GLES20.glUniform2f(blur.at("pace"), 1f / by[0].width, 0f)
    flat()
    into(by[0])
    read(0, by[1])
    GLES20.glUniform2f(blur.at("pace"), 0f, 1f / by[0].height)
    flat()
  }

  private fun scatter(by: Program, count: Int, width: Double, height: Double, least: Double) {
    GLES20.glUseProgram(by.made)
    GLES20.glUniform2f(by.at("size"), width.toFloat(), height.toFloat())
    GLES20.glUniform1f(by.at("least"), least.toFloat())
    GLES20.glUniform1f(by.at("seconds"), ran.toFloat())
    GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, placed)
    for (at in 1..3) {
      GLES20.glEnableVertexAttribArray(at)
      GLES20.glVertexAttribPointer(at, if (at == 3) 1 else 4, GLES20.GL_FLOAT, false, Motes.NUMBERS * 4, (at - 1) * 16)
      GLES30.glVertexAttribDivisor(at, 1)
    }
    GLES30.glDrawArraysInstanced(GLES20.GL_TRIANGLE_STRIP, 0, 4, count)
  }

  /** The glow already in the water, moved with the map and a little fainter, and this moment's on top. */
  private fun glowOn(motes: Motes, width: Double, height: Double, seconds: Double, dx: Double, dy: Double) {
    val glow = wake ?: return
    ran = (ran + seconds) % TURN_S
    if (floats.capacity() != motes.numbers.size) floats = ByteBuffer.allocateDirect(motes.numbers.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()
    floats.position(0)
    floats.put(motes.numbers).position(0)
    GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, placed)
    GLES20.glBufferData(GLES20.GL_ARRAY_BUFFER, motes.numbers.size * 4, floats, GLES20.GL_DYNAMIC_DRAW)
    val (last, next) = glow
    GLES20.glDisable(GLES20.GL_BLEND)
    into(next)
    GLES20.glUseProgram(fade.made)
    read(0, last)
    GLES20.glUniform1i(fade.at("from"), 0)
    GLES20.glUniform2f(fade.at("shift"), (dx / width).toFloat(), (-dy / height).toFloat())
    GLES20.glUniform1f(fade.at("keep"), exp(-seconds / WAKE_S).toFloat())
    flat()
    // What a moment adds is what the fading takes, so the glow is as bright at any frame rate.
    val share = (1 - exp(-seconds / WAKE_S)).toFloat()
    GLES20.glEnable(GLES20.GL_BLEND)
    GLES20.glBlendColor(share, share, share, 1f)
    GLES20.glBlendFunc(GLES20.GL_CONSTANT_COLOR, GLES20.GL_ONE)
    scatter(soft, motes.count, width, height, WAKE_DP * 0.8)
    GLES20.glDisable(GLES20.GL_BLEND)
    wake = arrayOf(next, last)
  }

  override fun soak(motes: Motes, width: Double, height: Double, seconds: Double) {
    if (sizeTargets(width, height)) glowOn(motes, width, height, seconds, 0.0, 0.0)
  }

  override fun draw(motes: Motes, width: Double, height: Double, seconds: Double, dx: Double, dy: Double): Boolean {
    if (!sizeTargets(width, height)) return false
    glowOn(motes, width, height, seconds, dx, dy)
    val glow = wake ?: return false
    val close = near ?: return false
    val wide = far ?: return false
    soften(glow[0], close)
    soften(close[0], wide)
    wipe()
    GLES20.glUseProgram(develop.made)
    read(0, glow[0])
    read(1, close[0])
    read(2, wide[0])
    GLES20.glUniform1i(develop.at("wake"), 0)
    GLES20.glUniform1i(develop.at("near"), 1)
    GLES20.glUniform1i(develop.at("far"), 2)
    flat()
    // Light over light, never past white.
    GLES20.glEnable(GLES20.GL_BLEND)
    GLES20.glBlendFunc(GLES20.GL_ONE, GLES20.GL_ONE_MINUS_SRC_COLOR)
    scatter(sharp, motes.count, width, height, 0.55 * max(1.0, 2 * width / canvasWidth))
    clearPins(width, height)
    GLES20.glDisable(GLES20.GL_BLEND)
    return true
  }

  /** The web draws its pins over the glow; here the glow makes way for them. */
  private fun clearPins(width: Double, height: Double) {
    if (pins.isEmpty()) return
    val places = ByteBuffer.allocateDirect(pins.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()
    places.put(pins).position(0)
    GLES20.glUseProgram(spare.made)
    GLES20.glUniform2f(spare.at("size"), width.toFloat(), height.toFloat())
    GLES20.glBlendFunc(GLES20.GL_ZERO, GLES20.GL_ONE_MINUS_SRC_ALPHA)
    GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, placed)
    GLES20.glBufferData(GLES20.GL_ARRAY_BUFFER, pins.size * 4, places, GLES20.GL_DYNAMIC_DRAW)
    GLES20.glDisableVertexAttribArray(2)
    GLES20.glDisableVertexAttribArray(3)
    GLES20.glEnableVertexAttribArray(1)
    GLES20.glVertexAttribPointer(1, 4, GLES20.GL_FLOAT, false, 16, 0)
    GLES30.glVertexAttribDivisor(1, 1)
    GLES30.glDrawArraysInstanced(GLES20.GL_TRIANGLE_STRIP, 0, 4, pins.size / 4)
  }

  override fun clear() {
    ran = 0.0
    wake?.forEach { made ->
      into(made)
      GLES20.glClearColor(0f, 0f, 0f, 0f)
      GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
    }
  }

  /** Wipes the canvas. */
  fun wipe() {
    into(null)
    GLES20.glClearColor(0f, 0f, 0f, 0f)
    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
  }

  companion object {
    /** Half floats, then the smaller format with eleven bits a colour: a chip may draw into one and not the other. */
    private val KINDS =
      listOf(Kind(GLES30.GL_RGBA16F, GLES20.GL_RGBA, GLES30.GL_HALF_FLOAT), Kind(GLES30.GL_R11F_G11F_B10F, GLES20.GL_RGB, GLES30.GL_UNSIGNED_INT_10F_11F_11F_REV))

    /** Makes the shaders on the current context, or null when it cannot draw the plankton. [glows] are the speed classes' colours, [edges] their knots. */
    fun open(glows: List<Int>, edges: List<Double>): PlanktonGl? {
      val kind =
        KINDS.firstOrNull { kind ->
          val made = target(4, 4, kind)
          made?.let { drop(it) }
          made != null
        } ?: return null
      val sharp = program(MOTE_VERTEX, MOTE_SHARP) ?: return null
      val soft = program(MOTE_VERTEX, MOTE_WAKE) ?: return null
      val fade = program(FLAT_VERTEX, FADE) ?: return null
      val blur = program(FLAT_VERTEX, BLUR) ?: return null
      val develop = program(FLAT_VERTEX, DEVELOP) ?: return null
      val spare = program(PIN_VERTEX, PIN) ?: return null
      val tints = FloatArray(3 * glows.size) { at -> (((glows[at / 3] shr (16 - 8 * (at % 3))) and 0xff) / 255.0).pow(1.35).toFloat() }
      for (each in listOf(sharp, soft)) {
        GLES20.glUseProgram(each.made)
        GLES20.glUniform3fv(each.at("glows[0]"), glows.size, tints, 0)
        GLES20.glUniform3f(each.at("edges"), edges[1].toFloat(), edges[2].toFloat(), edges[3].toFloat())
      }
      return PlanktonGl(kind, sharp, soft, fade, blur, develop, spare)
    }

    private fun target(width: Int, height: Int, kind: Kind): Target? {
      val made = IntArray(2)
      GLES20.glGenTextures(1, made, 0)
      GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, made[0])
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, kind.internal, width, height, 0, kind.format, kind.type, null)
      GLES20.glGenFramebuffers(1, made, 1)
      GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, made[1])
      GLES20.glFramebufferTexture2D(GLES20.GL_FRAMEBUFFER, GLES20.GL_COLOR_ATTACHMENT0, GLES20.GL_TEXTURE_2D, made[0], 0)
      val good = GLES20.glCheckFramebufferStatus(GLES20.GL_FRAMEBUFFER) == GLES20.GL_FRAMEBUFFER_COMPLETE
      if (good) {
        GLES20.glClearColor(0f, 0f, 0f, 0f)
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
      }
      GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, 0)
      val target = Target(made[0], made[1], width, height)
      if (good) return target
      drop(target)
      return null
    }

    private fun drop(made: Target) {
      GLES20.glDeleteFramebuffers(1, intArrayOf(made.frame), 0)
      GLES20.glDeleteTextures(1, intArrayOf(made.texture), 0)
    }

    private fun program(vertex: String, fragment: String): Program? {
      val made = GLES20.glCreateProgram()
      for ((type, source) in listOf(GLES20.GL_VERTEX_SHADER to vertex, GLES20.GL_FRAGMENT_SHADER to fragment)) {
        val shader = GLES20.glCreateShader(type)
        GLES20.glShaderSource(shader, source)
        GLES20.glCompileShader(shader)
        GLES20.glAttachShader(made, shader)
        // Goes with the program.
        GLES20.glDeleteShader(shader)
      }
      listOf("corner", "place", "look", "bend").forEachIndexed { at, name -> GLES20.glBindAttribLocation(made, at, name) }
      GLES20.glLinkProgram(made)
      val linked = IntArray(1)
      GLES20.glGetProgramiv(made, GLES20.GL_LINK_STATUS, linked, 0)
      return if (linked[0] == GLES20.GL_TRUE) Program(made) else null
    }

    /** The glow left in the water dies to a third in this many seconds. */
    private const val WAKE_S = 0.8
    /** The shimmer's clock starts again this often, seconds: a phone's shader numbers lose their digits in a long one. */
    private const val TURN_S = 600.0
    /** The glow is drawn at one pixel to this many dp: it is soft, and so costs little. */
    private const val WAKE_DP = 2.0
  }
}

/** A round place kept clear for a pin, its edge soft over 2 dp. */
private const val PIN_VERTEX = """
attribute vec2 corner;
attribute vec4 place;
uniform vec2 size;
varying vec2 at;
varying float reach;
void main() {
  reach = place.z;
  at = (corner * 2.0 - 1.0) * (reach + 1.0);
  vec2 clip = (place.xy + at) / size * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}"""

private const val PIN = """
precision highp float;
varying vec2 at;
varying float reach;
void main() {
  gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0 - smoothstep(reach - 1.0, reach + 1.0, length(at)));
}"""

// The web's shaders, word for word (lib/flow-plankton.ts): 0.34 is its SHUTTER_S, the seconds of its path a mote is smeared
// over as on film, and 0.0104720 a whole turn in TURN_S. tests/flow-golden.test.ts checks they are still the same.

private const val MOTE_VERTEX = """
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
  reach = pace * 0.34 + 3.0 * smoothstep(1.0, 8.0, pace);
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
  float turn = seconds * 0.0104720;
  float shimmer = 0.74 + 0.26 * sin(turn * floor(160.0 + 280.0 * look.w) + beat) * sin(turn * 108.0 + beat * 3.0);
  // Drawn wider than it is, a mote is that much fainter, so small ones do not flicker between pixels.
  light = look.x * shimmer * (look.y / wide) * ((look.y + reach) / (wide + reach));
  tint = glows[0];
  tint = mix(tint, glows[1], smoothstep(edges.x * 0.6, edges.x * 1.1, look.z));
  tint = mix(tint, glows[2], smoothstep(edges.y * 0.6, edges.y, look.z));
  tint = mix(tint, glows[3], smoothstep(edges.z * 0.88, edges.z, look.z));
  vec2 clip = spot / size * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, light > 0.002 ? 1.0 : 0.0);
}"""

/** The light of one mote at a pixel: round and clear at its head, thinning out along its smear. */
private const val MOTE_LIGHT = """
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
}"""

private const val MOTE_SHARP = MOTE_LIGHT + """
void main() {
  float l = glowing();
  // The film's answer to light: colour first, then white as it burns through.
  vec3 c = 1.0 - exp(-(tint * l * 1.7 + vec3(0.75, 0.92, 1.0) * l * l * 1.5));
  gl_FragColor = vec4(c, max(c.r, max(c.g, c.b)));
}"""

private const val MOTE_WAKE = MOTE_LIGHT + """
void main() {
  gl_FragColor = vec4(tint * glowing(), 1.0);
}"""

private const val FLAT_VERTEX = """
attribute vec2 corner;
varying vec2 uv;
void main() {
  uv = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}"""

private const val FADE = """
precision highp float;
varying vec2 uv;
uniform sampler2D from;
uniform vec2 shift;
uniform float keep;
void main() {
  vec2 p = uv + shift;
  vec2 inside = step(vec2(0.0), p) * step(p, vec2(1.0));
  gl_FragColor = vec4(texture2D(from, p).rgb * keep * inside.x * inside.y, 1.0);
}"""

private const val BLUR = """
precision highp float;
varying vec2 uv;
uniform sampler2D from;
uniform vec2 pace;
void main() {
  vec3 sum = texture2D(from, uv).rgb * 0.227;
  sum += (texture2D(from, uv + pace * 1.385).rgb + texture2D(from, uv - pace * 1.385).rgb) * 0.3162;
  sum += (texture2D(from, uv + pace * 3.231).rgb + texture2D(from, uv - pace * 3.231).rgb) * 0.0703;
  gl_FragColor = vec4(sum, 1.0);
}"""

private const val DEVELOP = """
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
}"""
