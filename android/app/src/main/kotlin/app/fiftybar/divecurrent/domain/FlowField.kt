package app.fiftybar.divecurrent.domain

import app.fiftybar.divecurrent.data.api.ApiFlowAtoll
import app.fiftybar.divecurrent.data.api.ApiFlowBox
import app.fiftybar.divecurrent.data.api.ApiFlowLagoon
import app.fiftybar.divecurrent.data.api.ApiFlowOcean
import app.fiftybar.divecurrent.data.api.ApiFlowReef
import app.fiftybar.divecurrent.data.api.ApiFlowRim
import app.fiftybar.divecurrent.data.api.ApiFlowSea
import app.fiftybar.divecurrent.data.api.ApiFlowShapes
import java.util.Base64
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlinx.serialization.Serializable

/*
 * The map's "Current flow" field, ported from the web's lib/flow-raster.ts (and gatesOf from lib/flow-layer.ts) so the
 * app draws the same water: about 200 m cells over each atoll and a few km of sea round it, each with a velocity in
 * knots and what is there (open sea, lagoon, or land: an island or a reef top along the rim), plus a coarser raster for
 * the open sea between the atolls. The comments there explain the physics; this port keeps the same steps in the same
 * order, the arithmetic in doubles and the cells in floats as the web's typed arrays do, so FlowFieldTest can hold it to
 * the web's numbers (android/app/src/test/resources/flow-golden.json, written by scripts/flow-golden.ts). Change both
 * together.
 */

/** A ring of points, [lat] and [lon] side by side. */
class FlowRing(val lat: DoubleArray, val lon: DoubleArray) {
  val size: Int
    get() = lat.size

  companion object {
    fun of(points: List<List<Double>>): FlowRing {
      val usable = points.filter { it.size >= 2 }
      return FlowRing(DoubleArray(usable.size) { usable[it][0] }, DoubleArray(usable.size) { usable[it][1] })
    }

    /** A ring in the Atlas tiles' encoding (lib/atlas-overlays.ts encodeRing): x0, y0, dx, dy… in 1e-5 degrees, lon first. */
    fun decoded(flat: List<Long>): FlowRing {
      val count = flat.size / 2
      val lat = DoubleArray(count)
      val lon = DoubleArray(count)
      var x = 0L
      var y = 0L
      for (index in 0 until count) {
        x += flat[2 * index]
        y += flat[2 * index + 1]
        lat[index] = y / 1e5
        lon[index] = x / 1e5
      }
      return FlowRing(lat, lon)
    }
  }
}

/**
 * An outline, its islands, and its reef tops (each shape its outer ring then its pools); no reef tops: the outline is the
 * wall. [neighbours] are the other atolls that reach into the raster's sea margin.
 */
class FlowShapes(val outline: FlowRing, val islands: List<FlowRing>, val reefs: List<List<FlowRing>>, val neighbours: List<FlowNeighbour> = emptyList()) {
  companion object {
    fun of(api: ApiFlowShapes): FlowShapes =
      FlowShapes(
        FlowRing.of(api.outline),
        api.islands.map { FlowRing.of(it) },
        api.reefs.map { shape -> shape.map { FlowRing.decoded(it) } },
        api.neighbours.map { FlowNeighbour(it.wayId, FlowRing.of(it.outline)) },
      )
  }
}

/** Another atoll's outline. */
class FlowNeighbour(val wayId: String, val outline: FlowRing)

/**
 * What is outside an atoll this hour: the ocean's current, the openings of the atolls beside it, and their outlines, which
 * are walls. Only atolls in this hour's field: one left out has no raster to draw its water, so the sea runs over it.
 */
data class FlowBeside(
  val sea: ApiFlowSea? = null,
  val channels: List<FlowChannel> = emptyList(),
  val rim: List<ApiFlowRim> = emptyList(),
  val outlines: List<FlowRing> = emptyList(),
)

/** A site's forecast arrow on the map: where it is, where the water heads, and how fast (knots). */
data class FlowVector(val lat: Double, val lon: Double, val headingDeg: Double, val knots: Double)

/** A gate through the reef this hour: a reef gap or a catalog channel, its arrow and width (km). */
@Serializable
data class FlowChannel(
  val lat: Double,
  val lon: Double,
  val headingDeg: Double,
  val knots: Double,
  val widthKm: Double,
  /** A gap slowed for its width: its speed before that, knots, which says whether it runs at all. */
  val bandKnots: Double? = null,
  /** Its section, m², and whether it runs in, in a solved lagoon: [knots] is then the section's mean speed. */
  val areaM2: Double? = null,
  val inward: Boolean? = null,
  /** In a solved lagoon: how fast its core is drawn, where a report moved its forecast to another band. */
  val coreKnots: Double? = null,
) {
  val band: Double get() = bandKnots ?: knots

  /** As fast as it is drawn: a solved one's [knots] are its section's mean. */
  val drawn: Double get() = coreKnots ?: (band * (if (areaM2 != null) FlowBalance.SECTION_TO_CORE else 1.0))
}

/** Where particles are fed into a running channel's stream. */
@Serializable
data class FlowJet(val lat: Double, val lon: Double, val east: Double, val north: Double, val widthKm: Double)

class FlowRaster(
  val wayId: String,
  val south: Double,
  val west: Double,
  val north: Double,
  val east: Double,
  val stepLat: Double,
  val stepLon: Double,
  val rows: Int,
  val columns: Int,
  /** The open sea between the atolls: a particle on it moves to an atoll's raster where one covers it. */
  val regional: Boolean = false,
  /** False for the finer grid the walls are drawn on, which holds no water. */
  moving: Boolean = true,
) {
  /** Knots, row-major from the south-west cell. */
  val vEast = FloatArray(if (moving) rows * columns else 0)
  val vNorth = FloatArray(if (moving) rows * columns else 0)
  val kind = ByteArray(rows * columns)
  val gate = ByteArray(rows * columns)
  /** 1 where a cell is land because a neighbouring atoll is there ([FlowBeside.outlines]): that atoll's raster draws it. */
  var neighbour: ByteArray? = null
  /** 1 in the cells either side of the balanced water's crossings of this atoll's outline. */
  var mouth: ByteArray? = null
  /** 1 at and round the neighbours' openings, where the balanced water runs in and out of them. */
  var neighbourPass: ByteArray? = null
  /**
   * Where islands or reef tops cover part of a cell that is not land: its 4 × 4 sub-cells (~50 m) they cover or cut off,
   * bit (sub-row × 4 + sub-column) from the south-west (lib/flow-raster.ts shore). Null on the open sea.
   */
  var shore: ShortArray? = null

  /** Those of [shore] that no island covers: reef, and water it cuts off. Null where no reef tops were drawn. */
  var reefShore: ShortArray? = null
  /** The reef tops were drawn as land (but for the gates), so the outline itself is no wall. */
  var openRim = false
  var jets: List<FlowJet> = emptyList()
  /**
   * Where the ocean points that shaped this raster were taken from (its box and [FlowField] OCEAN_NEAR_KM round it),
   * and those points: a raster whose atoll, gates and [seaPoints] are unchanged in a new field is the same raster.
   */
  var oceanReach: ApiFlowBox? = null
  var seaPoints: List<ApiFlowOcean> = emptyList()
  /** Where wall pins count for this raster (its box and WALL_PIN_NEAR_KM round it), and the wall arrows that shaped it. */
  var wallReach: ApiFlowBox? = null
  var walls: List<FlowVector> = emptyList()
  /**
   * Each cell's distance to the atoll's own outline in tenths of a km, out to WALL_BAND_KM; [FlowField.EDGE_FAR]
   * beyond. Where two atolls' sea margins overlap, the one whose reef is nearer draws the water. Null on the open sea.
   */
  var edge: ByteArray? = null
}

object FlowField {
  const val KIND_SEA: Byte = 0
  const val KIND_LAGOON: Byte = 1
  /** [FlowRaster.edge] beyond WALL_BAND_KM of the outline (255 as an unsigned byte). */
  const val EDGE_FAR = 255
  const val KIND_LAND: Byte = 2

  private const val KM_PER_DEG_LAT = 110.57
  private const val KM_PER_DEG_LON = 111.32
  const val SEA_MARGIN_KM = 6.0
  private const val CELL_KM = 0.2
  private const val MAX_CELLS = 160_000
  private const val WALL_BAND_KM = 2.5
  private const val LAGOON_EDGE_KM = 0.8
  private const val WALL_GAIN = 1.4
  /** An outline piece within this of a wall site's pin, km, counts as walled even with no reef top mapped there. */
  private const val WALL_PIN_KM = 1.0
  /** Wall pins this far beyond a raster add nothing to it, km. */
  private const val WALL_PIN_NEAR_KM = 10.0
  /** With no along-reef samples, the ocean's along-reef part counts everywhere as if from a ring point this far off, km. */
  private const val WALL_PIN_BACKGROUND_KM = 8.0
  private const val WALL_PIN_REACH_KM = 8.0
  private const val WALL_PIN_SIDE_KM = 2.0
  /** A particle on one atoll's sea moves to a neighbour's only once the neighbour's outline is this much nearer, km. */
  const val HAND_OVER_KM = 0.5
  private const val SEA_CELL_KM = 2.0
  private const val MAX_SEA_CELLS = 200_000
  const val DEFAULT_CHANNEL_KM = 0.4
  private const val CHANNEL_KM_MIN = 0.1
  private const val CHANNEL_KM_MAX = 2.0
  private const val FAN_KM = 2.0
  private const val JET_DOWN_KM = 4.0
  /** How far past its gap a solved channel's jet runs at the channel's own speed, km. */
  private const val JET_FULL_KM = 0.4
  private const val JET_SPREAD = 0.11
  private const val SCALE_AT_KM = 2.0
  private const val DEFAULT_LAGOON_SCALE = 0.3
  private const val LAGOON_SCALE_MIN = 0.05
  private const val LAGOON_SCALE_MAX = 1.0
  private const val FEED_MIN_KNOTS = 0.3
  const val FEED_SHARE = 0.25
  private const val SCALE_MIN_KNOTS = 0.4
  const val FEED_KM = 0.6
  const val SCREEN_EXPONENT = 0.6
  private const val OCEAN_NEAR_KM = 80.0
  private const val OCEAN_SOFT_KM2 = 25.0
  private const val PIECE_KM = 0.25
  private const val WALLED_KM = 0.4
  private const val OPEN_REACH_KM = 1.5
  private const val SLIDE_KM = 0.6
  private const val SLIDE_BALANCED_KM = 0.3
  private const val ACROSS_GATE_KM = 5.0
  private const val ACROSS_HANDOVER_KM = 1.0
  private const val NO_LAND: Short = 32767
  const val OPEN_RIM_SHARE = 0.5
  private const val FRINGE_REACH_KM = 1.0
  private const val PASSAGE_START_KM = 0.4
  private const val PASSAGE_MAX_KM = 3.0
  private const val PASSAGE_HALF_KM = 0.075
  private const val PASSAGE_POOL_KM = 0.4
  private const val SEA_REACH_KM = 30.0
  /** How far past a neighbour's outline (degrees) its openings are looked for. */
  private const val BESIDE_DEG = 0.01
  /** One step of a lagoon cell's speed on the wire (lib/flow-wire.ts FLOW_QUANTUM_KN). */
  private const val FLOW_QUANTUM_KN = 0.025

  private class Frame(val kmLon: Double)

  private class Box(val south: Double, val north: Double, val west: Double, val east: Double)

  private fun frameAt(refLat: Double) = Frame(KM_PER_DEG_LON * cos(refLat * PI / 180))

  private fun padded(box: Box, km: Double, frame: Frame) =
    Box(box.south - km / KM_PER_DEG_LAT, box.north + km / KM_PER_DEG_LAT, box.west - km / frame.kmLon, box.east + km / frame.kmLon)

  /** The lagoon grid's east and north knots per cell, or null when [text] is not base64 (lib/flow-wire.ts decodeVectors). */
  fun decodeVectors(text: String): Pair<FloatArray, FloatArray>? {
    val bytes =
      try {
        Base64.getDecoder().decode(text)
      } catch (_: IllegalArgumentException) {
        return null
      }
    val count = bytes.size / 2
    val east = FloatArray(count)
    val north = FloatArray(count)
    for (index in 0 until count) {
      east[index] = (bytes[2 * index] * FLOW_QUANTUM_KN).toFloat()
      north[index] = (bytes[2 * index + 1] * FLOW_QUANTUM_KN).toFloat()
    }
    return east to north
  }

  private class Lagoon(val grid: ApiFlowLagoon, val east: FloatArray, val north: FloatArray)

  private fun bilinear(grid: ApiFlowLagoon, values: FloatArray, lat: Double, lon: Double): Double {
    val y = (lat - grid.south) / grid.stepLat - 0.5
    val x = (lon - grid.west) / grid.stepLon - 0.5
    val row = max(0, min(grid.rows - 2, floor(y).toInt()))
    val column = max(0, min(grid.columns - 2, floor(x).toInt()))
    val fy = max(0.0, min(1.0, y - row))
    val fx = max(0.0, min(1.0, x - column))
    fun at(r: Int, c: Int): Double = values.getOrNull(r * grid.columns + c)?.toDouble() ?: 0.0
    val low = at(row, column) * (1 - fx) + at(row, column + 1) * fx
    val high = at(row + 1, column) * (1 - fx) + at(row + 1, column + 1) * fx
    return low * (1 - fy) + high * fy
  }

  /** Marks the cells whose centres a shape encloses: even-odd over all its rings, so its holes stay unmarked. */
  private fun fillRings(raster: FlowRaster, target: ByteArray, rings: List<FlowRing>, value: Byte) {
    var minLat = Double.POSITIVE_INFINITY
    var maxLat = Double.NEGATIVE_INFINITY
    for (ring in rings) {
      for (lat in ring.lat) {
        minLat = min(minLat, lat)
        maxLat = max(maxLat, lat)
      }
    }
    if (minLat > maxLat) return
    val firstRow = max(0, floor((minLat - raster.south) / raster.stepLat - 0.5).toInt())
    val lastRow = min(raster.rows - 1, ceil((maxLat - raster.south) / raster.stepLat - 0.5).toInt())
    val crossings = ArrayList<Double>()
    for (row in firstRow..lastRow) {
      val lat = raster.south + (row + 0.5) * raster.stepLat
      crossings.clear()
      for (ring in rings) {
        for (index in 0 until ring.size - 1) {
          val lat1 = ring.lat[index]
          val lat2 = ring.lat[index + 1]
          if ((lat1 > lat) != (lat2 > lat)) {
            val lon1 = ring.lon[index]
            val lon2 = ring.lon[index + 1]
            crossings += lon1 + (lon2 - lon1) * (lat - lat1) / (lat2 - lat1)
          }
        }
      }
      crossings.sort()
      var pair = 0
      while (pair + 1 < crossings.size) {
        val from = max(0, ceil((crossings[pair] - raster.west) / raster.stepLon - 0.5).toInt())
        val to = min(raster.columns - 1, floor((crossings[pair + 1] - raster.west) / raster.stepLon - 0.5).toInt())
        for (column in from..to) target[row * raster.columns + column] = value
        pair += 2
      }
    }
  }

  private const val SHORE_SPLIT = 4

  /** [FlowRaster.shore]: each non-land cell's sub-cells whose centres an island covers (lib/flow-raster.ts shoreBits). */
  private fun shoreBits(raster: FlowRaster, islands: List<FlowRing>): ShortArray {
    val rows = raster.rows
    val columns = raster.columns
    val bits = ShortArray(rows * columns)
    val subLat = raster.stepLat / SHORE_SPLIT
    val subLon = raster.stepLon / SHORE_SPLIT
    val subRows = rows * SHORE_SPLIT
    val subColumns = columns * SHORE_SPLIT
    val crossings = ArrayList<Double>()
    for (ring in islands) {
      var minLat = Double.POSITIVE_INFINITY
      var maxLat = Double.NEGATIVE_INFINITY
      for (lat in ring.lat) {
        minLat = min(minLat, lat)
        maxLat = max(maxLat, lat)
      }
      if (minLat > maxLat) continue
      val firstRow = max(0, floor((minLat - raster.south) / subLat - 0.5).toInt())
      val lastRow = min(subRows - 1, ceil((maxLat - raster.south) / subLat - 0.5).toInt())
      for (subRow in firstRow..lastRow) {
        val lat = raster.south + (subRow + 0.5) * subLat
        crossings.clear()
        for (index in 0 until ring.size - 1) {
          val lat1 = ring.lat[index]
          val lat2 = ring.lat[index + 1]
          if ((lat1 > lat) != (lat2 > lat)) {
            val lon1 = ring.lon[index]
            val lon2 = ring.lon[index + 1]
            crossings += lon1 + (lon2 - lon1) * (lat - lat1) / (lat2 - lat1)
          }
        }
        crossings.sort()
        val row = subRow / SHORE_SPLIT
        val bitRow = (subRow % SHORE_SPLIT) * SHORE_SPLIT
        var pair = 0
        while (pair + 1 < crossings.size) {
          val from = max(0, ceil((crossings[pair] - raster.west) / subLon - 0.5).toInt())
          val to = min(subColumns - 1, floor((crossings[pair + 1] - raster.west) / subLon - 0.5).toInt())
          for (subColumn in from..to) {
            val cell = row * columns + subColumn / SHORE_SPLIT
            if (raster.kind[cell] != KIND_LAND) bits[cell] = (bits[cell].toInt() or (1 shl (bitRow + subColumn % SHORE_SPLIT))).toShort()
          }
          pair += 2
        }
      }
    }
    return bits
  }

  /**
   * Whether a point of the raster is land: a land cell, or an island's sub-cell in [FlowRaster.shore] (lib/flow-raster.ts
   * landAt). Particles stop and are not placed there.
   */
  fun landAt(raster: FlowRaster, lat: Double, lon: Double): Boolean {
    val y = (lat - raster.south) / raster.stepLat
    val x = (lon - raster.west) / raster.stepLon
    val row = floor(y).toInt()
    val column = floor(x).toInt()
    if (row < 0 || row >= raster.rows || column < 0 || column >= raster.columns) return false
    val cell = row * raster.columns + column
    if (raster.kind[cell] == KIND_LAND) return true
    val bits = raster.shore?.get(cell)?.toInt()?.and(0xFFFF) ?: 0
    if (bits == 0) return false
    val subRow = min(SHORE_SPLIT - 1, floor((y - row) * SHORE_SPLIT).toInt())
    val subColumn = min(SHORE_SPLIT - 1, floor((x - column) * SHORE_SPLIT).toInt())
    return (bits and (1 shl (subRow * SHORE_SPLIT + subColumn))) != 0
  }

  /**
   * Whether an island's sub-cell lies on the straight step between two points (lib/flow-raster.ts shoreBetween):
   * [landAt] every half sub-cell along it, the end included.
   */
  fun shoreBetween(raster: FlowRaster, lat1: Double, lon1: Double, lat2: Double, lon2: Double, ownOnly: Boolean = false): Boolean {
    val span = max(abs(lat2 - lat1) / raster.stepLat, abs(lon2 - lon1) / raster.stepLon) * SHORE_SPLIT
    val steps = max(1, ceil(2 * span).toInt())
    for (step in 1..steps) {
      val t = step.toDouble() / steps
      val lat = lat1 + (lat2 - lat1) * t
      val lon = lon1 + (lon2 - lon1) * t
      if (landAt(raster, lat, lon) && !(ownOnly && isNeighbour(raster, cellAt(raster, lat, lon)))) return true
    }
    return false
  }

  /** The sub-cells along a cell's four sides. */
  private const val SIDE_BITS = 0xf99f

  /** Covered sub-cells whose middle lies within this share of a cell of its centre are taken as spread round it. */
  private const val SHORE_SPREAD_KM_SHARE = 1.0 / 16

  /** A cell with at least this many of its 16 shore sub-cells on an island is land the water slides round. */
  private const val SHORE_SEED_BITS = 4
  /** From this many covered sub-cells on, balanced water is turned off a cell's own shore in full. */
  private const val SHORE_FULL_BITS = 4
  /** A cell with fewer open sub-cells joined together than this, and no passage in it, is land. */
  private const val WATER_MIN_BITS = 4

  private class Band(
    val distance: FloatArray,
    val tangentEast: FloatArray,
    val tangentNorth: FloatArray,
    val open: FloatArray,
    val openEast: FloatArray,
    val openNorth: FloatArray,
  )

  private fun reefBand(raster: FlowRaster, ring: FlowRing, bandKm: Double, frame: Frame, walled: ((Double, Double) -> Boolean)? = null): Band {
    val size = raster.rows * raster.columns
    val distance = FloatArray(size) { Float.POSITIVE_INFINITY }
    val tangentEast = FloatArray(size)
    val tangentNorth = FloatArray(size)
    val open = FloatArray(size) { Float.POSITIVE_INFINITY }
    val openEast = FloatArray(size)
    val openNorth = FloatArray(size)
    val padLat = bandKm / KM_PER_DEG_LAT
    val padLon = bandKm / frame.kmLon
    for (index in 0 until ring.size - 1) {
      val startLat = ring.lat[index]
      val startLon = ring.lon[index]
      val endLat = ring.lat[index + 1]
      val endLon = ring.lon[index + 1]
      val segmentKm = hypot((endLat - startLat) * KM_PER_DEG_LAT, (endLon - startLon) * frame.kmLon)
      if (!(segmentKm > 0)) continue
      val pieces = if (walled != null) max(1, ceil(segmentKm / PIECE_KM).toInt()) else 1
      for (piece in 0 until pieces) {
        val lat1 = startLat + (endLat - startLat) * piece / pieces
        val lon1 = startLon + (endLon - startLon) * piece / pieces
        val lat2 = startLat + (endLat - startLat) * (piece + 1) / pieces
        val lon2 = startLon + (endLon - startLon) * (piece + 1) / pieces
        val isOpen = walled != null && !walled((lat1 + lat2) / 2, (lon1 + lon2) / 2)
        val ax = (lon2 - lon1) * frame.kmLon
        val ay = (lat2 - lat1) * KM_PER_DEG_LAT
        val length2 = ax * ax + ay * ay
        val length = sqrt(length2)
        val rowFrom = max(0, floor((min(lat1, lat2) - padLat - raster.south) / raster.stepLat).toInt())
        val rowTo = min(raster.rows - 1, ceil((max(lat1, lat2) + padLat - raster.south) / raster.stepLat).toInt())
        val columnFrom = max(0, floor((min(lon1, lon2) - padLon - raster.west) / raster.stepLon).toInt())
        val columnTo = min(raster.columns - 1, ceil((max(lon1, lon2) + padLon - raster.west) / raster.stepLon).toInt())
        for (row in rowFrom..rowTo) {
          val py = (raster.south + (row + 0.5) * raster.stepLat - lat1) * KM_PER_DEG_LAT
          for (column in columnFrom..columnTo) {
            val px = (raster.west + (column + 0.5) * raster.stepLon - lon1) * frame.kmLon
            val share = max(0.0, min(1.0, (px * ax + py * ay) / length2))
            val d = hypot(px - share * ax, py - share * ay)
            val cell = row * raster.columns + column
            if (isOpen) {
              if (d < open[cell]) {
                open[cell] = d.toFloat()
                openEast[cell] = (ax / length).toFloat()
                openNorth[cell] = (ay / length).toFloat()
              }
              continue
            }
            if (d >= distance[cell] || d > bandKm) continue
            distance[cell] = d.toFloat()
            tangentEast[cell] = (ax / length).toFloat()
            tangentNorth[cell] = (ay / length).toFloat()
          }
        }
      }
    }
    return Band(distance, tangentEast, tangentNorth, open, openEast, openNorth)
  }

  private fun smooth(t: Double): Double {
    val x = max(0.0, min(1.0, t))
    return x * x * (3 - 2 * x)
  }

  /** The sea's current at a place, knots, from the ocean model's grid, or from the ring points without one. */
  private fun seaCurrent(sea: ApiFlowSea?, points: List<ApiFlowOcean>, frame: Frame): (Double, Double, DoubleArray) -> Unit {
    val decoded = sea?.let { decodeVectors(it.vectors) } ?: return { lat, lon, out -> oceanAt(points, lat, lon, frame, out) }
    val grid = ApiFlowLagoon(sea.south, sea.west, sea.stepLat, sea.stepLon, sea.rows, sea.columns, "")
    return { lat, lon, out ->
      out[0] = bilinear(grid, decoded.first, lat, lon) * sea.scale
      out[1] = bilinear(grid, decoded.second, lat, lon) * sea.scale
    }
  }

  private fun oceanAt(points: List<ApiFlowOcean>, lat: Double, lon: Double, frame: Frame, out: DoubleArray) {
    var east = 0.0
    var north = 0.0
    var total = 0.0
    for (point in points) {
      val dx = (lon - point.lon) * frame.kmLon
      val dy = (lat - point.lat) * KM_PER_DEG_LAT
      val weight = 1 / (dx * dx + dy * dy + OCEAN_SOFT_KM2)
      east += point.east * weight
      north += point.north * weight
      total += weight
    }
    if (total <= 0) {
      out[0] = 0.0
      out[1] = 0.0
    } else {
      out[0] = east / total
      out[1] = north / total
    }
  }

  /** A wall site's forecast this hour: its arrow as a unit vector, and its band speed. */
  private class FlowWall(val lat: Double, val lon: Double, val east: Double, val north: Double, val knots: Double)

  /**
   * The current along the reef at a point near it, knots along the tangent ([te], [tn]) there (lib/flow-raster.ts
   * reefAlong): the ring points' along-reef model, signed so times the outline's [turn], and the wall sites' forecasts,
   * each its arrow's part along the tangent, blended by inverse distance squared. Null with neither.
   */
  private fun reefAlong(reef: List<ApiFlowReef>, walls: List<FlowWall>, lat: Double, lon: Double, te: Double, tn: Double, turn: Double, offKm: Double, frame: Frame, fallback: Double): Double? {
    if (reef.isEmpty() && walls.isEmpty()) return null
    // With no ring point values the ocean's own along-reef part counts too, so a pin's reach stays local.
    val background = if (reef.isEmpty()) 1 / (WALL_PIN_BACKGROUND_KM * WALL_PIN_BACKGROUND_KM + 1) else 0.0
    var value = fallback * background
    var total = background
    for (point in reef) {
      val dx = (lon - point.lon) * frame.kmLon
      val dy = (lat - point.lat) * KM_PER_DEG_LAT
      val weight = 1 / (dx * dx + dy * dy + 1)
      value += point.knots * turn * weight
      total += weight
    }
    for (wall in walls) {
      val dx = (lon - wall.lon) * frame.kmLon
      val dy = (lat - wall.lat) * KM_PER_DEG_LAT
      // Without ring points a pin's word fades out by WALL_PIN_REACH_KM, and across the lagoon (lib/flow-raster.ts).
      val inwardKm = (dx * tn - dy * te) * turn - offKm
      val share =
        if (reef.isEmpty()) (1 - smooth(sqrt(dx * dx + dy * dy) / WALL_PIN_REACH_KM)) * (1 - smooth(inwardKm / WALL_PIN_SIDE_KM - 1)) else 1.0
      if (share <= 0) continue
      val weight = share / (dx * dx + dy * dy + 1)
      value += wall.knots * (wall.east * te + wall.north * tn) * weight
      total += weight
    }
    return if (total <= 0) null else value / total
  }

  /**
   * The speed across the outline at a point on open rim, knots, positive inward along ([ne], [nn]) (lib/flow-raster.ts
   * acrossAt): the ring points' channel model ([ApiFlowReef.across]) and each gate's speed along this normal, blended by
   * inverse distance squared, times OPEN_RIM_SHARE. Null with neither.
   */
  private fun acrossAt(reef: List<ApiFlowReef>, channels: List<FlowChannel>, lat: Double, lon: Double, ne: Double, nn: Double, frame: Frame): Double? {
    var value = 0.0
    var total = 0.0
    for (point in reef) {
      val across = point.across ?: continue
      val dx = (lon - point.lon) * frame.kmLon
      val dy = (lat - point.lat) * KM_PER_DEG_LAT
      val weight = 1 / (dx * dx + dy * dy + 1)
      value += across * weight
      total += weight
    }
    var edgeKm = Double.POSITIVE_INFINITY
    for (gate in channels) {
      val dx = (lon - gate.lon) * frame.kmLon
      val dy = (lat - gate.lat) * KM_PER_DEG_LAT
      // Gates on another stretch of rim would read reversed along this normal; next to one, its fan carries the water.
      val km = sqrt(dx * dx + dy * dy)
      if (km > ACROSS_GATE_KM) continue
      edgeKm = min(edgeKm, km - widthOf(gate) / 2)
      val weight = 1 / (dx * dx + dy * dy + 1)
      val radians = gate.headingDeg * PI / 180
      // The band's speed, not a wide gap's own: OPEN_RIM_SHARE below must not halve it twice.
      value += gate.band * (sin(radians) * ne + cos(radians) * nn) * weight
      total += weight
    }
    return if (total > 0) value / total * OPEN_RIM_SHARE * smooth(edgeKm / ACROSS_HANDOVER_KM) else null
  }

  /** Whether a wall pin is within WALL_PIN_KM of a point (lib/flow-raster.ts nearPin). */
  private fun nearPin(walls: List<FlowWall>, lat: Double, lon: Double, frame: Frame): Boolean {
    for (wall in walls) {
      val dx = (lon - wall.lon) * frame.kmLon
      val dy = (lat - wall.lat) * KM_PER_DEG_LAT
      if (dx * dx + dy * dy < WALL_PIN_KM * WALL_PIN_KM) return true
    }
    return false
  }

  /**
   * Every wall site's arrow this hour (lib/flow-layer.ts wallsOf): the outer and strait walls of every atoll in the
   * field, so a strait follows its pins on both sides.
   */
  fun wallsOf(atolls: List<ApiFlowAtoll>, arrows: Map<String, FlowVector>): List<FlowVector> = atolls.flatMap { atoll -> atoll.walls.mapNotNull { arrows[it] } }

  private fun ringTurn(ring: FlowRing, frame: Frame): Double {
    var area = 0.0
    for (index in 0 until ring.size - 1) {
      val lat1 = ring.lat[index]
      val lon1 = ring.lon[index]
      val lat2 = ring.lat[index + 1]
      val lon2 = ring.lon[index + 1]
      area += lon1 * frame.kmLon * lat2 * KM_PER_DEG_LAT - lon2 * frame.kmLon * lat1 * KM_PER_DEG_LAT
    }
    return if (area >= 0) 1.0 else -1.0
  }

  private inline fun forCellsNear(raster: FlowRaster, lat: Double, lon: Double, reachKm: Double, frame: Frame, visit: (Int, Double, Double) -> Unit) {
    val rowFrom = max(0, floor((lat - reachKm / KM_PER_DEG_LAT - raster.south) / raster.stepLat).toInt())
    val rowTo = min(raster.rows - 1, ceil((lat + reachKm / KM_PER_DEG_LAT - raster.south) / raster.stepLat).toInt())
    val columnFrom = max(0, floor((lon - reachKm / frame.kmLon - raster.west) / raster.stepLon).toInt())
    val columnTo = min(raster.columns - 1, ceil((lon + reachKm / frame.kmLon - raster.west) / raster.stepLon).toInt())
    for (row in rowFrom..rowTo) {
      val dy = (raster.south + (row + 0.5) * raster.stepLat - lat) * KM_PER_DEG_LAT
      for (column in columnFrom..columnTo) {
        visit(row * raster.columns + column, (raster.west + (column + 0.5) * raster.stepLon - lon) * frame.kmLon, dy)
      }
    }
  }

  private fun emptyRaster(wayId: String, box: Box, frame: Frame, cellKm: Double, maxCells: Int, regional: Boolean = false): FlowRaster {
    val areaKm2 = (box.north - box.south) * KM_PER_DEG_LAT * (box.east - box.west) * frame.kmLon
    val sizeKm = max(cellKm, sqrt(areaKm2 / maxCells))
    val stepLat = sizeKm / KM_PER_DEG_LAT
    val stepLon = sizeKm / frame.kmLon
    val rows = max(1, ceil((box.north - box.south) / stepLat).toInt())
    val columns = max(1, ceil((box.east - box.west) / stepLon).toInt())
    return FlowRaster(wayId, box.south, box.west, box.south + rows * stepLat, box.west + columns * stepLon, stepLat, stepLon, rows, columns, regional)
  }

  private fun widthOf(channel: FlowChannel): Double =
    max(CHANNEL_KM_MIN, min(CHANNEL_KM_MAX, if (channel.widthKm > 0) channel.widthKm else DEFAULT_CHANNEL_KM))

  private fun inRaster(raster: FlowRaster, lat: Double, lon: Double) =
    lat >= raster.south && lat <= raster.north && lon >= raster.west && lon <= raster.east

  /**
   * An atoll's gates this hour (lib/flow-layer.ts gatesOf): every reef gap at its own heading, speed and width, except
   * that a gap with a catalog channel in it takes that site's flood or ebb along the gap's axis and, unless its lagoon
   * was solved (areaM2), its band speed; then
   * each catalog channel in no gap at its own arrow and width.
   */
  fun gatesOf(atoll: ApiFlowAtoll, arrows: Map<String, FlowVector>): List<FlowChannel> {
    val inGap = HashSet<String>()
    val gates = ArrayList<FlowChannel>()
    for (gap in atoll.gaps) {
      inGap += gap.siteIds
      val own = gap.siteIds.firstNotNullOfOrNull { arrows[it] }
      var headingDeg = gap.headingDeg
      val mean = if (gap.areaM2 != null) gap.meanKnots else null
      var knots = mean ?: gap.knots
      var core: Double? = null
      var inward = gap.inward
      if (own != null) {
        val turn = ((own.headingDeg - gap.headingDeg) % 360 + 540) % 360 - 180
        if (abs(turn) > 90) {
          headingDeg = (gap.headingDeg + 180) % 360
          inward = inward != true
        }
        // A solved gap's own speed is the water it carries; turned round by a report it carries as much. Where a report
        // has moved the forecast to another band, its core is drawn at that band's speed.
        if (mean == null) knots = own.knots
        else if (FlowDraw.classOf(own.knots) != FlowDraw.classOf(knots * FlowBalance.SECTION_TO_CORE)) core = own.knots
      }
      gates +=
        if (mean != null) FlowChannel(gap.lat, gap.lon, headingDeg, knots, gap.widthM / 1000, null, gap.areaM2, inward, core)
        else FlowChannel(gap.lat, gap.lon, headingDeg, knots, gap.widthM / 1000, if (own == null) gap.bandKnots else null)
    }
    for (channel in atoll.channels) {
      if (channel.id in inGap) continue
      val arrow = arrows[channel.id] ?: continue
      gates += FlowChannel(arrow.lat, arrow.lon, arrow.headingDeg, arrow.knots, channel.widthM?.let { it / 1000 } ?: DEFAULT_CHANNEL_KM)
    }
    return gates
  }

  /** Builds one atoll's raster for one hour (lib/flow-raster.ts buildFlowRaster); [ocean] is every atoll's ring points. */
  fun buildFlowRaster(
    atoll: ApiFlowAtoll,
    shapes: FlowShapes,
    channels: List<FlowChannel>,
    ocean: List<ApiFlowOcean> = atoll.ocean,
    walls: List<FlowVector> = emptyList(),
    beside: FlowBeside = FlowBeside(),
  ): FlowRaster {
    val outline = shapes.outline
    var south = Double.POSITIVE_INFINITY
    var north = Double.NEGATIVE_INFINITY
    var west = Double.POSITIVE_INFINITY
    var east = Double.NEGATIVE_INFINITY
    for (index in 0 until outline.size) {
      south = min(south, outline.lat[index])
      north = max(north, outline.lat[index])
      west = min(west, outline.lon[index])
      east = max(east, outline.lon[index])
    }
    val frame = frameAt((south + north) / 2)
    val raster = emptyRaster(atoll.wayId, padded(Box(south, north, west, east), SEA_MARGIN_KM, frame), frame, CELL_KM, MAX_CELLS)
    raster.jets =
      channels
        .filter { it.drawn >= FEED_MIN_KNOTS }
        .map { FlowJet(it.lat, it.lon, sin(it.headingDeg * PI / 180), cos(it.headingDeg * PI / 180), widthOf(it)) }
    val rows = raster.rows
    val columns = raster.columns
    south = raster.south
    west = raster.west
    north = raster.north
    east = raster.east
    fillRings(raster, raster.kind, listOf(outline), KIND_LAGOON)
    for (island in shapes.islands) fillRings(raster, raster.kind, listOf(island), KIND_LAND)
    val reefTops = if (shapes.reefs.isNotEmpty()) drawWalls(raster, shapes.reefs, outline, shapes.islands, channels, frame) else null
    if (beside.outlines.isNotEmpty()) wallOffNeighbours(raster, beside.outlines)
    if (reefTops != null) {
      // The neighbour's side of the sea is land here: nothing of this atoll's is left to mark in it.
      val shore = raster.shore!!
      for (cell in 0 until rows * columns) if (raster.kind[cell] == KIND_LAND) shore[cell] = 0
    } else {
      raster.shore = shoreBits(raster, shapes.islands)
    }
    val wallLat = WALL_PIN_NEAR_KM / KM_PER_DEG_LAT
    val wallLon = WALL_PIN_NEAR_KM / frame.kmLon
    raster.wallReach = ApiFlowBox(south - wallLat, north + wallLat, west - wallLon, east + wallLon)
    val nearWalls = wallsFor(raster, walls)
    raster.walls = nearWalls
    val wallPins = nearWalls.map { FlowWall(it.lat, it.lon, sin(it.headingDeg * PI / 180), cos(it.headingDeg * PI / 180), it.knots) }
    // A wall site's pin says there is reef too, mapped or not.
    val walled: ((Double, Double) -> Boolean)? =
      reefTops?.let { tops -> { lat, lon -> wallNear(raster, tops, lat, lon, WALLED_KM, frame) || nearPin(wallPins, lat, lon, frame) } }
    val band = reefBand(raster, outline, WALL_BAND_KM, frame, walled)
    raster.edge = ByteArray(rows * columns) { cell ->
      val km = min(band.distance[cell], band.open[cell]).toDouble()
      (if (km <= WALL_BAND_KM) Math.round(km * 10).toInt() else EDGE_FAR).toByte()
    }
    val reef = atoll.reef
    val hasAcross = reef.any { it.across != null }
    // An hour the lagoon's solution leaves out has `rim` too, but nothing in it to balance.
    val solved = atoll.rim != null && (atoll.rim.isNotEmpty() || channels.any { it.areaM2 != null })
    val turn = ringTurn(outline, frame)
    // A solved lagoon starts still: the balance leads each opening's water through it (lib/flow-raster.ts).
    val lagoon = atoll.lagoon?.takeIf { !solved }?.let { grid -> decodeVectors(grid.vectors)?.let { (e, n) -> Lagoon(grid, e, n) } }
    // A solved lagoon's flow is in real knots already.
    val scale = if (atoll.rim != null) 1.0 else if (lagoon != null) lagoonScale(raster, lagoon, channels, frame) else DEFAULT_LAGOON_SCALE
    val nearLat = OCEAN_NEAR_KM / KM_PER_DEG_LAT
    val nearLon = OCEAN_NEAR_KM / frame.kmLon
    val reach = ApiFlowBox(south - nearLat, north + nearLat, west - nearLon, east + nearLon)
    val seaPoints = within(reach, ocean)
    raster.oceanReach = reach
    raster.seaPoints = seaPoints
    val sea = DoubleArray(2)
    val seaAt = seaCurrent(beside.sea, seaPoints, frame)

    for (row in 0 until rows) {
      val lat = south + (row + 0.5) * raster.stepLat
      for (column in 0 until columns) {
        val cell = row * columns + column
        val lon = west + (column + 0.5) * raster.stepLon
        val kind = raster.kind[cell]
        if (kind == KIND_LAND) continue
        var ve = 0.0
        var vn = 0.0
        if (kind == KIND_LAGOON) {
          if (lagoon != null) {
            ve = bilinear(lagoon.grid, lagoon.east, lat, lon) * scale
            vn = bilinear(lagoon.grid, lagoon.north, lat, lon) * scale
          }
        } else {
          seaAt(lat, lon, sea)
          ve = sea[0]
          vn = sea[1]
        }
        val d = band.distance[cell].toDouble()
        val reach = if (kind == KIND_LAGOON) LAGOON_EDGE_KM else WALL_BAND_KM
        if (d <= reach) {
          val te = band.tangentEast[cell].toDouble()
          val tn = band.tangentNorth[cell].toDouble()
          val plain = (ve * te + vn * tn) * (if (kind == KIND_LAGOON) 1.0 else WALL_GAIN)
          val modelled = if (kind == KIND_LAGOON) null else reefAlong(if (solved) emptyList() else reef, wallPins, lat, lon, te, tn, turn, d, frame, plain)
          val along = modelled ?: plain
          val share = (1 - smooth(d / reach)) * smooth(0.5 + (band.open[cell] - d) / (2 * PIECE_KM))
          ve = ve * (1 - share) + along * te * share
          vn = vn * (1 - share) + along * tn * share
        }
        val o = band.open[cell].toDouble()
        val openReach = if (kind == KIND_LAGOON) LAGOON_EDGE_KM else OPEN_REACH_KM
        if (o <= openReach && hasAcross) {
          // Across open rim the water crossing the outline is the open rim's own exchange (lib/flow-raster.ts acrossAt).
          val share = (1 - smooth(o / openReach)) * smooth(0.5 + (d - o) / (2 * PIECE_KM))
          if (share > 0) {
            val te = band.openEast[cell].toDouble()
            val tn = band.openNorth[cell].toDouble()
            val ne = -tn * turn
            val nn = te * turn
            val across = acrossAt(reef, channels, lat, lon, ne, nn, frame)
            if (across != null) {
              val change = (across - (ve * ne + vn * nn)) * share
              ve += change * ne
              vn += change * nn
            }
          }
        }
        raster.vEast[cell] = ve.toFloat()
        raster.vNorth[cell] = vn.toFloat()
      }
    }

    addFans(raster, channels, frame)
    applyBlend(raster, jetBlend(raster, channels, frame))
    if (solved) atoll.rim?.let { FlowBalance.balance(raster, channels, it, beside) }
    // After the balance, not before: it would keep the spin of the turn off the land (lib/flow-raster.ts).
    slideAroundLand(raster, frame)
    if (solved) FlowBalance.showCores(raster, channels)
    return raster
  }

  /**
   * Within SLIDE_KM (SLIDE_BALANCED_KM once balanced) of the nearest island or reef-top cell, the part of each cell's flow heading at it is taken away
   * (lib/flow-raster.ts slideAroundLand), so water slides round land instead of stopping dead against it.
   */
  private fun slideAroundLand(raster: FlowRaster, frame: Frame) {
    val reach = if (raster.mouth != null) SLIDE_BALANCED_KM else SLIDE_KM
    val cellLatKm = raster.stepLat * KM_PER_DEG_LAT
    val cellLonKm = raster.stepLon * frame.kmLon
    val (dr, dc) = nearestLand(raster, cellLatKm, cellLonKm)
    val half = min(cellLatKm, cellLonKm) / 2
    for (cell in 0 until raster.rows * raster.columns) {
      if (raster.kind[cell] == KIND_LAND) continue
      // A gate's own cells keep their stream past the land nearby (the reef beside a passage is its bank), but not
      // into an island in the cell itself, where particles would stop.
      // Nor is the water at a neighbour's opening turned off that neighbour's own outline beside it.
      val inPass = raster.neighbourPass?.get(cell)?.toInt() == 1 && dr[cell] != NO_LAND &&
        raster.neighbour?.get(cell + dr[cell] * raster.columns + dc[cell])?.toInt() == 1
      if (raster.gate[cell].toInt() == 0 && raster.mouth?.get(cell)?.toInt() != 1 && !inPass && dr[cell] != NO_LAND) {
        val toEast = dc[cell] * cellLonKm
        val toNorth = dr[cell] * cellLatKm
        val d = sqrt(toEast * toEast + toNorth * toNorth)
        val shore = max(0.0, d - half)
        if (d > 0 && shore < reach) takeInto(raster, cell, toEast / d, toNorth / d, 1 - smooth(shore / reach))
      }
      // An island in the cell itself, however small: none of the flow runs on into its covered sub-cells.
      val bits = shoreMet(raster, cell)
      if (bits == 0) continue
      // Balanced water is turned off it the less the smaller the corner it covers. In an
      // opening what stands at the cell's sides is its banks: only an islet clear of them counts.
      if (raster.mouth == null) {
        slideOffShore(raster, cell, bits, cellLatKm, cellLonKm)
      } else if ((raster.gate[cell].toInt() == 0 && raster.mouth?.get(cell)?.toInt() != 1) || bits and SIDE_BITS == 0) {
        slideOffShore(raster, cell, bits, cellLatKm, cellLonKm, min(1.0, Integer.bitCount(bits).toDouble() / SHORE_FULL_BITS))
      }
    }
  }

  /** lib/flow-raster.ts slideOffShore: toward the covered sub-cells' middle, or each in turn when spread round. */
  private fun slideOffShore(raster: FlowRaster, cell: Int, bits: Int, cellLatKm: Double, cellLonKm: Double, balancedShare: Double? = null) {
    var subEast = 0.0
    var subNorth = 0.0
    var count = 0
    for (bit in 0 until SHORE_SPLIT * SHORE_SPLIT) {
      if (bits and (1 shl bit) == 0) continue
      subEast += ((bit % SHORE_SPLIT) + 0.5) / SHORE_SPLIT - 0.5
      subNorth += ((bit / SHORE_SPLIT) + 0.5) / SHORE_SPLIT - 0.5
      count += 1
    }
    val toEast = subEast / count * cellLonKm
    val toNorth = subNorth / count * cellLatKm
    val d = sqrt(toEast * toEast + toNorth * toNorth)
    if (d >= SHORE_SPREAD_KM_SHARE * min(cellLatKm, cellLonKm)) {
      takeInto(raster, cell, toEast / d, toNorth / d, balancedShare ?: 1.0)
      return
    }
    // Banks on both sides: the balanced water runs between them. An islet in the middle touches no side and stops it.
    if (balancedShare != null && bits and SIDE_BITS != 0) return
    for (bit in 0 until SHORE_SPLIT * SHORE_SPLIT) {
      if (bits and (1 shl bit) == 0) continue
      val east = (((bit % SHORE_SPLIT) + 0.5) / SHORE_SPLIT - 0.5) * cellLonKm
      val north = (((bit / SHORE_SPLIT) + 0.5) / SHORE_SPLIT - 0.5) * cellLatKm
      val length = sqrt(east * east + north * north)
      takeInto(raster, cell, east / length, north / length, 1.0)
    }
  }

  /** lib/flow-raster.ts takeInto: this share of the flow running along the unit vector (east, north), if any. */
  private fun takeInto(raster: FlowRaster, cell: Int, east: Double, north: Double, share: Double) {
    val into = raster.vEast[cell].toDouble() * east + raster.vNorth[cell].toDouble() * north
    if (!(into > 0)) return
    raster.vEast[cell] = (raster.vEast[cell].toDouble() - into * share * east).toFloat()
    raster.vNorth[cell] = (raster.vNorth[cell].toDouble() - into * share * north).toFloat()
  }

  /** The covered sub-cells a cell's water runs into: in a gate only an island's (lib/flow-raster.ts shoreMet). */
  private fun shoreMet(raster: FlowRaster, cell: Int): Int {
    val covered = raster.shore?.get(cell)?.toInt()?.and(0xFFFF) ?: 0
    val reef = raster.reefShore?.get(cell)?.toInt()?.and(0xFFFF) ?: 0
    return if (raster.gate[cell].toInt() != 0) covered and reef.inv() else covered
  }

  /** Each cell's offset (rows, columns) to its nearest land cell by two sweeps (lib/flow-raster.ts nearestLand). */
  private fun nearestLand(raster: FlowRaster, cellLatKm: Double, cellLonKm: Double): Pair<ShortArray, ShortArray> {
    val rows = raster.rows
    val columns = raster.columns
    val dr = ShortArray(rows * columns) { NO_LAND }
    val dc = ShortArray(rows * columns) { NO_LAND }
    for (cell in 0 until rows * columns) {
      if (raster.neighbourPass?.get(cell)?.toInt() == 1 && raster.neighbour?.get(cell)?.toInt() == 1) continue
      if (raster.kind[cell] == KIND_LAND || (raster.mouth == null && Integer.bitCount(shoreMet(raster, cell)) >= SHORE_SEED_BITS)) {
        dr[cell] = 0
        dc[cell] = 0
      }
    }
    fun length2(r: Int, c: Int): Double = r * cellLatKm * (r * cellLatKm) + c * cellLonKm * (c * cellLonKm)
    fun offer(cell: Int, row: Int, column: Int, stepRow: Int, stepColumn: Int) {
      val fromRow = row + stepRow
      val fromColumn = column + stepColumn
      if (fromRow < 0 || fromRow >= rows || fromColumn < 0 || fromColumn >= columns) return
      val from = fromRow * columns + fromColumn
      if (dr[from] == NO_LAND) return
      val r = dr[from] + stepRow
      val c = dc[from] + stepColumn
      if (dr[cell] == NO_LAND || length2(r, c) < length2(dr[cell].toInt(), dc[cell].toInt())) {
        dr[cell] = r.toShort()
        dc[cell] = c.toShort()
      }
    }
    for (row in 0 until rows) {
      for (column in 0 until columns) {
        val cell = row * columns + column
        offer(cell, row, column, -1, -1)
        offer(cell, row, column, -1, 0)
        offer(cell, row, column, -1, 1)
        offer(cell, row, column, 0, -1)
      }
      for (column in columns - 1 downTo 0) offer(row * columns + column, row, column, 0, 1)
    }
    for (row in rows - 1 downTo 0) {
      for (column in columns - 1 downTo 0) {
        val cell = row * columns + column
        offer(cell, row, column, 1, 1)
        offer(cell, row, column, 1, 0)
        offer(cell, row, column, 1, -1)
        offer(cell, row, column, 0, 1)
      }
      for (column in 0 until columns) offer(row * columns + column, row, column, 0, -1)
    }
    return Pair(dr, dc)
  }

  private fun reefMask(raster: FlowRaster, shapes: List<List<FlowRing>>, frame: Frame): ByteArray {
    val rows = raster.rows
    val columns = raster.columns
    val mask = ByteArray(rows * columns)
    val outer = ByteArray(rows * columns)
    for (shape in shapes) {
      if (shape.isEmpty()) continue
      fillRings(raster, mask, shape, 1)
      if (shape.size > 1) fillRings(raster, outer, listOf(shape[0]), 1)
      val ring = shape[0]
      for (index in 0 until ring.size - 1) {
        val lat1 = ring.lat[index]
        val lon1 = ring.lon[index]
        val lat2 = ring.lat[index + 1]
        val lon2 = ring.lon[index + 1]
        val km = hypot((lat2 - lat1) * KM_PER_DEG_LAT, (lon2 - lon1) * frame.kmLon)
        val steps = max(1, ceil(km / (raster.stepLat * KM_PER_DEG_LAT / 2)).toInt())
        for (step in 0..steps) {
          val t = step.toDouble() / steps
          val row = floor((lat1 + (lat2 - lat1) * t - raster.south) / raster.stepLat).toInt()
          val column = floor((lon1 + (lon2 - lon1) * t - raster.west) / raster.stepLon).toInt()
          if (row in 0 until rows && column in 0 until columns) mask[row * columns + column] = 1
        }
      }
    }
    val closed = mask.copyOf()
    for (row in 1 until rows - 1) {
      for (column in 1 until columns - 1) {
        val cell = row * columns + column
        if (mask[cell].toInt() != 0 || outer[cell].toInt() != 0) continue
        val below = cell - columns
        val above = cell + columns
        if (mask[below] + mask[above] == 2 || mask[cell - 1] + mask[cell + 1] == 2 || mask[below - 1] + mask[above + 1] == 2 || mask[below + 1] + mask[above - 1] == 2) closed[cell] = 1
      }
    }
    return closed
  }

  /** A reef flat one sub-cell wide round every island near the outline, on the finer grid [fine]. */
  private fun fringeIslands(raster: FlowRaster, fine: FlowRaster, reefTops: ByteArray, outline: FlowRing, frame: Frame) {
    val rows = fine.rows
    val columns = fine.columns
    val kind = fine.kind
    val band = reefBand(raster, outline, FRINGE_REACH_KM, frame)
    val add = ArrayList<Int>()
    for (row in 1 until rows - 1) {
      val first = (row / SHORE_SPLIT) * raster.columns
      for (column in 1 until columns - 1) {
        val cell = row * columns + column
        if (kind[cell] == KIND_LAND || reefTops[cell].toInt() != 0) continue
        if (kind[cell - 1] != KIND_LAND && kind[cell + 1] != KIND_LAND && kind[cell - columns] != KIND_LAND && kind[cell + columns] != KIND_LAND) continue
        if (band.distance[first + column / SHORE_SPLIT] <= FRINGE_REACH_KM) add += cell
      }
    }
    for (cell in add) reefTops[cell] = 1
  }

  /** The raster's box on sub-cells, SHORE_SPLIT a side of each cell: nothing drawn in it yet. */
  private fun finer(raster: FlowRaster) =
    FlowRaster(
      raster.wayId, raster.south, raster.west, raster.north, raster.east, raster.stepLat / SHORE_SPLIT, raster.stepLon / SHORE_SPLIT,
      raster.rows * SHORE_SPLIT, raster.columns * SHORE_SPLIT, moving = false,
    )

  /**
   * Draws the reef tops and islands on ~50 m sub-cells and takes each cell's water from them: of its open sub-cells the
   * largest patch joined side by side, the one with a channel's passage first (lib/flow-raster.ts drawWalls). Returns
   * which cells have reef in them.
   */
  private fun drawWalls(raster: FlowRaster, reefs: List<List<FlowRing>>, outline: FlowRing, islands: List<FlowRing>, channels: List<FlowChannel>, frame: Frame): ByteArray {
    val fine = finer(raster)
    fillRings(fine, fine.kind, listOf(outline), KIND_LAGOON)
    val lagoon = fine.kind.copyOf()
    for (island in islands) fillRings(fine, fine.kind, listOf(island), KIND_LAND)
    val reefTops = reefMask(fine, reefs, frame)
    fringeIslands(raster, fine, reefTops, outline, frame)
    val passage = cutPassages(fine, reefTops, channels, frame)
    val rows = raster.rows
    val columns = raster.columns
    // An uncovered cell goes by its centre, whatever island was filled over it.
    val lagoonCells = ByteArray(rows * columns)
    fillRings(raster, lagoonCells, listOf(outline), KIND_LAGOON)
    val bits = ShortArray(rows * columns)
    val reefBits = ShortArray(rows * columns)
    val hasReef = ByteArray(rows * columns)
    val patch = IntArray(SHORE_SPLIT * SHORE_SPLIT)
    val queue = IntArray(SHORE_SPLIT * SHORE_SPLIT)
    val subs = IntArray(patch.size) { bit -> (bit / SHORE_SPLIT) * fine.columns + bit % SHORE_SPLIT }
    for (row in 0 until rows) {
      for (column in 0 until columns) {
        val cell = row * columns + column
        val corner = row * SHORE_SPLIT * fine.columns + column * SHORE_SPLIT
        var covered = 0
        var inPassage = false
        for (bit in patch.indices) {
          val sub = corner + subs[bit]
          if (passage[sub].toInt() != 0) inPassage = true
          if (reefTops[sub].toInt() != 0) hasReef[cell] = 1
          val wall = fine.kind[sub] == KIND_LAND || (reefTops[sub].toInt() != 0 && passage[sub].toInt() == 0)
          patch[bit] = if (wall) 0 else -1
          if (wall) covered += 1
        }
        if (covered == 0) {
          raster.kind[cell] = lagoonCells[cell]
          if (inPassage) raster.gate[cell] = 1
          continue
        }
        // The patches of open sub-cells, numbered from 1.
        var best = 0
        var bestSize = 0
        var bestPasses = false
        var id = 0
        for (start in patch.indices) {
          if (patch[start] != -1) continue
          id += 1
          var size = 0
          var passes = false
          fun visit(other: Int) {
            if (patch[other] != -1) return
            patch[other] = id
            queue[size++] = other
          }
          visit(start)
          var next = 0
          while (next < size) {
            val bit = queue[next++]
            if (passage[corner + subs[bit]].toInt() != 0) passes = true
            if (bit % SHORE_SPLIT > 0) visit(bit - 1)
            if (bit % SHORE_SPLIT < SHORE_SPLIT - 1) visit(bit + 1)
            if (bit >= SHORE_SPLIT) visit(bit - SHORE_SPLIT)
            if (bit < patch.size - SHORE_SPLIT) visit(bit + SHORE_SPLIT)
          }
          if (if (passes == bestPasses) size > bestSize else passes) {
            best = id
            bestSize = size
            bestPasses = passes
          }
        }
        if (bestSize < WATER_MIN_BITS && !bestPasses) {
          raster.kind[cell] = KIND_LAND
          continue
        }
        var inside = 0
        var cover = 0
        var reefCover = 0
        for (bit in patch.indices) {
          if (patch[bit] == best) {
            if (lagoon[corner + subs[bit]] == KIND_LAGOON) inside += 1
          } else {
            cover = cover or (1 shl bit)
            if (fine.kind[corner + subs[bit]] != KIND_LAND) reefCover = reefCover or (1 shl bit)
          }
        }
        bits[cell] = cover.toShort()
        reefBits[cell] = reefCover.toShort()
        raster.kind[cell] = if (2 * inside > bestSize) KIND_LAGOON else KIND_SEA
        if (bestPasses) raster.gate[cell] = 1
      }
    }
    raster.shore = bits
    raster.reefShore = reefBits
    raster.openRim = true
    outsideReef(raster)
    return hasReef
  }

  /** Water inside the outline but outside its reef lies within this many cells of the sea. */
  private const val OUTSIDE_CELLS = 3

  /**
   * Makes sea of the water between the outline and the reef behind it, joined to the lagoon only through a channel's
   * passage (lib/flow-raster.ts outsideReef).
   */
  private fun outsideReef(raster: FlowRaster) {
    val rows = raster.rows
    val columns = raster.columns
    val kind = raster.kind
    val size = rows * columns
    val seen = BooleanArray(size)
    val queue = IntArray(size)
    fun nearSea(cell: Int): Boolean {
      val row = cell / columns
      val column = cell % columns
      for (r in max(0, row - OUTSIDE_CELLS)..min(rows - 1, row + OUTSIDE_CELLS)) {
        for (c in max(0, column - OUTSIDE_CELLS)..min(columns - 1, column + OUTSIDE_CELLS)) {
          if (kind[r * columns + c] == KIND_SEA) return true
        }
      }
      return false
    }
    val strips = ArrayList<IntArray>()
    var largest = 0
    for (start in 0 until size) {
      if (kind[start] != KIND_LAGOON || raster.gate[start].toInt() != 0 || seen[start]) continue
      var count = 1
      var atSea = false
      var atGate = false
      var strip = true
      seen[start] = true
      queue[0] = start
      fun visit(cell: Int, side: Int, northward: Boolean) {
        if (kind[cell] == KIND_LAND || (kind[cell] == KIND_LAGOON && seen[cell])) return
        if (FlowBalance.openShare(raster, side, northward) == 0.0) return
        if (kind[cell] == KIND_LAGOON && raster.gate[cell].toInt() != 0) {
          atGate = true
          return
        }
        if (kind[cell] == KIND_SEA) {
          atSea = true
          return
        }
        seen[cell] = true
        queue[count++] = cell
      }
      var next = 0
      while (next < count) {
        val cell = queue[next++]
        if (strip && !nearSea(cell)) strip = false
        if (cell + columns < size) visit(cell + columns, cell, true)
        if (cell >= columns) visit(cell - columns, cell - columns, true)
        if ((cell + 1) % columns != 0) visit(cell + 1, cell, false)
        if (cell % columns != 0) visit(cell - 1, cell - 1, false)
      }
      largest = max(largest, count)
      if (strip && atSea && atGate) strips += queue.copyOf(count)
    }
    // The largest water inside the outline is the lagoon, however near the sea.
    for (cells in strips) if (cells.size < largest) for (cell in cells) kind[cell] = KIND_SEA
  }

  private fun wallNear(raster: FlowRaster, reefTops: ByteArray, lat: Double, lon: Double, km: Double, frame: Frame): Boolean {
    val rowFrom = max(0, floor((lat - km / KM_PER_DEG_LAT - raster.south) / raster.stepLat).toInt())
    val rowTo = min(raster.rows - 1, floor((lat + km / KM_PER_DEG_LAT - raster.south) / raster.stepLat).toInt())
    val columnFrom = max(0, floor((lon - km / frame.kmLon - raster.west) / raster.stepLon).toInt())
    val columnTo = min(raster.columns - 1, floor((lon + km / frame.kmLon - raster.west) / raster.stepLon).toInt())
    for (row in rowFrom..rowTo) {
      for (column in columnFrom..columnTo) {
        val cell = row * raster.columns + column
        if (reefTops[cell].toInt() != 0 || raster.kind[cell] == KIND_LAND || (raster.shore?.get(cell)?.toInt() ?: 0) != 0) return true
      }
    }
    return false
  }

  /**
   * Opens each channel's passage through the reef tops (as lib/flow-raster.ts cutPassages), only where reef shuts the
   * middle line: a gap whose middle is open water both ways is open, and the reef its other lines meet is its banks.
   * Returns the sub-cells opened, on the finer grid; the cells they are in become gates (drawWalls).
   */
  private fun cutPassages(raster: FlowRaster, reefTops: ByteArray, channels: List<FlowChannel>, frame: Frame): ByteArray {
    val passage = ByteArray(raster.rows * raster.columns)
    val stepKm = CELL_KM / SHORE_SPLIT / 2
    for (site in channels) {
      if (!inRaster(raster, site.lat, site.lon)) continue
      val half = max(widthOf(site) / 2, PASSAGE_HALF_KM)
      val radians = site.headingDeg * PI / 180
      val he = sin(radians)
      val hn = cos(radians)
      val lanes = ceil(half / stepKm).toInt()
      val startKm = max(PASSAGE_START_KM, half)
      fun laneCells(across: Double, way: Int): List<Int> {
        val cells = ArrayList<Int>()
        var inReef = false
        var reefKm = 0.0
        var waterKm = 0.0
        var along = 0.0
        while (along <= startKm + PASSAGE_MAX_KM) {
          val east = way * along * he + across * hn
          val north = way * along * hn - across * he
          val cell = cellAt(raster, site.lat + north / KM_PER_DEG_LAT, site.lon + east / frame.kmLon)
          if (cell < 0 || raster.kind[cell] == KIND_LAND) break
          if (reefTops[cell].toInt() != 0) {
            inReef = true
            waterKm = 0.0
            cells.add(cell)
            reefKm += stepKm
            if (reefKm > PASSAGE_MAX_KM) break
          } else if (inReef) {
            waterKm += stepKm
            if (waterKm > PASSAGE_POOL_KM) break
          } else if (along > startKm) {
            break
          }
          along += stepKm
        }
        return cells
      }
      if (laneCells(0.0, 1).isEmpty() && laneCells(0.0, -1).isEmpty()) continue
      for (lane in -lanes..lanes) {
        val across = max(-half, min(half, lane * stepKm))
        for (way in intArrayOf(1, -1)) {
          for (cell in laneCells(across, way)) {
            passage[cell] = 1
          }
        }
      }
    }
    return passage
  }

  private fun lagoonScale(raster: FlowRaster, lagoon: Lagoon, channels: List<FlowChannel>, frame: Frame): Double {
    val ratios = ArrayList<Double>()
    for (channel in channels) {
      if (channel.band < SCALE_MIN_KNOTS) continue
      val radians = channel.headingDeg * PI / 180
      val inside =
        listOf(1, -1)
          .map { sign -> (channel.lat + sign * SCALE_AT_KM * cos(radians) / KM_PER_DEG_LAT) to (channel.lon + sign * SCALE_AT_KM * sin(radians) / frame.kmLon) }
          .filter { (lat, lon) ->
            val cell = cellAt(raster, lat, lon)
            cell >= 0 && raster.kind[cell] == KIND_LAGOON
          }
      if (inside.size != 1) continue
      val (lat, lon) = inside[0]
      val model = hypot(bilinear(lagoon.grid, lagoon.east, lat, lon), bilinear(lagoon.grid, lagoon.north, lat, lon))
      if (!(model > 0.02)) continue
      ratios += channel.knots * widthOf(channel) / (PI * SCALE_AT_KM) / model
    }
    if (ratios.isEmpty()) return DEFAULT_LAGOON_SCALE
    ratios.sort()
    val median = ratios[ratios.size / 2]
    return max(LAGOON_SCALE_MIN, min(LAGOON_SCALE_MAX, median))
  }

  private class Blend(size: Int) {
    val weight = FloatArray(size)
    val east = FloatArray(size)
    val north = FloatArray(size)
  }

  private fun addFans(raster: FlowRaster, channels: List<FlowChannel>, frame: Frame) {
    for (site in channels) {
      if (!inRaster(raster, site.lat, site.lon)) continue
      val half = widthOf(site) / 2
      val radians = site.headingDeg * PI / 180
      val he = sin(radians)
      val hn = cos(radians)
      forCellsNear(raster, site.lat, site.lon, FAN_KM, frame) { cell, dx, dy ->
        if (raster.kind[cell] == KIND_LAND) return@forCellsNear
        val r = hypot(dx, dy)
        if (r <= max(half, 0.15)) raster.gate[cell] = 1
        val along = dx * he + dy * hn
        if (site.areaM2 != null || along > 0 || r > FAN_KM) return@forCellsNear
        val speed = site.knots * half / max(r, half)
        val towardEast = if (r > 0) -dx / r else he
        val towardNorth = if (r > 0) -dy / r else hn
        val settle = smooth(1 - r / (2 * half))
        val fade = 1 - smooth(r / FAN_KM)
        val de = towardEast * (1 - settle) + he * settle
        val dn = towardNorth * (1 - settle) + hn * settle
        raster.vEast[cell] = (raster.vEast[cell] + speed * de * fade).toFloat()
        raster.vNorth[cell] = (raster.vNorth[cell] + speed * dn * fade).toFloat()
      }
    }
  }

  private fun jetBlend(raster: FlowRaster, channels: List<FlowChannel>, frame: Frame): Blend {
    val blend = Blend(raster.rows * raster.columns)
    for (site in channels) {
      if (!inRaster(raster, site.lat, site.lon)) continue
      val half0 = widthOf(site) / 2
      val radians = site.headingDeg * PI / 180
      val he = sin(radians)
      val hn = cos(radians)
      forCellsNear(raster, site.lat, site.lon, JET_DOWN_KM, frame) { cell, dx, dy ->
        if (raster.kind[cell] == KIND_LAND) return@forCellsNear
        val along = dx * he + dy * hn
        if (along < -half0 || along > JET_DOWN_KM) return@forCellsNear
        val across = -dx * hn + dy * he
        val s = max(0.0, along)
        val half = half0 + JET_SPREAD * s
        val ratio = across / half
        val weight = exp(-(ratio * ratio)) * (1 - smooth(s / JET_DOWN_KM)) * jetShare(site, raster.kind[cell], s)
        if (weight < 0.01) return@forCellsNear
        val speed = site.knots * sqrt(half0 / half)
        if (s < half0 && abs(across) < half0) raster.gate[cell] = 1
        blend.weight[cell] = (blend.weight[cell] + weight).toFloat()
        blend.east[cell] = (blend.east[cell] + weight * speed * he).toFloat()
        blend.north[cell] = (blend.north[cell] + weight * speed * hn).toFloat()
      }
    }
    return blend
  }

  /** How much of a solved channel's jet is laid over water deeper than its own (lib/flow-raster.ts jetShare). */
  private fun jetShare(channel: FlowChannel, kind: Byte, alongKm: Double): Double {
    val areaM2 = channel.areaM2 ?: return 1.0
    if (alongKm <= JET_FULL_KM) return 1.0
    return min(1.0, areaM2 / (widthOf(channel) * 1000) / (if (kind == KIND_LAGOON) FlowBalance.LAGOON_DEPTH_M else FlowBalance.SEA_DEPTH_M))
  }

  private fun applyBlend(raster: FlowRaster, blend: Blend) {
    for (cell in blend.weight.indices) {
      val total = blend.weight[cell].toDouble()
      if (total <= 0) continue
      val share = min(1.0, total)
      raster.vEast[cell] = (raster.vEast[cell] * (1 - share) + blend.east[cell] / total * share).toFloat()
      raster.vNorth[cell] = (raster.vNorth[cell] * (1 - share) + blend.north[cell] / total * share).toFloat()
    }
  }

  /** Makes land of the sea inside other atolls' outlines, and marks it as theirs. */
  private fun wallOffNeighbours(raster: FlowRaster, outlines: List<FlowRing>) {
    val own = raster.kind.copyOf()
    for (outline in outlines) fillRings(raster, raster.kind, listOf(outline), KIND_LAND)
    val neighbour = ByteArray(own.size)
    for (cell in own.indices) {
      if (own[cell] != KIND_SEA) raster.kind[cell] = own[cell] else if (raster.kind[cell] == KIND_LAND) neighbour[cell] = 1
    }
    raster.neighbour = neighbour
  }

  /** The outlines beside an atoll whose atolls are in the field and the openings on them (lib/flow-layer.ts atollsBeside), with the ocean's current. */
  fun besideOf(atolls: List<ApiFlowAtoll>, wayId: String, neighbours: List<FlowNeighbour>, arrows: Map<String, FlowVector>, sea: ApiFlowSea?): FlowBeside {
    val drawn = atolls.mapTo(HashSet()) { it.wayId }
    val outlines = neighbours.filter { it.wayId in drawn }.map { it.outline }
    if (outlines.isEmpty()) return FlowBeside(sea)
    val boxes = outlines.filter { it.size > 0 }.map { ApiFlowBox(it.lat.min(), it.lat.max(), it.lon.min(), it.lon.max()) }
    fun near(lat: Double, lon: Double) =
      boxes.any { lat >= it.south - BESIDE_DEG && lat <= it.north + BESIDE_DEG && lon >= it.west - BESIDE_DEG && lon <= it.east + BESIDE_DEG }
    val others = atolls.filter { it.wayId != wayId }
    return FlowBeside(
      sea,
      others.flatMap { gatesOf(it, arrows) }.filter { near(it.lat, it.lon) },
      others.flatMap { it.rim.orEmpty() }.filter { near(it.lat, it.lon) },
      outlines,
    )
  }

  /**
   * The open sea between the atolls (lib/flow-raster.ts buildSeaRaster): the ocean model's current ([sea]), or without
   * it every atoll's ring points blended, on cells of about 2 km; [land] (islands out there and the outlines' boxes) stops the water. Null with no points.
   */
  fun buildSeaRaster(points: List<ApiFlowOcean>, land: List<ApiFlowBox> = emptyList(), sea: ApiFlowSea? = null): FlowRaster? {
    if (points.isEmpty()) return null
    var south = Double.POSITIVE_INFINITY
    var north = Double.NEGATIVE_INFINITY
    var west = Double.POSITIVE_INFINITY
    var east = Double.NEGATIVE_INFINITY
    for (point in points) {
      south = min(south, point.lat)
      north = max(north, point.lat)
      west = min(west, point.lon)
      east = max(east, point.lon)
    }
    val frame = frameAt((south + north) / 2)
    val raster = emptyRaster("sea", padded(Box(south, north, west, east), SEA_REACH_KM, frame), frame, SEA_CELL_KM, MAX_SEA_CELLS, regional = true)
    val rows = raster.rows
    val columns = raster.columns
    for (item in land) {
      val rowFrom = max(0, floor((item.south - raster.south) / raster.stepLat).toInt())
      val rowTo = min(rows - 1, floor((item.north - raster.south) / raster.stepLat).toInt())
      val columnFrom = max(0, floor((item.west - raster.west) / raster.stepLon).toInt())
      val columnTo = min(columns - 1, floor((item.east - raster.west) / raster.stepLon).toInt())
      for (row in rowFrom..rowTo) for (column in columnFrom..columnTo) raster.kind[row * columns + column] = KIND_LAND
    }
    val out = DoubleArray(2)
    val seaAt = seaCurrent(sea, points, frame)
    for (row in 0 until rows) {
      val lat = raster.south + (row + 0.5) * raster.stepLat
      for (column in 0 until columns) {
        val cell = row * columns + column
        if (raster.kind[cell] == KIND_LAND) continue
        seaAt(lat, raster.west + (column + 0.5) * raster.stepLon, out)
        raster.vEast[cell] = out[0].toFloat()
        raster.vNorth[cell] = out[1].toFloat()
      }
    }
    return raster
  }

  private fun within(reach: ApiFlowBox, ocean: List<ApiFlowOcean>): List<ApiFlowOcean> =
    ocean.filter { it.lat >= reach.south && it.lat <= reach.north && it.lon >= reach.west && it.lon <= reach.east }

  /** The wall arrows of [walls] that a raster built now would read: those within its reach. */
  fun wallsFor(raster: FlowRaster, walls: List<FlowVector>): List<FlowVector> =
    raster.wallReach?.let { reach -> walls.filter { it.lat >= reach.south && it.lat <= reach.north && it.lon >= reach.west && it.lon <= reach.east } } ?: emptyList()

  /** The ocean points of [ocean] that [raster] would be built from, to tell whether a new field changes it. */
  fun oceanFor(raster: FlowRaster, ocean: List<ApiFlowOcean>): List<ApiFlowOcean> = raster.oceanReach?.let { within(it, ocean) } ?: emptyList()

  /** The cell index at a point, or -1 off the raster. */
  fun cellAt(raster: FlowRaster, lat: Double, lon: Double): Int {
    val rowAt = floor((lat - raster.south) / raster.stepLat)
    val columnAt = floor((lon - raster.west) / raster.stepLon)
    if (!(rowAt >= 0 && rowAt < raster.rows && columnAt >= 0 && columnAt < raster.columns)) return -1
    return rowAt.toInt() * raster.columns + columnAt.toInt()
  }

  /** On screen, speed goes as knots^SCREEN_EXPONENT: the factor to scale a velocity of [speed] knots by. */
  fun screenFactor(speed: Double): Double = if (speed > 1e-6) speed.pow(SCREEN_EXPONENT - 1) else 0.0

  /** Whether water moving from cell [from] to cell [to] must stop (lib/flow-raster.ts stopsBetween). */
  fun stopsBetween(raster: FlowRaster, from: Int, to: Int): Boolean =
    to < 0 ||
      raster.kind[to] == KIND_LAND ||
      (!raster.openRim && from >= 0 && raster.kind[from] != raster.kind[to] && raster.gate[from].toInt() == 0 && raster.gate[to].toInt() == 0) ||
      (raster.openRim && from >= 0 && landBetween(raster, from, to))

  private fun jsRound(value: Double): Int = floor(value + 0.5).toInt()

  /**
   * Whether the atoll's own land, or its outline where that is the wall (openRim unset), lies between a cell and one that
   * is its neighbour's: a long step at low zoom can span the reef and the whole strait.
   */
  internal fun ownWallBetween(raster: FlowRaster, from: Int, to: Int): Boolean =
    from >= 0 &&
      ((!raster.openRim && raster.kind[from] == KIND_LAGOON && raster.gate[from].toInt() == 0) || landBetween(raster, from, to, ownOnly = true))

  /** With [ownOnly], a neighbour's cells are not land. */
  private fun landBetween(raster: FlowRaster, from: Int, to: Int, ownOnly: Boolean = false): Boolean {
    fun isLand(cell: Int) = raster.kind[cell] == KIND_LAND && !(ownOnly && isNeighbour(raster, cell))
    val columns = raster.columns
    val row1 = from / columns
    val column1 = from - row1 * columns
    val row2 = to / columns
    val column2 = to - row2 * columns
    val steps = 2 * max(abs(row2 - row1), abs(column2 - column1))
    var lastRow = row1
    var lastColumn = column1
    for (step in 1..steps) {
      val t = step.toDouble() / steps
      val row = jsRound(row1 + (row2 - row1) * t)
      val column = jsRound(column1 + (column2 - column1) * t)
      if (isLand(row * columns + column)) return true
      if (row != lastRow && column != lastColumn) {
        if (isLand(lastRow * columns + column) || isLand(row * columns + lastColumn)) return true
      }
      lastRow = row
      lastColumn = column
    }
    return false
  }

  /** Whether two water cells meet at a side with no open part: a cell and the one north (or east) of it. */
  private fun shutSide(raster: FlowRaster, cell: Int, northward: Boolean): Boolean {
    val other = cell + (if (northward) raster.columns else 1)
    return raster.kind[cell] != KIND_LAND && raster.kind[other] != KIND_LAND && FlowBalance.openShare(raster, cell, northward) == 0.0
  }

  /**
   * Bilinear velocity (knots) at a point into [out] (east, north); false off the raster. Water behind a reef or an island
   * on the cells' own shore has no say (lib/flow-raster.ts velocityAt).
   */
  fun velocityAt(raster: FlowRaster, lat: Double, lon: Double, out: DoubleArray): Boolean {
    val y = (lat - raster.south) / raster.stepLat - 0.5
    val x = (lon - raster.west) / raster.stepLon - 0.5
    if (y < -0.5 || x < -0.5 || y > raster.rows - 0.5 || x > raster.columns - 0.5) return false
    val row = max(0, min(raster.rows - 2, floor(y).toInt()))
    val column = max(0, min(raster.columns - 2, floor(x).toInt()))
    val fy = max(0.0, min(1.0, y - row))
    val fx = max(0.0, min(1.0, x - column))
    val c00 = row * raster.columns + column
    val c01 = c00 + 1
    val c10 = c00 + raster.columns
    val c11 = c10 + 1
    val shore = raster.shore
    if (shore != null && c11 < shore.size && (shore[c00].toInt() != 0 || shore[c01].toInt() != 0 || shore[c10].toInt() != 0 || shore[c11].toInt() != 0)) {
      val north = fy >= 0.5
      val east = fx >= 0.5
      val own = if (north) (if (east) c11 else c10) else if (east) c01 else c00
      val beside = if (north) (if (east) c10 else c11) else if (east) c00 else c01
      val along = if (north) (if (east) c01 else c00) else if (east) c11 else c10
      val corner = if (north) (if (east) c00 else c01) else if (east) c10 else c11
      val toBeside = !shutSide(raster, if (north) c10 else c00, false)
      val toAlong = !shutSide(raster, if (east) c01 else c00, true)
      // Round a land cell there is no way.
      val toCorner =
        (toBeside && raster.kind[beside] != KIND_LAND && !shutSide(raster, if (east) c00 else c01, true)) ||
          (toAlong && raster.kind[along] != KIND_LAND && !shutSide(raster, if (north) c00 else c10, false))
      if (!toBeside || !toAlong || !toCorner) {
        val away = if (east) 1 - fx else fx
        val up = if (north) 1 - fy else fy
        val wOwn = (1 - away) * (1 - up)
        val wBeside = if (toBeside) away * (1 - up) else 0.0
        val wAlong = if (toAlong) (1 - away) * up else 0.0
        val wCorner = if (toCorner) away * up else 0.0
        val sum = wOwn + wBeside + wAlong + wCorner
        fun mixOpen(values: FloatArray) = (values[own] * wOwn + values[beside] * wBeside + values[along] * wAlong + values[corner] * wCorner) / sum
        out[0] = mixOpen(raster.vEast)
        out[1] = mixOpen(raster.vNorth)
        return true
      }
    }
    // A raster one cell high or wide reads past its edge, as the web's typed arrays do (NaN).
    fun mix(values: FloatArray): Double {
      fun v(index: Int) = if (index < values.size) values[index].toDouble() else Double.NaN
      return (v(c00) * (1 - fx) + v(c01) * fx) * (1 - fy) + (v(c10) * (1 - fx) + v(c11) * fx) * fy
    }
    out[0] = mix(raster.vEast)
    out[1] = mix(raster.vNorth)
    return true
  }

  /** Whether an atoll's raster (not the open sea's) covers a point. */
  internal fun coveredByAtoll(rasters: List<FlowRaster>, lat: Double, lon: Double): Boolean =
    rasters.any { !it.regional && cellAt(it, lat, lon) >= 0 }

  /** Whether another atoll's raster than [at] has its reef side (lagoon or land) at the point. */
  internal fun otherAtollSaysNotSea(rasters: List<FlowRaster>, at: Int, lat: Double, lon: Double): Boolean {
    for (other in rasters.indices) {
      if (other == at || rasters[other].regional) continue
      val cell = cellAt(rasters[other], lat, lon)
      // What it only has as its neighbour's is that one's to say.
      if (cell < 0 || isNeighbour(rasters[other], cell)) continue
      if (rasters[other].kind[cell] != KIND_SEA || landAt(rasters[other], lat, lon)) return true
    }
    return false
  }

  internal fun isNeighbour(raster: FlowRaster, cell: Int): Boolean = cell >= 0 && raster.neighbour?.get(cell)?.toInt() == 1

  /** How far a point is inside a raster's box, km (lib/flow-raster.ts depthIn). */
  private fun depthIn(raster: FlowRaster, lat: Double, lon: Double): Double {
    val kmLon = KM_PER_DEG_LON * cos(lat * PI / 180)
    return min(min((lat - raster.south) * KM_PER_DEG_LAT, (raster.north - lat) * KM_PER_DEG_LAT), min((lon - raster.west) * kmLon, (raster.east - lon) * kmLon))
  }

  /**
   * Another atoll's raster than [at] with open sea at the point and its own outline nearer by more than [byKm], or -1
   * (lib/flow-raster.ts nearerAtollSea): where two atolls' sea margins overlap, the nearer atoll draws the water.
   * Within WALL_BAND_KM of a reef the distance to each outline decides; farther out, the box the point is deepest in.
   */
  internal fun nearerAtollSea(rasters: List<FlowRaster>, at: Int, lat: Double, lon: Double, byKm: Double): Int {
    val ownEdge = edgeKmAt(rasters[at], lat, lon)
    var best = -1
    var bestEdge = if (ownEdge == null) Double.POSITIVE_INFINITY else ownEdge - byKm
    var bestDepth = if (ownEdge == null) depthIn(rasters[at], lat, lon) + byKm else Double.POSITIVE_INFINITY
    for (other in rasters.indices) {
      if (other == at || rasters[other].regional) continue
      val cell = cellAt(rasters[other], lat, lon)
      if (cell < 0 || rasters[other].kind[cell] != KIND_SEA || landAt(rasters[other], lat, lon)) continue
      val edge = edgeKmAt(rasters[other], lat, lon)
      if (edge != null) {
        if (edge < bestEdge) {
          best = other
          bestEdge = edge
          bestDepth = Double.POSITIVE_INFINITY
        }
      } else if (bestEdge == Double.POSITIVE_INFINITY) {
        val depth = depthIn(rasters[other], lat, lon)
        if (depth > bestDepth) {
          best = other
          bestDepth = depth
        }
      }
    }
    return best
  }

  /** A raster's distance to its own outline at a point, km, or null beyond WALL_BAND_KM (lib/flow-raster.ts edgeKmAt). */
  private fun edgeKmAt(raster: FlowRaster, lat: Double, lon: Double): Double? {
    val cell = cellAt(raster, lat, lon)
    val edge = raster.edge ?: return null
    if (cell < 0) return null
    val tenths = edge[cell].toInt() and 0xff
    return if (tenths == EDGE_FAR) null else tenths / 10.0
  }

  /** Another atoll's raster than [at] with its lagoon at the point behind an open rim; -1 when none. */
  internal fun openLagoonOf(rasters: List<FlowRaster>, at: Int, fromLat: Double, fromLon: Double, lat: Double, lon: Double): Int {
    for (other in rasters.indices) {
      val raster = rasters[other]
      if (other == at || raster.regional || !raster.openRim) continue
      val cell = cellAt(raster, lat, lon)
      if (cell < 0 || raster.kind[cell] != KIND_LAGOON) continue
      if (!stopsBetween(raster, cellAt(raster, fromLat, fromLon), cell)) return other
    }
    return -1
  }
}

/** A view on the map, in degrees. */
data class FlowView(val south: Double, val west: Double, val north: Double, val east: Double)

/**
 * Particles drifting through a set of rasters (lib/flow-raster.ts FlowParticles): positions are lat/lon, each with a
 * short trail of past positions. A particle is reborn somewhere new when it runs out of life, leaves every raster, or
 * goes off the view; it stops and fades out where the reef or an island stops the water.
 */
class FlowParticles(val count: Int, val trail: Int, private val random: () -> Double = Math::random) {
  val lat = DoubleArray(count)
  val lon = DoubleArray(count)
  val speed = FloatArray(count)
  val age = FloatArray(count)
  val life = FloatArray(count)
  /** Trail ring buffers: [trail] positions per particle, newest at [head]; [filled] is how many are set. */
  val trailLat = DoubleArray(count * trail)
  val trailLon = DoubleArray(count * trail)
  val head = IntArray(count)
  val filled = IntArray(count)
  private val rasterOf = IntArray(count) { -1 }
  private val velocity = DoubleArray(2)

  fun rasterOf(index: Int): Int = rasterOf[index]

  /** Places particle [index] at a random water point of the view on some raster, or upstream of a running channel. */
  fun spawn(index: Int, rasters: List<FlowRaster>, view: FlowView) {
    filled[index] = 0
    age[index] = 0f
    life[index] = (2 + random() * 5).toFloat()
    rasterOf[index] = -1
    if (random() < FlowField.FEED_SHARE && feed(index, rasters, view)) return
    for (attempt in 0 until 6) {
      val lat = view.south + random() * (view.north - view.south)
      val lon = view.west + random() * (view.east - view.west)
      for (at in rasters.indices) {
        val raster = rasters[at]
        val cell = FlowField.cellAt(raster, lat, lon)
        if (cell < 0 || FlowField.landAt(raster, lat, lon)) continue
        if (raster.regional && FlowField.coveredByAtoll(rasters, lat, lon)) break
        if (!raster.regional && FlowField.otherAtollSaysNotSea(rasters, at, lat, lon)) continue
        // On the sea where two atolls' margins overlap, the nearer atoll's raster.
        val nearer = if (!raster.regional && raster.kind[cell] == FlowField.KIND_SEA) FlowField.nearerAtollSea(rasters, at, lat, lon, 0.0) else -1
        this.lat[index] = lat
        this.lon[index] = lon
        rasterOf[index] = if (nearer >= 0) nearer else at
        pushTrail(index)
        return
      }
    }
  }

  private fun feed(index: Int, rasters: List<FlowRaster>, view: FlowView): Boolean {
    fun inView(jet: FlowJet) = jet.lat >= view.south && jet.lat <= view.north && jet.lon >= view.west && jet.lon <= view.east
    var total = 0.0
    for (raster in rasters) for (jet in raster.jets) if (inView(jet)) total += jet.widthKm
    if (!(total > 0)) return false
    var pick = random() * total
    for (at in rasters.indices) {
      for (jet in rasters[at].jets) {
        if (!inView(jet)) continue
        pick -= jet.widthKm
        if (pick > 0) continue
        val angle = PI + (random() - 0.5) * (2 * PI / 3)
        val distance = jet.widthKm / 2 + random() * FlowField.FEED_KM
        val along = distance * cos(angle)
        val across = distance * sin(angle)
        val kmLon = 111.32 * cos(jet.lat * PI / 180)
        val lat = jet.lat + (along * jet.north + across * jet.east) / 110.57
        val lon = jet.lon + (along * jet.east - across * jet.north) / kmLon
        val cell = FlowField.cellAt(rasters[at], lat, lon)
        if (cell < 0 || FlowField.landAt(rasters[at], lat, lon)) return false
        this.lat[index] = lat
        this.lon[index] = lon
        rasterOf[index] = at
        pushTrail(index)
        return true
      }
    }
    return false
  }

  private fun handOff(rasters: List<FlowRaster>, at: Int, lat: Double, lon: Double): Int {
    val fromRegional = rasters[at].regional
    var sea = -1
    for (other in rasters.indices) {
      if (other == at) continue
      val regional = rasters[other].regional
      if (regional && fromRegional) continue
      val cell = FlowField.cellAt(rasters[other], lat, lon)
      if (cell < 0 || rasters[other].kind[cell] != FlowField.KIND_SEA) continue
      if (!regional) return other
      sea = other
    }
    return sea
  }

  private fun pushTrail(index: Int) {
    val next = (head[index] + 1) % trail
    head[index] = next
    trailLat[index * trail + next] = lat[index]
    trailLon[index * trail + next] = lon[index]
    if (filled[index] < trail) filled[index] += 1
  }

  /** How visible particle [index] is now, 0 to 1: fading in after it appears and out before it goes. */
  fun opacity(index: Int): Double {
    val shownAge = age[index].toDouble()
    return max(0.0, min(min(1.0, shownAge / FADE_IN_S), (life[index] - shownAge) / FADE_OUT_S))
  }

  /** Forgets every trail (after the map jumps), keeping the particles where they are. */
  fun clearTrails() {
    for (index in 0 until count) {
      filled[index] = 0
      if (rasterOf[index] >= 0) pushTrail(index)
    }
  }

  /** Forgets every particle's raster, so each is placed again (after the rasters change). */
  fun reset() {
    rasterOf.fill(-1)
    filled.fill(0)
  }

  /**
   * Moves every particle [seconds] on: [degPerKnotSecond] turns knots into degrees of latitude per second on screen,
   * longitude scaled for the latitude. [record] adds the new position to the trail.
   */
  fun step(seconds: Double, rasters: List<FlowRaster>, view: FlowView, degPerKnotSecond: Double, record: Boolean) {
    val lonScale = 1 / cos((view.south + view.north) / 2 * PI / 180)
    for (index in 0 until count) {
      val at = rasterOf[index]
      age[index] = (age[index] + seconds).toFloat()
      if (at < 0 || at >= rasters.size || age[index] > life[index]) {
        spawn(index, rasters, view)
        continue
      }
      val raster = rasters[at]
      val lat = this.lat[index]
      val lon = this.lon[index]
      if (!FlowField.velocityAt(raster, lat, lon, velocity)) {
        spawn(index, rasters, view)
        continue
      }
      val speed = hypot(velocity[0], velocity[1])
      this.speed[index] = speed.toFloat()
      val screen = FlowField.screenFactor(speed)
      val ve = velocity[0] * screen
      val vn = velocity[1] * screen
      val nextLat = lat + vn * degPerKnotSecond * seconds
      val nextLon = lon + ve * degPerKnotSecond * lonScale * seconds
      val from = FlowField.cellAt(raster, lat, lon)
      val to = FlowField.cellAt(raster, nextLat, nextLon)
      val intoNeighbour = FlowField.isNeighbour(raster, to)
      val handed =
        if (raster.regional || to < 0) {
          handOff(rasters, at, nextLat, nextLon)
        } else if ((intoNeighbour && !FlowField.ownWallBetween(raster, from, to)) || (raster.kind[to] == FlowField.KIND_SEA && !FlowField.stopsBetween(raster, from, to))) {
          FlowField.openLagoonOf(rasters, at, lat, lon, nextLat, nextLon)
        } else {
          -1
        }
      // An islet on the step stops it whichever raster marks it: the one handed to, or the one being left.
      val handedShore = handed >= 0 &&
        (FlowField.shoreBetween(rasters[handed], lat, lon, nextLat, nextLon) || FlowField.shoreBetween(raster, lat, lon, nextLat, nextLon, intoNeighbour))
      if (handed >= 0 && !handedShore) {
        rasterOf[index] = handed
        this.lat[index] = nextLat
        this.lon[index] = nextLon
        if (record) pushTrail(index)
        continue
      }
      val intoOther =
        (raster.regional && FlowField.coveredByAtoll(rasters, nextLat, nextLon)) ||
          (!raster.regional && to >= 0 && raster.kind[to] == FlowField.KIND_SEA && FlowField.otherAtollSaysNotSea(rasters, at, nextLat, nextLon))
      if (handedShore || FlowField.stopsBetween(raster, from, to) || intoOther || FlowField.shoreBetween(raster, lat, lon, nextLat, nextLon)) {
        life[index] = min(life[index].toDouble(), age[index] + FADE_OUT_S).toFloat()
        this.speed[index] = 0f
        continue
      }
      if (nextLat < view.south || nextLat > view.north || nextLon < view.west || nextLon > view.east) {
        spawn(index, rasters, view)
        continue
      }
      // Out on the sea between two atolls, past the middle: onto the nearer one's raster, which has its walls.
      if (!raster.regional && raster.kind[to] == FlowField.KIND_SEA) {
        val nearer = FlowField.nearerAtollSea(rasters, at, nextLat, nextLon, FlowField.HAND_OVER_KM)
        if (nearer >= 0) rasterOf[index] = nearer
      }
      this.lat[index] = nextLat
      this.lon[index] = nextLon
      if (record) pushTrail(index)
    }
  }

  private companion object {
    const val FADE_IN_S = 0.5
    const val FADE_OUT_S = 0.7
  }
}
