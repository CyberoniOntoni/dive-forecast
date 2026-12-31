package app.fiftybar.divecurrent.ui.map

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.PointF
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLSurface
import android.os.Handler
import android.os.HandlerThread
import android.view.TextureView
import android.widget.FrameLayout
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.withFrameNanos
import app.fiftybar.divecurrent.domain.FlowDraw
import app.fiftybar.divecurrent.domain.FlowRaster
import app.fiftybar.divecurrent.domain.MapAnchor
import app.fiftybar.divecurrent.domain.MapPlace
import app.fiftybar.divecurrent.domain.PlanktonSea
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt
import kotlinx.coroutines.delay
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView

/**
 * The current flow as glowing plankton over the map (lib/flow-layer.ts, drawn by [PlanktonGl]). It sits inside the map's
 * own view, on top of the map, and lets every touch through. [building]: atolls in view are still being made, so a new
 * view waits a moment for them. With [still] (the phone's animations off) it is one still picture, made anew once the map
 * rests. [onUnfit]: this phone cannot draw it, or not fast enough, and [FlowOverlay] takes over.
 */
@Composable
internal fun PlanktonOverlay(mapView: MapView, map: MapLibreMap, rasters: List<FlowRaster>, building: Boolean, still: Boolean, onUnfit: () -> Unit) {
  val unfit by rememberUpdatedState(onUnfit)
  val rastersNow by rememberUpdatedState(rasters)
  val buildingNow by rememberUpdatedState(building)
  val stillNow by rememberUpdatedState(still)
  val view = remember(mapView) { PlanktonView(mapView.context) { unfit() } }
  DisposableEffect(view, map) {
    mapView.addView(view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    val started = MapLibreMap.OnCameraMoveStartedListener { view.moving() }
    // With animations off nothing ticks, so the picture is kept on the water here.
    val moved = MapLibreMap.OnCameraMoveListener { if (stillNow) view.frame(map, rastersNow, buildingNow, true, System.nanoTime()) }
    val idle = MapLibreMap.OnCameraIdleListener { view.rested() }
    map.addOnCameraMoveStartedListener(started)
    map.addOnCameraMoveListener(moved)
    map.addOnCameraIdleListener(idle)
    onDispose {
      map.removeOnCameraMoveStartedListener(started)
      map.removeOnCameraMoveListener(moved)
      map.removeOnCameraIdleListener(idle)
      mapView.removeView(view)
      view.close()
    }
  }
  val empty = rasters.isEmpty()
  LaunchedEffect(view, map, empty, still) {
    if (empty) {
      view.hide()
      return@LaunchedEffect
    }
    while (true) {
      withFrameNanos { now -> view.frame(map, rastersNow, buildingNow, stillNow, now) }
      if (still) delay(STILL_CHECK_MS)
    }
  }
}

/** With animations off, how often it looks whether a new picture is needed, ms. */
private const val STILL_CHECK_MS = 100L

/**
 * The view it is drawn on. The map is read here on the main thread; the motes move and are drawn on a thread of their
 * own, one frame at a time and always the newest, so neither the map nor its gestures ever wait for them.
 */
@SuppressLint("ViewConstructor")
internal class PlanktonView(context: Context, private val onUnfit: () -> Unit) : TextureView(context), TextureView.SurfaceTextureListener {
  private class Frame(
    val place: MapPlace,
    val ms: Double,
    val rasters: List<FlowRaster>,
    val building: Boolean,
    val still: Boolean,
    /** Which showing of the flow this belongs to: it goes up each time the flow is sent away. */
    val epoch: Int,
    /** The map has been left alone a while. */
    val resting: Boolean,
    /** [PlanktonGl.pins]. */
    val pins: FloatArray,
  )

  /** What a still picture was made of: any of it new, and it is made again. */
  private class Picture(val place: MapPlace, val rasters: List<FlowRaster>, val pins: FloatArray)

  private val density = resources.displayMetrics.density
  private val thread = HandlerThread("plankton").apply { start() }
  private val work = Handler(thread.looper)
  private val next = AtomicReference<Frame?>()
  private val settled = AtomicBoolean()
  private val sampling = Executors.newSingleThreadExecutor { Thread(it, "plankton-water") }
  private val painter = Painter()
  private var closed = false

  // Main thread only from here on.
  private var epoch = 0
  private var hidden = true
  /** The map is at rest, as far as its listeners said. */
  private var resting = true
  private var zooming = false
  /** The place of the last frame sent off to be drawn: what is on screen is there, or a frame behind. */
  private var drawn: MapPlace? = null
  private var latest: MapPlace? = null
  private var movedMs = 0.0
  private var zoomedMs = 0.0
  /** The still picture asked for, and since when one was needed. */
  private var pictured: Picture? = null
  private var neededMs = 0.0
  /** The pins on the map when it was last asked, and when that was. */
  private var pins: List<MapPin> = emptyList()
  private var pinsMs = Double.NEGATIVE_INFINITY

  init {
    isOpaque = false
    alpha = 0f
    pivotX = 0f
    pivotY = 0f
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    surfaceTextureListener = this
  }

  fun moving() {
    resting = false
  }

  fun rested() {
    resting = true
    settled.set(true)
    pinsMs = Double.NEGATIVE_INFINITY
  }

  /** The flow melts away; the next frame starts it anew. */
  fun hide() {
    if (hidden) return
    hidden = true
    sendAway(LEAVE_MS)
    // Once it has melted away: the rasters of a wide view are large, and a layer switched off lets them go.
    postDelayed({ if (hidden && !closed) work.post(painter::forget) }, LEAVE_MS)
  }

  private fun sendAway(ms: Long) {
    epoch += 1
    pictured = null
    neededMs = 0.0
    fade(0f, ms)
  }

  private fun fade(to: Float, ms: Long) {
    animate().cancel()
    if (ms == 0L) alpha = to else animate().alpha(to).setDuration(ms).start()
  }

  /** One tick of the screen, at [nanos]: where the map is now, and what to draw there. */
  fun frame(map: MapLibreMap, rasters: List<FlowRaster>, building: Boolean, still: Boolean, nanos: Long) {
    if (closed || width == 0 || height == 0) return
    val ms = nanos / 1e6
    if (rasters.isEmpty() || map.cameraPosition.zoom < FlowDraw.MIN_ZOOM) return hide()
    val place = placeOf(map) ?: return
    if (place != latest) movedMs = ms
    latest = place
    if (hidden) {
      hidden = false
      zooming = false
      stand()
      drawn = null
    }
    if (still) return picture(map, place, rasters, building, ms)
    val before = drawn
    if (before != null && !place.sameZoom(before)) {
      if (!zooming) {
        zooming = true
        sendAway(LEAVE_MS)
      }
      if (movedMs == ms) zoomedMs = ms
    }
    if (zooming && before != null) {
      // The last frame grows or shrinks with the map as it melts away; the flow comes back once the map rests.
      stick(before, place)
      if (alpha > 0f || (!resting && ms - zoomedMs < REST_OVER_MS)) return
      zooming = false
      stand()
    }
    send(Frame(place, ms, rasters, building, false, epoch, ms - movedMs > REST_AFTER_MS, pinsAt(map, place, ms)))
  }

  /** With animations off: the picture moves with the map, and a new one is made where the map comes to rest. */
  private fun picture(map: MapLibreMap, place: MapPlace, rasters: List<FlowRaster>, building: Boolean, ms: Double) {
    val now = pictured
    drawn?.let { stick(it, place) }
    // The pins may come, or change, after the picture was made.
    val pins = pinsAt(map, place, ms)
    if (now != null && now.rasters === rasters && now.place == place && samePlaces(now.pins, pins)) return
    if (!resting && ms - movedMs < REST_OVER_MS) return
    if (neededMs == 0.0) neededMs = ms
    val samePlace = now != null && now.place == place
    // Each new picture has its specks elsewhere: while atolls come in, not one for every atoll.
    if (building && ms - neededMs < (if (samePlace) STILL_AGAIN_MS else HOLD_MS)) return
    // At the same place the old picture stays up until the new one takes its place, so nothing blinks.
    if (!samePlace) sendAway(0)
    neededMs = 0.0
    stand()
    pictured = Picture(place, rasters, pins)
    send(Frame(place, ms, rasters, false, true, epoch, false, pins))
  }

  /** Where the pins are in the view now. The map is asked which it draws, bubbles or badges, only now and then. */
  private fun pinsAt(map: MapLibreMap, place: MapPlace, ms: Double): FloatArray {
    if (ms - pinsMs > PINS_EVERY_MS) {
      pinsMs = ms
      pins = pinsShown(map, width, height)
    }
    val at = FloatArray(4 * pins.size)
    pins.forEachIndexed { index, pin ->
      at[4 * index] = (place.scale * (pin.lon + 180) / 360 - place.x).toFloat()
      at[4 * index + 1] = (MapAnchor.worldY(pin.lat, place.scale) - place.y).toFloat()
      at[4 * index + 2] = pin.radiusDp
    }
    return at
  }

  private fun send(frame: Frame) {
    drawn = frame.place
    if (next.getAndSet(frame) == null) work.post(painter::paint)
  }

  /** Keeps the frame drawn at [from] on the water while the map stands at [to]. */
  private fun stick(from: MapPlace, to: MapPlace) {
    val grown = to.scale / from.scale
    scaleX = grown.toFloat()
    scaleY = grown.toFloat()
    translationX = ((from.x * grown - to.x) * density).toFloat()
    translationY = ((from.y * grown - to.y) * density).toFloat()
  }

  private fun stand() {
    scaleX = 1f
    scaleY = 1f
    translationX = 0f
    translationY = 0f
  }

  /** Where the map stands now, from where the view's two corners lie. */
  private fun placeOf(map: MapLibreMap): MapPlace? {
    val nw = map.projection.fromScreenLocation(PointF(0f, 0f))
    val se = map.projection.fromScreenLocation(PointF(width.toFloat(), height.toFloat()))
    val across = se.longitude - nw.longitude
    if (!(across > 0)) return null
    val wide = (width / density).toDouble()
    var scale = wide * 360 / across
    // The projection's last digits differ from frame to frame; at one zoom the scale stays the same to the last bit.
    latest?.let { if (it.sameScale(scale)) scale = it.scale }
    return MapPlace(scale, scale * (nw.longitude + 180) / 360, MapAnchor.worldY(nw.latitude, scale), wide, (height / density).toDouble())
  }

  /** Lets the thread and the graphics chip go; the view is of no use after. */
  fun close() {
    closed = true
    animate().cancel()
    next.set(null)
    work.post {
      painter.close()
      // Not before: a frame under way may still ask for water.
      sampling.shutdown()
    }
    thread.quitSafely()
  }

  override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
    // A picture asked for before there was anything to draw it on is asked for again.
    pictured = null
    work.post { painter.open(surface, width, height) }
  }

  override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
    pictured = null
    work.post { painter.open(surface, width, height) }
  }

  override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
    val taken =
      work.post {
        painter.close()
        surface.release()
      }
    // Not taken once the thread has stopped: it let go of the surface already.
    return !taken
  }

  override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit

  /** What the plankton's own thread keeps: the graphics context, the motes, and how well the phone keeps up. */
  private inner class Painter {
    private var display: EGLDisplay = EGL14.EGL_NO_DISPLAY
    private var context: EGLContext = EGL14.EGL_NO_CONTEXT
    private var window: EGLSurface = EGL14.EGL_NO_SURFACE
    private var surface: SurfaceTexture? = null
    private var gl: PlanktonGl? = null
    private var sea: PlanktonSea? = null
    private var showing = -1
    private var holdUntil = 0.0
    private var last = 0.0
    /** The usual time between frames, ms. */
    private var pace = 0.0
    private var coarse = false
    private var unfit = false
    /** Whether the view was told to show the flow. */
    private var entered = false
    private var viewWidth = 0
    private var viewHeight = 0
    private var wide = 1
    private var high = 1
    private val asked = IntArray(1)
    /** The canvas to try again on after the graphics chip was taken back and would not open, when, and how often it failed. */
    private var retry: SurfaceTexture? = null
    private var retryMs = 0.0
    private var failures = 0
    /** It has opened on this phone, so a failure to open is a passing one. */
    private var worked = false
    /** The graphics chip said it has no room, and nothing was drawn since. */
    private var roomless = false

    fun open(on: SurfaceTexture, width: Int, height: Int) {
      close()
      if (unfit) return
      surface = on
      viewWidth = width
      viewHeight = height
      // One and a half times as fine as a dp at most: finer is hardly seen in soft light, and the web's 2 cost the
      // test phone 6 frames a second.
      val area = width / density.toDouble() * (height / density)
      val fine = min(min(if (coarse) 1.0 else 1.5, density.toDouble()), sqrt(MOST_PIXELS / area.coerceAtLeast(1.0)))
      wide = (width / density * fine).roundToInt().coerceAtLeast(1)
      high = (height / density * fine).roundToInt().coerceAtLeast(1)
      on.setDefaultBufferSize(wide, high)
      val made = if (start(on)) PlanktonGl.open(FlowDraw.CLASSES.map { it.glow }, FlowDraw.CLASSES.map { it.fromKnots }) else null
      if (made == null) {
        failures += 1
        if (!worked || failures > MOST_FAILURES) return giveUp()
        close()
        retry = on
        return
      }
      worked = true
      gl = made
      sea = PlanktonSea(made, sampling).also { it.coarse = coarse }
      last = 0.0
    }

    /**
     * Back from the background the view takes its canvas for full size again and says nothing: the size is asked for
     * anew each frame, and the drawing fits the canvas there is.
     */
    private fun fit(made: PlanktonGl) {
      surface?.setDefaultBufferSize(wide, high)
      if (EGL14.eglQuerySurface(display, window, EGL14.EGL_WIDTH, asked, 0) && asked[0] > 0) made.canvasWidth = asked[0]
      if (EGL14.eglQuerySurface(display, window, EGL14.EGL_HEIGHT, asked, 0) && asked[0] > 0) made.canvasHeight = asked[0]
    }

    private fun start(on: SurfaceTexture): Boolean {
      display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
      val version = IntArray(2)
      if (display == EGL14.EGL_NO_DISPLAY || !EGL14.eglInitialize(display, version, 0, version, 1)) return false
      val wanted =
        intArrayOf(
          EGL14.EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT,
          EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT,
          EGL14.EGL_RED_SIZE, 8,
          EGL14.EGL_GREEN_SIZE, 8,
          EGL14.EGL_BLUE_SIZE, 8,
          EGL14.EGL_ALPHA_SIZE, 8,
          EGL14.EGL_NONE,
        )
      val configs = arrayOfNulls<EGLConfig>(1)
      val found = IntArray(1)
      if (!EGL14.eglChooseConfig(display, wanted, 0, configs, 0, 1, found, 0) || found[0] < 1) return false
      context = EGL14.eglCreateContext(display, configs[0], EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 3, EGL14.EGL_NONE), 0)
      if (context == EGL14.EGL_NO_CONTEXT) return false
      window = EGL14.eglCreateWindowSurface(display, configs[0], on, intArrayOf(EGL14.EGL_NONE), 0)
      return window != EGL14.EGL_NO_SURFACE && EGL14.eglMakeCurrent(display, window, window, context)
    }

    /** The context takes its textures and shaders with it. */
    fun close() {
      gl = null
      sea = null
      surface = null
      retry = null
      if (display != EGL14.EGL_NO_DISPLAY) {
        EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
        if (window != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, window)
        if (context != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(display, context)
        // Not eglTerminate: the display is the whole app's, the map's thread included.
        EGL14.eglReleaseThread()
      }
      display = EGL14.EGL_NO_DISPLAY
      context = EGL14.EGL_NO_CONTEXT
      window = EGL14.EGL_NO_SURFACE
      if (entered) leave()
    }

    /** No room is also what a graphics chip that was taken back says: only one opened anew is believed. */
    private fun noRoom() {
      if (roomless) return giveUp()
      roomless = true
      surface?.let { open(it, viewWidth, viewHeight) }
      askAgain()
    }

    /** The layer is off: the rasters, the water and the motes go; the graphics stay ready. */
    fun forget() {
      sea?.forget()
    }

    private fun giveUp() {
      unfit = true
      close()
      post { if (!closed) onUnfit() }
    }

    private fun leave() {
      entered = false
      val of = showing
      post { if (epoch == of) fade(0f, LEAVE_MS) }
    }

    fun paint() {
      val frame = next.getAndSet(null) ?: return
      retry?.let {
        if (frame.ms < retryMs) return askAgain()
        retryMs = frame.ms + RETRY_MS
        open(it, viewWidth, viewHeight)
      }
      val made = gl ?: return askAgain()
      val water = sea ?: return
      if (frame.epoch != showing) {
        // Sent away since: what is made next comes in anew.
        showing = frame.epoch
        entered = false
        water.leave()
        holdUntil = frame.ms + HOLD_MS
        last = 0.0
      }
      water.setRasters(frame.rasters)
      fit(made)
      made.pins = frame.pins
      if (settled.getAndSet(false)) water.settled(frame.place)
      if (!water.shown && frame.building && frame.ms < holdUntil) return
      if (frame.still) {
        water.leave()
        if (water.draw(frame.place, PlanktonSea.SOAK_STEP_S, still = true)) show(0) else if (water.full) noRoom()
        return
      }
      val since = frame.ms - last
      if (last > 0 && since < (if (frame.resting) REST_FRAME_MS else MIN_FRAME_MS)) return
      if (last > 0 && water.shown && !frame.resting && !frame.building) {
        // A phone that keeps missing frames gets half the plankton at half the detail, then the plain drawing.
        pace += (min(2 * TIRED_MS, since) - pace) * 0.02
        if (pace > TIRED_MS) {
          if (coarse) return giveUp()
          coarse = true
          pace = 0.0
          surface?.let { open(it, viewWidth, viewHeight) }
          return
        }
      }
      val seconds = if (last > 0) min(FlowDraw.MAX_STEP_S, since / 1000) else 0.0
      last = frame.ms
      val drew = water.draw(frame.place, seconds)
      if (water.full) return noRoom()
      if (entered && !water.shown) {
        holdUntil = frame.ms + HOLD_MS
        leave()
      }
      if (drew) show(ENTER_MS)
    }

    /** A still picture is sent once: one that could not be drawn is sent again. */
    private fun askAgain() {
      post { pictured = null }
    }

    private fun show(ms: Long) {
      if (!EGL14.eglSwapBuffers(display, window)) {
        // The phone took the graphics chip or the canvas back, as it may in the background: start again on the same surface.
        val on = surface
        failures += 1
        if (failures > MOST_FAILURES) return giveUp()
        close()
        retry = on
        return askAgain()
      }
      failures = 0
      roomless = false
      if (entered) return
      entered = true
      val of = showing
      post { if (epoch == of && !hidden) fade(1f, ms) }
    }
  }

  internal companion object {
    /** Whether two lists of pins ([PlanktonGl.pins]) are the same to about a dp. */
    fun samePlaces(a: FloatArray, b: FloatArray): Boolean = a.size == b.size && a.indices.all { abs(a[it] - b[it]) < 1.5f }

    /** After the graphics chip was taken back: how long between tries to open it again, ms, and how many. */
    const val RETRY_MS = 500.0
    const val MOST_FAILURES = 10

    /** EGL_OPENGL_ES3_BIT_KHR, which EGL14 has no name for. */
    const val EGL_OPENGL_ES3_BIT = 0x40
    const val MOST_PIXELS = 4_000_000.0
    /** The flow melts away before the map zooms or shows another hour, and in again once the new one is ready, ms. */
    const val LEAVE_MS = 160L
    const val ENTER_MS = 450L
    /** How long a new view waits for the atolls in it, ms, so they come in together with the sea. */
    const val HOLD_MS = 700.0
    /** How long a still picture stays while more atolls come in, ms. */
    const val STILL_AGAIN_MS = 3_000.0
    /** A move is taken for over this long after its last change, ms, even if the map never said it rests. */
    const val REST_OVER_MS = 1_000.0
    /** Frames closer together than this are skipped, ms: a 120 Hz screen draws the flow at 60, a 90 Hz one at 90. */
    const val MIN_FRAME_MS = 9.5
    /** With the map left alone this long, ms, frames come at half the pace: the drift looks the same and the battery lasts. */
    const val REST_AFTER_MS = 20_000.0
    const val REST_FRAME_MS = 28.0
    /** How often the map is asked which pins it draws, ms, besides when it comes to rest. */
    const val PINS_EVERY_MS = 1_000.0
    /** Frames usually further apart than this, ms, are too slow; a phone saving its battery shows 30 a second at best. */
    const val TIRED_MS = 37.0
  }
}
