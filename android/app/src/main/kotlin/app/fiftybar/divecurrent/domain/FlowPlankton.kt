package app.fiftybar.divecurrent.domain

import java.util.concurrent.Executor
import java.util.concurrent.FutureTask
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sinh
import kotlin.math.sqrt

/**
 * The map's current flow as a sea full of glowing plankton (lib/flow-plankton.ts and drawSea in lib/flow-layer.ts):
 * thousands of motes carried by the forecast's own field at its own pace. This file says where each mote is and how
 * brightly it glows; ui/map/PlanktonGl.kt draws them. Sizes are dp, where the web's are CSS pixels.
 */

/** A box in dp of the map at its zoom, counted from a fixed corner near the view. */
data class DpBox(val left: Double, val top: Double, val right: Double, val bottom: Double)

/** The part of the map on screen, in dp from the same corner. */
data class DpView(val left: Double, val top: Double, val width: Double, val height: Double)

/** The view's water, sampled every [cell] dp. */
class WaterGrid(
  val left: Double,
  val top: Double,
  val cell: Double,
  val columns: Int,
  val rows: Int,
  /** The box the forecast covers: past it there is no water to draw, and the plankton thins out toward its sides. */
  val known: DpBox,
) {
  /** Dp a second on screen, and the water's own speed in knots; meaningless where [wet] is 0. */
  val vx = FloatArray(columns * rows)
  val vy = FloatArray(columns * rows)
  val knots = FloatArray(columns * rows)
  val wet = ByteArray(columns * rows)
  /** Reef or land between a sample and the next one, though both are water: [SHUT_RIGHT], [SHUT_BELOW] or both. */
  val shut = ByteArray(columns * rows)
  /** The share of the grid that is water. */
  var share = 0.0

  /** The water at a point into [out]: dp a second right and down, and knots; false on land and off the grid. */
  fun waterAt(x: Double, y: Double, out: DoubleArray): Boolean {
    val gx = (x - left) / cell
    val gy = (y - top) / cell
    if (!(gx >= 0 && gy >= 0 && gx < columns && gy < rows)) return false
    if (wet[gy.toInt() * columns + gx.toInt()].toInt() == 0) return false
    val column = max(0, min(columns - 2, floor(gx - 0.5).toInt()))
    val row = max(0, min(rows - 2, floor(gy - 0.5).toInt()))
    val fx = max(0.0, min(1.0, gx - 0.5 - column))
    val fy = max(0.0, min(1.0, gy - 0.5 - row))
    val at = row * columns + column
    // Land has no say, so it never slows the water beside it.
    var a = (1 - fx) * (1 - fy) * wet[at]
    var b = fx * (1 - fy) * wet[at + 1]
    var c = (1 - fx) * fy * wet[at + columns]
    var d = fx * fy * wet[at + columns + 1]
    if (shut[at].toInt() != 0 || shut[at + 1].toInt() != 0 || shut[at + columns].toInt() != 0) {
      // Nor has the water behind a reef.
      val own = gy.toInt() * columns + gx.toInt()
      if (!joined(own, at)) a = 0.0
      if (!joined(own, at + 1)) b = 0.0
      if (!joined(own, at + columns)) c = 0.0
      if (!joined(own, at + columns + 1)) d = 0.0
    }
    val sum = a + b + c + d
    if (!(sum > 0)) return false
    out[0] = (a * vx[at] + b * vx[at + 1] + c * vx[at + columns] + d * vx[at + columns + 1]) / sum
    out[1] = (a * vy[at] + b * vy[at + 1] + c * vy[at + columns] + d * vy[at + columns + 1]) / sum
    out[2] = (a * knots[at] + b * knots[at + 1] + c * knots[at + columns] + d * knots[at + columns + 1]) / sum
    return true
  }

  /** Whether water leads from one sample to another beside or cornering it (lib/flow-plankton.ts joined). */
  private fun joined(from: Int, to: Int): Boolean {
    if (wet[to].toInt() == 0) return false
    if (from == to) return true
    val columnFrom = from % columns
    val columnTo = to % columns
    val rowFrom = from / columns
    val rowTo = to / columns
    fun across(row: Int) = shut[row * columns + min(columnFrom, columnTo)].toInt() and SHUT_RIGHT == 0
    fun down(column: Int) = shut[min(rowFrom, rowTo) * columns + column].toInt() and SHUT_BELOW == 0
    if (rowFrom == rowTo) return across(rowFrom)
    if (columnFrom == columnTo) return down(columnFrom)
    return (wet[rowFrom * columns + columnTo].toInt() == 1 && across(rowFrom) && down(columnTo)) ||
      (wet[rowTo * columns + columnFrom].toInt() == 1 && down(columnFrom) && across(rowTo))
  }

  private fun sampleAt(x: Double, y: Double): Int {
    val column = floor((x - left) / cell).toInt()
    val row = floor((y - top) / cell).toInt()
    return if (column >= 0 && row >= 0 && column < columns && row < rows) row * columns + column else -1
  }

  /** Whether a mote can go straight from one point to another: water all the way, no reef between (lib/flow-plankton.ts wayOpen). */
  fun wayOpen(x: Double, y: Double, nextX: Double, nextY: Double): Boolean {
    val steps = max(1, ceil(max(abs(nextX - x), abs(nextY - y)) / cell).toInt())
    var from = sampleAt(x, y)
    for (step in 1..steps) {
      val to = sampleAt(x + (nextX - x) * step / steps, y + (nextY - y) * step / steps)
      if (to < 0 || wet[to].toInt() == 0) return false
      if (from >= 0 && from != to && !joined(from, to)) return false
      from = to
    }
    return true
  }

  companion object {
    /** [shut]: no way straight to the sample on the right, and to the one below. */
    const val SHUT_RIGHT = 1
    const val SHUT_BELOW = 2
  }
}

/** Where a view's dp lie on the map: the whole world is [scale] dp wide, and the anchor corner is [x], [y] dp into it. */
data class MapAnchor(val scale: Double, val x: Double, val y: Double) {
  fun lat(dpY: Double): Double = Math.toDegrees(atan(sinh(PI * (1 - 2 * (dpY + y) / scale))))

  fun lon(dpX: Double): Double = (dpX + x) / scale * 360 - 180

  fun dpX(lon: Double): Double = scale * (lon + 180) / 360 - x

  fun dpY(lat: Double): Double = worldY(lat, scale) - y

  companion object {
    fun worldY(lat: Double, scale: Double): Double = scale * (0.5 - FlowDraw.mercatorY(lat) / (2 * PI))
  }
}

/** Samples [rasters] over a box (gridInParts; the web does it a few rows a frame, the app on a thread of its own). */
class WaterSampler(private val rasters: List<FlowRaster>, left: Double, top: Double, width: Double, height: Double, private val anchor: MapAnchor) {
  private val grid: WaterGrid

  init {
    val cell = max(CELL_DP, sqrt(width * height / MOST_CELLS))
    grid = WaterGrid(left, top, cell, max(2, ceil(width / cell).toInt()), max(2, ceil(height / cell).toInt()), knownBox())
  }

  private fun knownBox(): DpBox {
    var box = DpBox(Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY, Double.NEGATIVE_INFINITY)
    for (raster in rasters) {
      box =
        DpBox(
          left = min(box.left, anchor.dpX(raster.west)),
          top = min(box.top, anchor.dpY(raster.south + raster.rows * raster.stepLat)),
          right = max(box.right, anchor.dpX(raster.west + raster.columns * raster.stepLon)),
          bottom = max(box.bottom, anchor.dpY(raster.south)),
        )
    }
    return box
  }

  fun sample(): WaterGrid {
    val velocity = DoubleArray(2)
    var wet = 0
    val drawn = IntArray(grid.columns * grid.rows) { -1 }
    for (row in 0 until grid.rows) {
      val lat = anchor.lat(grid.top + (row + 0.5) * grid.cell)
      for (column in 0 until grid.columns) {
        val lon = anchor.lon(grid.left + (column + 0.5) * grid.cell)
        val at = FlowPlankton.rasterAt(rasters, lat, lon)
        if (at < 0 || !FlowField.velocityAt(rasters[at], lat, lon, velocity)) continue
        val into = row * grid.columns + column
        val speed = hypot(velocity[0], velocity[1])
        val pace = FlowDraw.DP_PER_KNOT * FlowField.screenFactor(speed)
        grid.vx[into] = (velocity[0] * pace).toFloat()
        grid.vy[into] = (-velocity[1] * pace).toFloat()
        grid.knots[into] = speed.toFloat()
        grid.wet[into] = 1
        wet += 1
        drawn[into] = at
        if (column > 0 && drawn[into - 1] >= 0 && between(drawn[into - 1], lat, anchor.lon(grid.left + (column - 0.5) * grid.cell), at, lat, lon)) {
          grid.shut[into - 1] = (grid.shut[into - 1].toInt() or WaterGrid.SHUT_RIGHT).toByte()
        }
        if (row > 0 && drawn[into - grid.columns] >= 0 && between(drawn[into - grid.columns], anchor.lat(grid.top + (row - 0.5) * grid.cell), lon, at, lat, lon)) {
          grid.shut[into - grid.columns] = (grid.shut[into - grid.columns].toInt() or WaterGrid.SHUT_BELOW).toByte()
        }
      }
    }
    grid.share = wet.toDouble() / (grid.rows * grid.columns)
    return grid
  }

  /** Whether reef or land lies between two samples, by the raster each is read from. */
  private fun between(a: Int, latA: Double, lonA: Double, b: Int, latB: Double, lonB: Double): Boolean {
    fun by(at: Int): Boolean {
      val raster = rasters[at]
      if (max(abs(latB - latA) / raster.stepLat, abs(lonB - lonA) / raster.stepLon) > SHUT_CELLS) return false
      return FlowField.shoreBetween(raster, latA, lonA, latB, lonB, ownOnly = true)
    }
    return by(a) || (b != a && by(b))
  }

  private companion object {
    /** Samples farther apart than this many of a raster's cells are not searched between: whole reefs fall through there. */
    const val SHUT_CELLS = 2
    /** Dp between samples of the water. */
    const val CELL_DP = 4.0
    /** The most samples. */
    const val MOST_CELLS = 60_000
  }
}

/** Numbers from 0 to 1. */
fun interface Chance {
  fun next(): Double
}

/** How brightly the water lights its plankton at a speed in knots, 0 to 1. */
fun interface Stirred {
  fun at(knots: Double): Double
}

object FlowPlankton {
  /** How brightly the water lights its plankton at a speed in knots, 0 to 1: never less for more (lib/flow-layer.ts stirred). */
  fun stirred(knots: Double): Double = min(1.0, 0.34 + 0.66 * (max(0.0, knots) / 2.2).pow(0.65))

  /** Chance that falls the same way every time, for a still picture that is the same each time it is drawn. */
  fun sameChance(): Chance {
    var state = 7L
    return Chance {
      state = state * 48271 % 2147483647
      state / 2147483647.0
    }
  }

  /** The raster that draws the water at a point, by its place in the list; -1 on land and where there is none (lib/flow-raster.ts rasterAt). */
  fun rasterAt(rasters: List<FlowRaster>, lat: Double, lon: Double): Int {
    for (at in rasters.indices) {
      val raster = rasters[at]
      val cell = FlowField.cellAt(raster, lat, lon)
      if (cell < 0 || FlowField.landAt(raster, lat, lon)) continue
      // The open sea only where no atoll's raster is: over an atoll that one decides (an island there is land).
      if (raster.regional) {
        if (FlowField.coveredByAtoll(rasters, lat, lon)) return -1
        return at
      }
      // Over a neighbour's reef, lagoon or island, that neighbour's raster decides.
      if (FlowField.otherAtollSaysNotSea(rasters, at, lat, lon)) continue
      // On the sea where two atolls' margins overlap, the nearer atoll's raster.
      val nearer = if (raster.kind[cell] == FlowField.KIND_SEA) FlowField.nearerAtollSea(rasters, at, lat, lon, 0.0) else -1
      return if (nearer >= 0) nearer else at
    }
    return -1
  }

  /**
   * The eddies water carries (lib/flow-raster.ts EDDIES): a few slow waves of swirl, each with its direction, length and
   * turn in time. What they add never piles water up and averages to nothing, so the water still heads where the
   * forecast says.
   */
  private class Eddy(angle: Double, length: Double, val turn: Double, val phase: Double, val share: Double) {
    val east = cos(angle) * 2 * PI / length
    val north = sin(angle) * 2 * PI / length
    val size = hypot(east, north)
  }

  private val EDDIES =
    arrayOf(Eddy(0.4, 8.2, 0.55, 0.3, 0.34), Eddy(1.9, 6.1, -0.7, 2.1, 0.28), Eddy(3.3, 4.7, 0.9, 4.4, 0.22), Eddy(5.2, 3.3, -1.2, 1.2, 0.16))

  /** The most the eddies turn the water aside, as a share of its own speed: mild water wanders, a strong jet holds its line. */
  private const val EDDY_SHARE = 0.75
  private const val EDDY_CALM_KNOTS = 2.5

  /** What [eddyAt]'s push is multiplied by where the water runs at [speed] knots, for the pace things go on screen. */
  fun eddyStrength(speed: Double): Double = speed * FlowField.screenFactor(speed) * EDDY_SHARE / (1 + speed / EDDY_CALM_KNOTS)

  /** The eddies' push at a point (in knot-seconds) and time into [out], east and north, each within about -1 to 1. */
  fun eddyAt(x: Double, y: Double, seconds: Double, out: DoubleArray) {
    var east = 0.0
    var north = 0.0
    for (wave in EDDIES) {
      val push = wave.share * cos(wave.east * x + wave.north * y + wave.turn * seconds + wave.phase) / wave.size
      east -= push * wave.north
      north += push * wave.east
    }
    out[0] = east
    out[1] = north
  }

  internal fun smooth(t: Double) = t * t * (3 - 2 * t)

  private fun corner(cx: Int, cy: Int, t: Int): Double {
    var h = cx * 374761393 + cy * 668265263 + t * 1274126177
    h = (h xor (h ushr 13)) * 1103515245
    return ((h xor (h ushr 16)).toLong() and 0xffffffffL) / 4294967296.0
  }

  /** A smooth unevenness over the sea, 0 to 1, the same for the same place and moment. */
  private fun cloud(x: Double, y: Double, t: Int): Double {
    val cx = floor(x).toInt()
    val cy = floor(y).toInt()
    val fx = smooth(x - cx)
    val fy = smooth(y - cy)
    return (corner(cx, cy, t) * (1 - fx) + corner(cx + 1, cy, t) * fx) * (1 - fy) + (corner(cx, cy + 1, t) * (1 - fx) + corner(cx + 1, cy + 1, t) * fx) * fy
  }

  /** Threads are drawn out this far either way along the current, in steps this long, dp. */
  private const val THREAD_STEPS = 5
  private const val THREAD_STEP_DP = 9.0

  /**
   * How thick the plankton is where a mote is born, 0 to 1. The current combs it into long fine threads with clear water
   * between: an uneven sea, evened out along the way the water runs but not across it.
   */
  fun plenty(grid: WaterGrid, x: Double, y: Double, seconds: Double): Double {
    val beat = seconds / 7
    val from = floor(beat).toInt()
    val turn = smooth(beat - from)
    var sum = 0.0
    var met = 0
    for (way in intArrayOf(1, -1)) {
      var px = x
      var py = y
      var step = if (way > 0) 0 else 1
      while (step <= THREAD_STEPS) {
        val column = floor((px - grid.left) / grid.cell).toInt()
        val row = floor((py - grid.top) / grid.cell).toInt()
        if (column < 0 || row < 0 || column >= grid.columns || row >= grid.rows) break
        val at = row * grid.columns + column
        if (grid.wet[at].toInt() == 0) break
        sum += cloud(px / 15, py / 15, from) * (1 - turn) + cloud(px / 15, py / 15, from + 1) * turn
        met += 1
        val vx = grid.vx[at].toDouble()
        val vy = grid.vy[at].toDouble()
        val pace = hypot(vx, vy)
        if (pace < 0.01) break
        px += way * THREAD_STEP_DP * vx / pace
        py += way * THREAD_STEP_DP * vy / pace
        step += 1
      }
    }
    val thread = if (met > 0) sum / met else 0.0
    val patch = cloud(x / 120 + 3.7, y / 120 + 9.2, from) * (1 - turn) + cloud(x / 120 + 3.7, y / 120 + 9.2, from + 1) * turn
    return smooth(max(0.0, min(1.0, (thread + 0.22 * (patch - 0.5) - 0.44) / 0.2)))
  }
}

/** The motes of one view: where each is, and what the graphics chip is told of it (lib/flow-plankton.ts Motes). */
class Motes(
  val count: Int,
  private val random: Chance = Chance { java.util.concurrent.ThreadLocalRandom.current().nextDouble() },
  private val stirred: Stirred = Stirred(FlowPlankton::stirred),
) {
  /** [NUMBERS] for each mote: x, y, right, down (dp a second), light, width, knots, its own number, its path's bend. */
  val numbers = FloatArray(count * NUMBERS)
  private val x = DoubleArray(count)
  private val y = DoubleArray(count)
  private val age = FloatArray(count)
  private val life = FloatArray(count)
  /** The light and width a mote was born with. */
  private val light = FloatArray(count)
  private val wide = FloatArray(count)
  private val water = DoubleArray(3)
  private val push = DoubleArray(2)
  /** How many of them there should be; the rest go out and wait. */
  var wanted = count
  private var clock = 0.0
  private var beat = 0
  /** How brightly each mote's water stirs it, from when that water was last read. */
  private val glow = FloatArray(count)
  /** How much of its light a mote keeps in a crowd, and how many are in each square of the view. */
  private val keeps = FloatArray(count) { 1f }
  private var crowd = IntArray(0)
  private var crowdColumns = 0
  private var crowdRows = 0

  init {
    for (index in 0 until count) {
      numbers[index * NUMBERS + 7] = random.next().toFloat()
      // Few are big and bright and most are dust, as with stars.
      val rank = random.next()
      light[index] = (if (rank > 0.99) 1.7 + random.next() else if (rank > 0.85) 0.8 + 0.5 * random.next() else 0.22 + 0.42 * random.next()).toFloat()
      wide[index] = (if (rank > 0.99) 0.95 + 0.25 * random.next() else if (rank > 0.85) 0.66 + 0.16 * random.next() else 0.4 + 0.2 * random.next()).toFloat()
    }
  }

  /** Puts every mote somewhere new, in the middle of its life, so the sea is full from the first frame. */
  fun fill(grid: WaterGrid, view: DpView) {
    for (index in 0 until count) {
      bear(index, grid, view)
      age[index] = (random.next() * life[index]).toFloat()
    }
  }

  private fun bear(index: Int, grid: WaterGrid, view: DpView) {
    age[index] = 0f
    life[index] = (LIFE_S + random.next() * LIFE_MORE_S).toFloat()
    var attempt = 0
    while (attempt < 5 && index < wanted) {
      val px = view.left - EDGE_DP + random.next() * (view.width + 2 * EDGE_DP)
      val py = view.top - EDGE_DP + random.next() * (view.height + 2 * EDGE_DP)
      if (settle(index, px, py, grid)) return
      attempt += 1
    }
    // No room found: it waits unseen and tries again soon.
    life[index] = 0.15f
    numbers[index * NUMBERS + 4] = 0f
    x[index] = Double.NaN
  }

  /** Puts a mote at a point if there is water there and the plankton is thick enough for it. */
  private fun settle(index: Int, px: Double, py: Double, grid: WaterGrid): Boolean {
    if (!grid.waterAt(px, py, water)) return false
    // More of it glows the harder the water is stirred, and a jet leaves less clear water between its threads.
    val stir = stirred.at(water[2])
    val loose = 0.05 + 0.17 * stir * stir * stir
    if (random.next() > (loose + (1 - loose) * FlowPlankton.plenty(grid, px, py, clock)) * stir) return false
    x[index] = px
    y[index] = py
    keeps[index] = 1f
    read(index, px, py, 0.0)
    return true
  }

  /** Reads the water a mote is in, [water] holding it already, with its eddies; [since] seconds after the last reading, 0 at the first. */
  private fun read(index: Int, px: Double, py: Double, since: Double) {
    val into = index * NUMBERS
    FlowPlankton.eddyAt(px / FlowDraw.DP_PER_KNOT, -py / FlowDraw.DP_PER_KNOT, clock, push)
    val swirl = FlowPlankton.eddyStrength(water[2]) * FlowDraw.DP_PER_KNOT
    val vx = water[0] + push[0] * swirl
    val vy = water[1] - push[1] * swirl
    if (since > 0) {
      // How sharply its path turns, one over dp: the turn of its heading over the way it went.
      val pace = hypot(vx, vy)
      val bend = if (pace > 4) (numbers[into + 2] * vy - numbers[into + 3] * vx) / (pace * pace * pace * since) else 0.0
      numbers[into + 8] = (numbers[into + 8] + (bend - numbers[into + 8]) * FOLLOW).toFloat()
    } else numbers[into + 8] = 0f
    numbers[into + 2] = vx.toFloat()
    numbers[into + 3] = vy.toFloat()
    numbers[into + 6] = water[2].toFloat()
    glow[index] = (1.25 * stirred.at(water[2]).pow(1.6)).toFloat()
  }

  private fun square(px: Double, py: Double, view: DpView): Int {
    if (px.isNaN()) return -1
    val across = floor((px - view.left) / CROWD_DP).toInt()
    val down = floor((py - view.top) / CROWD_DP).toInt()
    return if (across >= 0 && down >= 0 && across < crowdColumns && down < crowdRows) down * crowdColumns + across else -1
  }

  private fun wrap(value: Double, end: Double, length: Double) = end - (((end - value) % length) + length) % length

  /** Moves every mote [seconds] on with the water, and writes what the graphics chip is told, places counted from the view's corner. */
  fun step(seconds: Double, grid: WaterGrid, view: DpView) {
    clock += seconds
    beat += 1
    crowdColumns = ceil(view.width / CROWD_DP).toInt() + 1
    crowdRows = ceil(view.height / CROWD_DP).toInt() + 1
    if (crowd.size != crowdColumns * crowdRows) crowd = IntArray(crowdColumns * crowdRows) else crowd.fill(0)
    for (index in 0 until count) {
      val at = square(x[index], y[index], view)
      if (at >= 0) crowd[at] += 1
    }
    val right = view.left + view.width + EDGE_DP
    val bottom = view.top + view.height + EDGE_DP
    val across = view.width + 2 * EDGE_DP
    val down = view.height + 2 * EDGE_DP
    val known = grid.known
    for (index in 0 until count) {
      val into = index * NUMBERS
      age[index] = (age[index] + seconds).toFloat()
      if (age[index] >= life[index]) bear(index, grid, view)
      var px = x[index]
      var py = y[index]
      if (px.isNaN()) continue
      if (index >= wanted) life[index] = min(life[index].toDouble(), age[index] + VANISH_S).toFloat()
      if (px < right - across || px > right || py < bottom - down || py > bottom) {
        // Out of the view: one comes in over the other side, where a drag has opened new water.
        age[index] = 0f
        if (!settle(index, wrap(px, right, across), wrap(py, bottom, down), grid)) bear(index, grid, view)
        px = x[index]
        py = y[index]
        if (px.isNaN()) continue
      }
      // Half of them read their water each frame: it changes little over a dp or two, and the reading is most of the work.
      if (seconds > 0 && (index + beat) % 2 == 0 && grid.waterAt(px, py, water)) {
        read(index, px, py, seconds * 2)
        val at = square(px, py, view)
        val met = if (at >= 0) crowd[at] else 0
        keeps[index] = (keeps[index] + ((if (met > CROWD) CROWD.toDouble() / met else 1.0) - keeps[index]) * FOLLOW).toFloat()
      }
      val nextX = px + numbers[into + 2] * seconds
      val nextY = py + numbers[into + 3] * seconds
      if (grid.wayOpen(px, py, nextX, nextY)) {
        px = nextX
        py = nextY
        x[index] = px
        y[index] = py
      } else {
        // Up against a reef it goes out where it is.
        life[index] = min(life[index].toDouble(), age[index] + VANISH_S).toFloat()
      }
      val seen = max(0.0, min(1.0, min(age[index] / APPEAR_S, (life[index] - age[index]) / VANISH_S)))
      val inside = max(0.0, min(1.0, min(min(px - known.left, known.right - px), min(py - known.top, known.bottom - py)) / THIN_DP))
      numbers[into] = (px - view.left).toFloat()
      numbers[into + 1] = (py - view.top).toFloat()
      numbers[into + 4] = (light[index] * FlowPlankton.smooth(seen) * FlowPlankton.smooth(inside) * glow[index] * keeps[index]).toFloat()
      numbers[into + 5] = wide[index]
    }
  }

  companion object {
    const val NUMBERS = 9
    /** A mote lives this long, seconds, and comes and goes over these. */
    private const val LIFE_S = 3.2
    private const val LIFE_MORE_S = 4.2
    private const val APPEAR_S = 0.7
    private const val VANISH_S = 1.1
    /** Over this many dp it thins out toward the end of what the forecast covers. */
    private const val THIN_DP = 90.0
    /** Motes are kept this far past the view, dp, so they come in over its edge rather than appear at it. */
    private const val EDGE_DP = 24.0
    /** Where the water runs together more motes than this meet in a square this wide, dp: each is then fainter, or they draw a line. */
    private const val CROWD = 6
    private const val CROWD_DP = 8.0
    /** A mote's bend and crowding follow the water's this quickly, a share a reading. */
    private const val FOLLOW = 0.2
  }
}

/** The graphics chip's side of [PlanktonSea]: ui/map/PlanktonGl.kt, or a fake in the tests. */
interface PlanktonSurface {
  /**
   * Draws the motes over a view this big in dp, [seconds] after the last, the view moved [dx], [dy] dp since. False when
   * the graphics chip has no room for it.
   */
  fun draw(motes: Motes, width: Double, height: Double, seconds: Double, dx: Double, dy: Double): Boolean

  /** Adds the motes' glow to the water and draws nothing: a new flow is run a while like this, so it comes in whole. */
  fun soak(motes: Motes, width: Double, height: Double, seconds: Double)

  /** Wipes the glow in the water. */
  fun clear()
}

/** Where the map stands: the world is [scale] dp wide and the view's corner is [x], [y] dp into it. */
data class MapPlace(val scale: Double, val x: Double, val y: Double, val width: Double, val height: Double) {
  /** Whether both are at one zoom, to the last digits the map's projection gives. */
  fun sameZoom(other: MapPlace) = sameScale(other.scale)

  fun sameScale(otherScale: Double) = abs(scale / otherScale - 1) < 1e-6
}

/**
 * The plankton over a moving map (drawSea in lib/flow-layer.ts): samples the water round the view, runs a new flow
 * ahead out of sight so it comes in with its glow, and keeps the motes on the water while the map is dragged. The water
 * is sampled on [sampling], which takes longer than a frame may; everything else happens on the caller's thread.
 */
class PlanktonSea(private val surface: PlanktonSurface, private val sampling: Executor) {
  /** Whether the flow is on screen; until then it is made out of sight. */
  var shown = false
    private set
  /** The device cannot keep up: half the motes. */
  var coarse = false
  private var rasters: List<FlowRaster> = emptyList()
  /** The rasters changed since the water was sampled. */
  private var stale = true
  private var anchor: MapAnchor? = null
  private var grid: WaterGrid? = null
  private var making: FutureTask<WaterGrid>? = null
  private var motes: Motes? = null
  private var lastView: DpView? = null
  private var soaking = -1
  /** The graphics chip had no room for it: the plain drawing takes over. */
  var full = false
    private set

  fun setRasters(next: List<FlowRaster>) {
    if (next.size == rasters.size && next.indices.all { next[it] === rasters[it] }) return
    rasters = next
    stale = true
    dropMaking()
  }

  private fun dropMaking() {
    making?.cancel(false)
    making = null
  }

  /** The flow goes: the next one is run ahead out of sight before [draw] shows it. */
  fun leave() {
    shown = false
    soaking = -1
  }

  /** Lets the rasters go, and what was made of them; [setRasters] starts it again. */
  fun forget() {
    leave()
    dropMaking()
    rasters = emptyList()
    stale = true
    anchor = null
    grid = null
    motes = null
    lastView = null
  }

  /** The map came to rest: a jump elsewhere starts the flow again there; a drag keeps the flow it has. */
  fun settled(place: MapPlace) {
    val from = anchor ?: return
    val water = grid ?: return
    val left = place.x - from.x - water.left
    val top = place.y - from.y - water.top
    val across = max(0.0, min(left + place.width, water.columns * water.cell) - max(left, 0.0))
    val down = max(0.0, min(top + place.height, water.rows * water.cell) - max(top, 0.0))
    if (!place.sameScale(from.scale) || across * down < place.width * place.height * KEPT_SHARE) leave()
  }

  /**
   * Moves the motes [seconds] on and draws them; false while the water is still being sampled and there is nothing to
   * show. [still]: all of it now, as one picture that is the same each time.
   */
  fun draw(place: MapPlace, seconds: Double, still: Boolean = false): Boolean {
    var from = anchor
    if (from == null || !place.sameScale(from.scale) || abs(place.x - from.x) + abs(place.y - from.y) > ANCHOR_REACH_DP) {
      from = MapAnchor(place.scale, floor(place.x + 0.5), floor(place.y + 0.5))
      anchor = from
      grid = null
      dropMaking()
      leave()
    }
    val view = DpView(place.x - from.x, place.y - from.y, place.width, place.height)
    val wide = view.width * GRID_MARGIN
    val high = view.height * GRID_MARGIN
    // Sampled anew in good time: when a drag has used up half the margin.
    val near =
      grid?.let {
        view.left - wide / 2 < it.left ||
          view.top - high / 2 < it.top ||
          view.left + view.width + wide / 2 > it.left + it.columns * it.cell ||
          view.top + view.height + high / 2 > it.top + it.rows * it.cell
      } ?: true
    if ((stale || near) && making == null) {
      stale = false
      val sampler = WaterSampler(rasters, view.left - wide, view.top - high, view.width + 2 * wide, view.height + 2 * high, from)
      making = FutureTask(sampler::sample).also { sampling.execute(it) }
    }
    making?.let { task ->
      if (still || task.isDone) {
        grid = task.get()
        making = null
        // A flow still on its way in starts over on the new water.
        if (!shown) soaking = -1
      } else if (!shown) return false
    }
    val water = grid ?: return false
    val count = min(MAX_MOTES.toDouble(), view.width * view.height / AREA_PER_MOTE).roundToInt()
    var flock = motes
    if (still || flock == null || abs(flock.count - count) > count * COUNT_SLACK) {
      flock = if (still) Motes(count, FlowPlankton.sameChance()) else Motes(count)
      motes = flock
      leave()
    }
    // Fewer where the view is mostly land. The flow goes on: those too many go out, those missing come in.
    flock.wanted = (flock.count * min(1.0, water.share + 0.1) * (if (coarse) 0.5 else 1.0)).roundToInt()
    if (!shown) {
      if (soaking < 0) {
        surface.clear()
        flock.fill(water, view)
        lastView = null
        soaking = SOAK_STEPS
      }
      var steps = 0
      while ((still || steps < SOAK_A_FRAME) && soaking > 0) {
        flock.step(SOAK_STEP_S, water, view)
        surface.soak(flock, view.width, view.height, SOAK_STEP_S)
        steps += 1
        soaking -= 1
      }
      if (soaking > 0) return false
    }
    flock.step(seconds, water, view)
    val before = lastView
    if (!surface.draw(flock, view.width, view.height, seconds, if (before == null) 0.0 else view.left - before.left, if (before == null) 0.0 else view.top - before.top)) {
      full = true
      leave()
      return false
    }
    lastView = view
    shown = true
    return true
  }

  companion object {
    /** A mote to this many dp² of the view, and at most this many (the web's for phones). */
    private const val AREA_PER_MOTE = 38
    const val MAX_MOTES = 6_500
    /** The motes stay as they are while the number the view wants is within this share of them. */
    private const val COUNT_SLACK = 0.2
    /** The water is sampled this far past the view, as a share of it, so a drag stays on it. */
    private const val GRID_MARGIN = 0.25
    /** A new flow runs this many steps this long, seconds, out of sight, a few a frame, so it comes in whole with its glow. */
    private const val SOAK_STEPS = 12
    const val SOAK_STEP_S = 0.2
    private const val SOAK_A_FRAME = 3
    /** The map's dp are counted from a corner this near the view: far off, a phone's shader runs out of digits. */
    private const val ANCHOR_REACH_DP = 50_000.0
    /** A move that leaves fewer than this share of the view on sampled water starts the flow again there. */
    private const val KEPT_SHARE = 0.4
  }
}
