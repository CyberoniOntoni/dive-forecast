package app.fiftybar.divecurrent.ui.map

import android.graphics.Paint
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.platform.LocalDensity
import app.fiftybar.divecurrent.domain.FlowDraw
import app.fiftybar.divecurrent.domain.FlowField
import app.fiftybar.divecurrent.domain.FlowParticles
import app.fiftybar.divecurrent.domain.FlowRaster
import app.fiftybar.divecurrent.domain.FlowScreen
import app.fiftybar.divecurrent.domain.FlowView
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import org.maplibre.android.maps.MapLibreMap

/**
 * One stroke's segments for a frame, x0 y0 x1 y1 each, drawn with one Canvas.drawLines: the GPU draws a batch of
 * lines directly, where a Path that changes every frame is filled again on the CPU each time.
 */
internal class FlowLines {
  var points = FloatArray(256)
  /** Floats used, four per segment. */
  var size = 0

  fun clear() {
    size = 0
  }

  fun add(x0: Float, y0: Float, x1: Float, y1: Float) {
    if (size + 4 > points.size) points = points.copyOf(points.size * 2)
    points[size] = x0
    points[size + 1] = y0
    points[size + 2] = x1
    points[size + 3] = y1
    size += 4
  }
}

/** What the overlay keeps between frames: the particles and the strokes it fills each frame. */
private class FlowFrame {
  var particles: FlowParticles? = null
  var last = 0L
  var sinceTrail = 0.0
  val lines = FlowDraw.CLASSES.map { Array(FlowDraw.FADE_STEPS) { FlowLines() } }
  val paints =
    FlowDraw.CLASSES.map {
      Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        // Butt ends: drawLines draws each segment on its own, and round ends would overlap at every trail point and
        // show as brighter beads along the line. At 1 to 2 dp the joins need nothing more.
        strokeCap = Paint.Cap.BUTT
      }
    }
  val velocity = DoubleArray(2)
  /** The zoom of the last frame drawn; NaN before the first. */
  var zoom = Double.NaN
  /** A still line's points on screen, x then y. */
  val line = FloatArray(2 * (STILL_STEPS + 1))
}

/** Steps a still streamline is traced for, each 0.05 s of animation (the web's 20). */
private const val STILL_STEPS = 20

/**
 * The current flow drawn plainly, for a phone that cannot draw the plankton (PlanktonView.kt) or not fast enough: each particle drifts through [rasters] with a fading trail, fast
 * through the channels and along the walls, slow in the lagoon. Positions are lat/lon and are put on screen every
 * frame from the map's camera, so they stay on the water while the map moves. With [still] (the phone's animations
 * off) it draws still streamlines instead, redrawn as the map moves. Draws nothing below the layer's zoom.
 */
@Composable
internal fun FlowOverlay(map: MapLibreMap, rasters: List<FlowRaster>, still: Boolean, modifier: Modifier = Modifier) {
  val density = LocalDensity.current.density
  val frame = remember { FlowFrame() }
  var tick by remember { mutableLongStateOf(0L) }
  LaunchedEffect(rasters) { frame.particles?.reset() }
  // As the web's at each move's end: the particles are placed afresh over the new view, so after a pan or a zoom out
  // they do not stay bunched where the old view was.
  DisposableEffect(map) {
    val settled = MapLibreMap.OnCameraIdleListener { frame.particles?.reset() }
    map.addOnCameraIdleListener(settled)
    onDispose { map.removeOnCameraIdleListener(settled) }
  }
  if (still) {
    // Nothing moves: a redraw whenever the camera does, so the lines stay on the water.
    DisposableEffect(map) {
      val moved = MapLibreMap.OnCameraMoveListener { tick += 1 }
      val idle = MapLibreMap.OnCameraIdleListener { tick += 1 }
      map.addOnCameraMoveListener(moved)
      map.addOnCameraIdleListener(idle)
      onDispose {
        map.removeOnCameraMoveListener(moved)
        map.removeOnCameraIdleListener(idle)
      }
    }
  } else {
    LaunchedEffect(map, rasters) {
      frame.last = 0L
      while (true) withFrameNanos { now -> tick = now }
    }
  }
  Canvas(modifier) {
    // Read so a new frame or camera move redraws.
    val now = tick
    val screen = screenOf(map) ?: return@Canvas
    val zoom = map.cameraPosition.zoom
    if (zoom < FlowDraw.MIN_ZOOM || rasters.isEmpty()) {
      // Nothing drawn: the first moving frame after this is not taken for a zoom under way.
      frame.zoom = Double.NaN
      return@Canvas
    }
    val view = viewOf(map)
    val widthDp = size.width / density
    val heightDp = size.height / density
    val degPerKnotSecond = FlowDraw.degPerKnotSecond(view, heightDp.toDouble())
    if (still) {
      frame.zoom = Double.NaN
      drawStill(frame, rasters, screen, view, degPerKnotSecond, density)
    } else drawMoving(frame, rasters, screen, view, degPerKnotSecond, density, now, zoom, widthDp.toDouble(), heightDp.toDouble())
  }
}

private fun viewOf(map: MapLibreMap): FlowView {
  val bounds = map.projection.visibleRegion.latLngBounds
  return FlowView(bounds.latitudeSouth, bounds.longitudeWest, bounds.latitudeNorth, bounds.longitudeEast)
}

/** The camera's lat/lon to screen mapping, from where two corners of the view fall on screen. */
private fun screenOf(map: MapLibreMap): FlowScreen? {
  val region = map.projection.visibleRegion
  val nw = region.farLeft ?: return null
  val se = region.nearRight ?: return null
  val a = map.projection.toScreenLocation(nw)
  val b = map.projection.toScreenLocation(se)
  return FlowScreen(nw.latitude, nw.longitude, a.x.toDouble(), a.y.toDouble(), se.latitude, se.longitude, b.x.toDouble(), b.y.toDouble())
}

private fun DrawScope.drawMoving(
  frame: FlowFrame,
  rasters: List<FlowRaster>,
  screen: FlowScreen,
  view: FlowView,
  degPerKnotSecond: Double,
  density: Float,
  now: Long,
  zoom: Double,
  widthDp: Double,
  heightDp: Double,
) {
  // While the zoom changes, nothing moves or draws (the web hides its canvas): trails laid down at the old scale would
  // streak across the map. The camera's idle places the particles again.
  val zooming = !frame.zoom.isNaN() && zoom != frame.zoom
  frame.zoom = zoom
  if (zooming) {
    frame.particles?.clearTrails()
    frame.last = 0L
    return
  }
  val seconds = if (frame.last == 0L || now <= frame.last) 0.0 else minOf(FlowDraw.MAX_STEP_S, (now - frame.last) / 1e9)
  frame.last = now
  val count = FlowDraw.particleCount(widthDp, heightDp)
  val flock = frame.particles?.takeIf { it.count == count } ?: FlowParticles(count, FlowDraw.TRAIL).also { frame.particles = it }
  frame.sinceTrail += seconds
  val record = frame.sinceTrail >= FlowDraw.TRAIL_EVERY_S
  if (record) frame.sinceTrail = 0.0
  flock.step(seconds, rasters, view, degPerKnotSecond, record)
  frame.lines.forEach { group -> group.forEach { it.clear() } }
  val trail = flock.trail
  for (index in 0 until flock.count) {
    val filled = flock.filled[index]
    val shown = flock.opacity(index)
    if (filled < 1 || shown <= 0) continue
    val group = frame.lines[FlowDraw.classOf(flock.speed[index].toDouble())]
    val head = flock.head[index]
    // Oldest first, ending at the particle itself.
    var x = 0f
    var y = 0f
    for (step in filled - 1 downTo -1) {
      val lat: Double
      val lon: Double
      if (step == -1) {
        lat = flock.lat[index]
        lon = flock.lon[index]
      } else {
        val at = index * trail + ((head - step + trail) % trail)
        lat = flock.trailLat[at]
        lon = flock.trailLon[at]
      }
      val nx = screen.x(lon)
      val ny = screen.y(lat)
      if (step < filled - 1) group[FlowDraw.fadeStep(step, filled, shown)].add(x, y, nx, ny)
      x = nx
      y = ny
    }
  }
  drawLines(frame, density, FlowDraw::fadeShare)
}

/**
 * Still streamlines from a grid of seeds, each traced a second of animation forward (the web's reduced motion), fading
 * in from the tail to the head as the web's gradient does: each line's segments go into the same fade steps as the
 * moving trails', so a frame is a few strokes, not one per line.
 */
private fun DrawScope.drawStill(frame: FlowFrame, rasters: List<FlowRaster>, screen: FlowScreen, view: FlowView, degPerKnotSecond: Double, density: Float) {
  val spacing = 26.0 * density
  val lonScale = 1 / cos((view.south + view.north) / 2 * PI / 180)
  val line = frame.line
  frame.lines.forEach { group -> group.forEach { it.clear() } }
  var gridY = spacing / 2
  while (gridY < size.height) {
    var gridX = spacing / 2
    while (gridX < size.width) {
      // Seeds jittered by a fixed hash of their place, so the lines do not stand in rows and do not jump on a redraw.
      val hash = kotlin.math.sin(gridX / density * 12.9898 + gridY / density * 78.233) * 43758.5453
      val jitter = hash - floor(hash)
      val sx = gridX + (jitter - 0.5) * spacing * 0.9
      val sy = gridY + ((jitter * 7.13) % 1 - 0.5) * spacing * 0.9
      gridX += spacing
      var lat = screen.lat(sy)
      var lon = screen.lon(sx)
      val raster =
        rasters.firstOrNull { item ->
          val cell = FlowField.cellAt(item, lat, lon)
          cell >= 0 && !FlowField.landAt(item, lat, lon)
        } ?: continue
      line[0] = screen.x(lon)
      line[1] = screen.y(lat)
      var points = 1
      var speed = 0.0
      for (step in 0 until STILL_STEPS) {
        if (!FlowField.velocityAt(raster, lat, lon, frame.velocity)) break
        speed = hypot(frame.velocity[0], frame.velocity[1])
        val onScreen = FlowField.screenFactor(speed)
        val nextLat = lat + frame.velocity[1] * onScreen * degPerKnotSecond * 0.05
        val nextLon = lon + frame.velocity[0] * onScreen * degPerKnotSecond * lonScale * 0.05
        if (FlowField.stopsBetween(raster, FlowField.cellAt(raster, lat, lon), FlowField.cellAt(raster, nextLat, nextLon)) || FlowField.shoreBetween(raster, lat, lon, nextLat, nextLon)) break
        lat = nextLat
        lon = nextLon
        line[2 * points] = screen.x(lon)
        line[2 * points + 1] = screen.y(lat)
        points += 1
      }
      if (points < 2) continue
      val group = frame.lines[FlowDraw.classOf(speed)]
      val segments = points - 1
      for (segment in 0 until segments) {
        group[FlowDraw.stillFadeStep(segment, segments)].add(line[2 * segment], line[2 * segment + 1], line[2 * segment + 2], line[2 * segment + 3])
      }
    }
    gridY += spacing
  }
  drawLines(frame, density, FlowDraw::stillFadeShare)
}

/** Strokes the frame's segments, one drawLines per speed class and fade step, [share] giving each step's brightness. */
private fun DrawScope.drawLines(frame: FlowFrame, density: Float, share: (Int) -> Float) {
  drawIntoCanvas { canvas ->
    FlowDraw.CLASSES.forEachIndexed { classIndex, style ->
      val paint = frame.paints[classIndex]
      paint.strokeWidth = style.widthDp * density
      frame.lines[classIndex].forEachIndexed { fade, lines ->
        if (lines.size == 0) return@forEachIndexed
        paint.color = argb(style.line, style.alpha * share(fade))
        canvas.nativeCanvas.drawLines(lines.points, 0, lines.size, paint)
      }
    }
  }
}

private fun argb(rgb: Int, alpha: Float): Int = ((alpha.coerceIn(0f, 1f) * 255).toInt() shl 24) or (rgb and 0xFFFFFF)
