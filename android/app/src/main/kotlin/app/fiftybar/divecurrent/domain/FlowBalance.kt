package app.fiftybar.divecurrent.domain

import app.fiftybar.divecurrent.data.api.ApiFlowRim
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/*
 * Makes an atoll's raster one body of moving water, ported from the web's lib/flow-balance.ts, whose comments explain
 * it: each channel and open stretch carries the water its solved lagoon gives it, nothing runs through reef or land, and
 * what flows into a cell flows out of it, but for the tide lifting the lagoon. The same steps in the same order, with
 * only + - * / and sqrt, so FlowFieldTest can hold it to the web's numbers. Change both together.
 */
internal object FlowBalance {
  private const val KM_PER_DEG_LAT = 110.57
  private const val KNOTS_PER_MS = 1.94384
  const val LAGOON_DEPTH_M = 40.0
  const val SEA_DEPTH_M = 60.0
  private const val MOUTH_REACH_KM = 0.4
  private const val FAR_MOUTH_KM = 1.5
  private const val MOUTH_DEPTH_KM = 0.35
  private const val MOUTH_DEPTH_MIN_M = 8.0
  private const val MOUTH_DEPTH_MAX_M = 80.0
  private const val EDGE_KM = 2.0
  private const val TOP_KNOTS = 6.0
  private const val POOL_MIN_M3S = 5.0
  /** The web's Math.SQRT2. */
  private const val SQRT2 = 1.4142135623730951
  /** Sub-cells a side of a cell in [FlowRaster.shore]. */
  private const val SPLIT = 4
  private const val STRAIGHT_SHARE = 0.65

  private class Opening(val lat: Double, val lon: Double, val halfKm: Double, val inflowM3s: Double, val areaM2: Double)

  /** One cell side on the outline between a sea and a lagoon cell; [inward] is 1 where north or east of it is the lagoon. */
  private class Mouth(val northward: Boolean, val at: Int, val inward: Int, val lengthM: Double, val opening: Int)

  /** The way into the lagoon through a mouth, a unit vector, and the mouth's width across it, metres. */
  private class Way(val north: Double, val east: Double, val lengthM: Double)

  private class Mouths(val mouths: List<Mouth>, val lengths: DoubleArray, val widths: DoubleArray, val ways: List<Way?>)

  /** How much of a cell's north (or east) side is open water on both sides of it, 0 to 1 (lib/flow-balance.ts openShare). */
  private fun openShare(raster: FlowRaster, cell: Int, northward: Boolean): Double {
    val shore = raster.shore ?: return 1.0
    val here = shore[cell].toInt() and 0xFFFF
    val there = shore[cell + (if (northward) raster.columns else 1)].toInt() and 0xFFFF
    if (here == 0 && there == 0) return 1.0
    var open = 0
    for (at in 0 until SPLIT) {
      val mine = if (northward) (SPLIT - 1) * SPLIT + at else at * SPLIT + SPLIT - 1
      val theirs = if (northward) at else at * SPLIT
      if (here and (1 shl mine) == 0 && there and (1 shl theirs) == 0) open += 1
    }
    return open.toDouble() / SPLIT
  }

  private fun openingsOf(channels: List<FlowChannel>, rim: List<ApiFlowRim>): List<Opening> {
    val openings = ArrayList<Opening>()
    for (channel in channels) {
      val areaM2 = channel.areaM2 ?: continue
      openings += Opening(channel.lat, channel.lon, channel.widthKm / 2, ((if (channel.inward == true) 1 else -1) * channel.knots * areaM2) / KNOTS_PER_MS, areaM2)
    }
    for (stretch in rim) {
      openings +=
        Opening(stretch.lat, stretch.lon, stretch.lengthM / 2000, (stretch.knots * stretch.lengthM * stretch.depthM) / KNOTS_PER_MS, stretch.lengthM * stretch.depthM)
    }
    return openings
  }

  /**
   * Balances [raster] in place (lib/flow-balance.ts balanceFlow). Does nothing when no opening reaches it. A
   * neighbouring atoll ([FlowRaster.neighbour]) takes water in and lets it out at its own openings ([beside]).
   */
  fun balance(raster: FlowRaster, channels: List<FlowChannel>, rim: List<ApiFlowRim>, beside: FlowBeside = FlowBeside()) {
    val rows = raster.rows
    val columns = raster.columns
    val kind = raster.kind
    val size = rows * columns
    val kmLon = (raster.stepLat / raster.stepLon) * KM_PER_DEG_LAT
    val cellM = raster.stepLat * KM_PER_DEG_LAT * 1000
    val own = openingsOf(channels, rim)
    val ownMouths = findMouths(raster, own, kmLon, cellM, neighbours = false)
    if (ownMouths.mouths.isEmpty()) return
    // Only those on the raster: one past its edge would take the nearest side it finds here.
    val theirs =
      if (raster.neighbour == null) {
        emptyList()
      } else {
        openingsOf(beside.channels, beside.rim).filter { it.lat >= raster.south && it.lat <= raster.north && it.lon >= raster.west && it.lon <= raster.east }
      }
    val other = findMouths(raster, theirs, kmLon, cellM, neighbours = true)
    // The cells either side of the atoll's own mouths, which carry what the balance gives them.
    val crossing = ByteArray(size)
    for (mouth in ownMouths.mouths) {
      crossing[mouth.at] = 1
      crossing[mouth.at + (if (mouth.northward) columns else 1)] = 1
    }
    raster.mouth = crossing
    if (other.mouths.isNotEmpty()) {
      // The cells round their mouths: the water there is not turned off their outline.
      val pass = ByteArray(size)
      for (mouth in other.mouths) {
        for (cell in intArrayOf(mouth.at, mouth.at + (if (mouth.northward) columns else 1))) {
          val row = cell / columns
          val column = cell % columns
          for (r in max(0, row - 1)..min(rows - 1, row + 1)) for (c in max(0, column - 1)..min(columns - 1, column + 1)) pass[r * columns + c] = 1
        }
      }
      raster.neighbourPass = pass
    }
    val openings = own + theirs
    val found =
      Mouths(
        ownMouths.mouths + other.mouths.map { Mouth(it.northward, it.at, it.inward, it.lengthM, it.opening + own.size) },
        ownMouths.lengths + other.lengths,
        ownMouths.widths + other.widths,
        ownMouths.ways + other.ways,
      )
    val mouths = found.mouths

    val depth = DoubleArray(size) { if (kind[it] == FlowField.KIND_LAGOON) LAGOON_DEPTH_M else SEA_DEPTH_M }
    val reachCells = ceil((MOUTH_DEPTH_KM * 1000) / cellM).toInt()
    for (mouth in mouths) {
      val deep = min(MOUTH_DEPTH_MAX_M, max(MOUTH_DEPTH_MIN_M, openings[mouth.opening].areaM2 / found.widths[mouth.opening]))
      val row = mouth.at / columns
      val column = mouth.at % columns
      for (r in max(0, row - reachCells)..min(rows - 1, row + reachCells)) {
        for (c in max(0, column - reachCells)..min(columns - 1, column + reachCells)) {
          if ((r - row) * (r - row) + (c - column) * (c - column) <= reachCells * reachCells) depth[r * columns + c] = deep
        }
      }
    }

    val fluxNorth = DoubleArray(size)
    val fluxEast = DoubleArray(size)
    val easeNorth = DoubleArray(size)
    val easeEast = DoubleArray(size)
    fun sideDepth(a: Int, b: Int) = ((2 * depth[a] * depth[b]) / (depth[a] + depth[b])) * openShare(raster, a, b - a == columns)
    for (row in 0 until rows) {
      for (column in 0 until columns) {
        val cell = row * columns + column
        if (kind[cell] == FlowField.KIND_LAND) continue
        if (row + 1 < rows && kind[cell + columns] == kind[cell]) {
          easeNorth[cell] = sideDepth(cell, cell + columns)
          fluxNorth[cell] = (easeNorth[cell] * cellM * (raster.vNorth[cell].toDouble() + raster.vNorth[cell + columns].toDouble())) / 2 / KNOTS_PER_MS
        }
        if (column + 1 < columns && kind[cell + 1] == kind[cell]) {
          easeEast[cell] = sideDepth(cell, cell + 1)
          fluxEast[cell] = (easeEast[cell] * cellM * (raster.vEast[cell].toDouble() + raster.vEast[cell + 1].toDouble())) / 2 / KNOTS_PER_MS
        }
      }
    }
    var inflow = 0.0
    val counted = BooleanArray(openings.size)
    for (mouth in mouths) {
      val opening = openings[mouth.opening]
      // Each side of a slanted mouth passes water by how much it faces the mouth's way.
      val way = found.ways[mouth.opening]
      val facing = if (way != null) mouth.inward * (if (mouth.northward) way.north else way.east) else 1.0
      val share = (opening.inflowM3s * mouth.lengthM * facing) / (way?.lengthM ?: found.lengths[mouth.opening])
      (if (mouth.northward) fluxNorth else fluxEast)[mouth.at] += mouth.inward * share
      if (!counted[mouth.opening] && mouth.opening < own.size) inflow += opening.inflowM3s
      counted[mouth.opening] = true
    }

    val lagoonCells = kind.count { it == FlowField.KIND_LAGOON }
    val lift = inflow / lagoonCells
    val need = DoubleArray(size)
    for (cell in 0 until size) {
      if (kind[cell] == FlowField.KIND_LAGOON) need[cell] += lift
      need[cell] += fluxNorth[cell] + fluxEast[cell]
      if (cell + columns < size) need[cell + columns] -= fluxNorth[cell]
      if ((cell + 1) % columns != 0) need[cell + 1] -= fluxEast[cell]
    }
    // What a neighbour takes in or lets out is its own lagoon's.
    for (cell in 0 until size) if (kind[cell] == FlowField.KIND_LAND) need[cell] = 0.0
    val open = DoubleArray(size)
    for (row in 0 until rows) {
      for (column in 0 until columns) {
        val cell = row * columns + column
        if (kind[cell] != FlowField.KIND_SEA) continue
        if (row == 0 || row == rows - 1 || column == 0 || column == columns - 1) open[cell] = 2 * SEA_DEPTH_M
      }
    }
    drainPools(kind, rows, columns, easeNorth, easeEast, open, need, fluxNorth, fluxEast, crossing)
    val pressure = solvePressure(Grid(rows, columns, easeNorth, easeEast, open), need)

    fun speed(flux: Double, sideM: Double) = (flux * KNOTS_PER_MS) / (sideM * cellM)
    val north = DoubleArray(size)
    val east = DoubleArray(size)
    val mouthNorth = BooleanArray(size)
    val mouthEast = BooleanArray(size)
    for (mouth in mouths) (if (mouth.northward) mouthNorth else mouthEast)[mouth.at] = true
    for (cell in 0 until size) {
      if (easeNorth[cell] > 0) north[cell] = speed(fluxNorth[cell] + easeNorth[cell] * (pressure[cell] - pressure[cell + columns]), easeNorth[cell])
      else if (mouthNorth[cell]) north[cell] = speed(fluxNorth[cell], sideDepth(cell, cell + columns))
      if (easeEast[cell] > 0) east[cell] = speed(fluxEast[cell] + easeEast[cell] * (pressure[cell] - pressure[cell + 1]), easeEast[cell])
      else if (mouthEast[cell]) east[cell] = speed(fluxEast[cell], sideDepth(cell, cell + 1))
    }
    for (cell in 0 until size) {
      if (kind[cell] == FlowField.KIND_LAND) continue
      val row = cell / columns
      val column = cell % columns
      val below = cell - columns
      val left = if (column == 0) -1 else cell - 1
      val northOpen = easeNorth[cell] > 0 || mouthNorth[cell]
      val southOpen = below >= 0 && (easeNorth[below] > 0 || mouthNorth[below])
      val eastOpen = easeEast[cell] > 0 || mouthEast[cell]
      val westOpen = left >= 0 && (easeEast[left] > 0 || mouthEast[left])
      val inFromEdge = ((min(min(row, rows - 1 - row), min(column, columns - 1 - column)) + 0.5) * cellM) / 1000 / EDGE_KM
      val share = if (kind[cell] == FlowField.KIND_SEA && inFromEdge < 1) inFromEdge else 1.0
      val shareN = if (northOpen) openShare(raster, cell, true) else 0.0
      val shareS = if (southOpen) openShare(raster, below, true) else 0.0
      val shareE = if (eastOpen) openShare(raster, cell, false) else 0.0
      val shareW = if (westOpen) openShare(raster, left, false) else 0.0
      val vNorth = if (shareN + shareS > 0) (north[cell] * shareN + (if (below >= 0) north[below] * shareS else 0.0)) / (shareN + shareS) else 0.0
      val vEast = if (shareE + shareW > 0) (east[cell] * shareE + (if (left >= 0) east[left] * shareW else 0.0)) / (shareE + shareW) else 0.0
      raster.vNorth[cell] = (vNorth * share + raster.vNorth[cell].toDouble() * (1 - share)).toFloat()
      raster.vEast[cell] = (vEast * share + raster.vEast[cell].toDouble() * (1 - share)).toFloat()
      val ownNorth = raster.vNorth[cell].toDouble()
      val ownEast = raster.vEast[cell].toDouble()
      val fast = sqrt(ownNorth * ownNorth + ownEast * ownEast) / TOP_KNOTS
      if (fast > 1) {
        raster.vNorth[cell] = (ownNorth / fast).toFloat()
        raster.vEast[cell] = (ownEast / fast).toFloat()
      }
    }
  }

  private fun findMouths(raster: FlowRaster, list: List<Opening>, kmLon: Double, sideM: Double, neighbours: Boolean): Mouths {
    val rows = raster.rows
    val columns = raster.columns
    val sides = ArrayList<Mouth>()
    val lats = ArrayList<Double>()
    val lons = ArrayList<Double>()
    fun awayKm(opening: Opening, lat: Double, lon: Double): Double {
      val dy = (opening.lat - lat) * KM_PER_DEG_LAT
      val dx = (opening.lon - lon) * kmLon
      return sqrt(dx * dx + dy * dy) - opening.halfKm
    }
    // A neighbour's sides are the sea's with its cells, taken as its lagoon.
    fun kindOf(at: Int): Byte =
      if (!neighbours) raster.kind[at] else if (FlowField.isNeighbour(raster, at)) FlowField.KIND_LAGOON else if (raster.kind[at] != FlowField.KIND_SEA) FlowField.KIND_LAND else FlowField.KIND_SEA
    fun add(cell: Int, other: Int, northward: Boolean) {
      val a = kindOf(cell)
      val b = kindOf(other)
      if (a == b || a == FlowField.KIND_LAND || b == FlowField.KIND_LAND) return
      val openM = sideM * openShare(raster, cell, northward)
      if (openM == 0.0) return
      val lat = raster.south + ((cell / columns) + (if (northward) 1.0 else 0.5)) * raster.stepLat
      val lon = raster.west + ((cell % columns) + (if (northward) 0.5 else 1.0)) * raster.stepLon
      var best = -1
      var bestKm = MOUTH_REACH_KM
      list.forEachIndexed { index, opening ->
        val km = awayKm(opening, lat, lon)
        if (km < bestKm) {
          best = index
          bestKm = km
        }
      }
      sides += Mouth(northward, cell, if (b == FlowField.KIND_LAGOON) 1 else -1, openM, best)
      lats += lat
      lons += lon
    }
    for (row in 0 until rows) {
      for (column in 0 until columns) {
        val cell = row * columns + column
        if (row + 1 < rows) add(cell, cell + columns, true)
        if (column + 1 < columns) add(cell, cell + 1, false)
      }
    }
    // An opening left with no side takes the nearest ones, as many as it is wide, from no neighbour more than half of
    // what that had (lib/flow-balance.ts findMouths).
    val had = IntArray(list.size)
    for (side in sides) if (side.opening >= 0) had[side.opening] += 1
    val left = had.copyOf()
    list.forEachIndexed { index, opening ->
      if (had[index] > 0) return@forEachIndexed
      val near =
        sides.indices
          .map { it to awayKm(opening, lats[it], lons[it]) }
          .filter { it.second < FAR_MOUTH_KM }
          .sortedWith(compareBy({ it.second }, { it.first }))
      val wanted = max(1, floor(2000 * opening.halfKm / sideM + 0.5).toInt())
      var taken = 0
      for ((at, _) in near) {
        if (taken >= wanted) break
        val side = sides[at]
        val owner = side.opening
        if (owner >= 0 && (had[owner] == 0 || 2 * (left[owner] - 1) < had[owner])) continue
        if (owner >= 0) left[owner] -= 1
        sides[at] = Mouth(side.northward, side.at, side.inward, side.lengthM, index)
        taken += 1
      }
      near.firstOrNull()?.takeIf { taken == 0 }?.let { (at, _) -> sides += sides[at].let { Mouth(it.northward, it.at, it.inward, it.lengthM, index) } }
    }
    val found = sides.filter { it.opening >= 0 }
    val sums = DoubleArray(list.size)
    val northSums = DoubleArray(list.size)
    val eastSums = DoubleArray(list.size)
    for (mouth in found) {
      (if (mouth.northward) northSums else eastSums)[mouth.opening] += mouth.inward * mouth.lengthM
      sums[mouth.opening] += mouth.lengthM
    }
    val widths = DoubleArray(list.size) { max(sums[it] / SQRT2, sqrt(northSums[it] * northSums[it] + eastSums[it] * eastSums[it])) }
    val ways =
      list.indices.map { index ->
        val lengthM = sqrt(northSums[index] * northSums[index] + eastSums[index] * eastSums[index])
        if (lengthM > STRAIGHT_SHARE * sums[index]) Way(northSums[index] / lengthM, eastSums[index] / lengthM, lengthM) else null
      }
    return Mouths(found, sums, widths, ways)
  }

  private class Pool(val cells: IntArray, val kind: Byte, val surplus: Double, val open: Boolean)

  /** Hands a shut-in pool's surplus on to the main water (lib/flow-balance.ts drainPools). */
  private fun drainPools(kind: ByteArray, rows: Int, columns: Int, easeNorth: DoubleArray, easeEast: DoubleArray, open: DoubleArray, need: DoubleArray, fluxNorth: DoubleArray, fluxEast: DoubleArray, mouth: ByteArray) {
    val size = rows * columns
    val pool = IntArray(size) { -1 }
    val pools = ArrayList<Pool>()
    val queue = IntArray(size)
    var head: Int
    var tail: Int
    for (start in 0 until size) {
      if (kind[start] == FlowField.KIND_LAND || pool[start] >= 0) continue
      val id = pools.size
      var surplus = 0.0
      var atEdge = false
      head = 0
      tail = 0
      queue[tail++] = start
      pool[start] = id
      fun visit(next: Int, ease: Double) {
        if (!(ease > 0) || pool[next] >= 0) return
        pool[next] = id
        queue[tail++] = next
      }
      while (head < tail) {
        val cell = queue[head++]
        surplus -= need[cell]
        if (open[cell] > 0) atEdge = true
        if (cell + columns < size) visit(cell + columns, easeNorth[cell])
        if (cell >= columns) visit(cell - columns, easeNorth[cell - columns])
        if ((cell + 1) % columns != 0) visit(cell + 1, easeEast[cell])
        if (cell % columns != 0) visit(cell - 1, easeEast[cell - 1])
      }
      pools += Pool(queue.copyOf(tail), kind[start], surplus, atEdge)
    }
    var main = -1
    pools.forEachIndexed { id, item -> if (item.kind == FlowField.KIND_LAGOON && (main < 0 || item.cells.size > pools[main].cells.size)) main = id }
    val from = IntArray(size)
    val seen = IntArray(size) { -1 }
    for ((id, item) in pools.withIndex()) {
      if (id == main || item.open) continue
      // Nothing drives the water in it but what crosses its own mouth.
      if (item.cells.none { mouth[it].toInt() == 1 }) for (cell in item.cells) {
        if (easeNorth[cell] > 0) {
          need[cell] -= fluxNorth[cell]
          need[cell + columns] += fluxNorth[cell]
          fluxNorth[cell] = 0.0
        }
        if (easeEast[cell] > 0) {
          need[cell] -= fluxEast[cell]
          need[cell + 1] += fluxEast[cell]
          fluxEast[cell] = 0.0
        }
      }
      if (abs(item.surplus) >= POOL_MIN_M3S) {
        head = 0
        tail = 0
        for (cell in item.cells) {
          seen[cell] = id
          from[cell] = cell
          queue[tail++] = cell
        }
        var reached = -1
        fun visit(next: Int, origin: Int) {
          if (reached >= 0 || seen[next] == id) return
          seen[next] = id
          from[next] = origin
          queue[tail++] = next
          if (if (item.kind == FlowField.KIND_LAGOON) pool[next] == main else pool[next] >= 0 && pools[pool[next]].open) reached = next
        }
        while (head < tail && reached < 0) {
          val cell = queue[head++]
          if (cell + columns < size) visit(cell + columns, from[cell])
          if (cell >= columns) visit(cell - columns, from[cell])
          if ((cell + 1) % columns != 0) visit(cell + 1, from[cell])
          if (cell % columns != 0) visit(cell - 1, from[cell])
        }
        if (reached >= 0) {
          need[from[reached]] += item.surplus
          need[reached] -= item.surplus
          continue
        }
      }
      for (cell in item.cells) need[cell] += item.surplus / item.cells.size
    }
    if (main >= 0) {
      val cells = pools[main].cells
      var sum = 0.0
      for (cell in cells) sum += need[cell]
      for (cell in cells) need[cell] -= sum / cells.size
    }
  }

  /** What divers meet in a pass over the mean speed of its section (lib/flow-balance.ts SECTION_TO_CORE). */
  const val SECTION_TO_CORE = 3.65
  private const val CORE_KM_MIN = 0.6
  private const val STILL_KNOTS = 0.05
  private const val CORE_KM_MAX = 1.5

  /**
   * Draws the core of each solved channel at what divers meet there, fading to the water's mean speed away from its gap,
   * never faster than the channel's own core, or, where the water runs along the gap, at the band's speed a report moved
   * it to (lib/flow-balance.ts showCores).
   */
  fun showCores(raster: FlowRaster, channels: List<FlowChannel>) {
    val rows = raster.rows
    val columns = raster.columns
    val kmLon = raster.stepLat / raster.stepLon * KM_PER_DEG_LAT
    val owner = arrayOfNulls<FlowChannel>(rows * columns)
    val core = DoubleArray(rows * columns)
    val depth = DoubleArray(rows * columns)
    for (channel in channels) {
      if (channel.areaM2 == null) continue
      val fadeKm = min(CORE_KM_MAX, max(CORE_KM_MIN, channel.widthKm))
      val reachKm = channel.widthKm / 2 + fadeKm
      val coreKnots = channel.coreKnots ?: (SECTION_TO_CORE * channel.knots)
      val firstRow = max(0, floor((channel.lat - reachKm / KM_PER_DEG_LAT - raster.south) / raster.stepLat).toInt())
      val lastRow = min(rows - 1, floor((channel.lat + reachKm / KM_PER_DEG_LAT - raster.south) / raster.stepLat).toInt())
      val firstColumn = max(0, floor((channel.lon - reachKm / kmLon - raster.west) / raster.stepLon).toInt())
      val lastColumn = min(columns - 1, floor((channel.lon + reachKm / kmLon - raster.west) / raster.stepLon).toInt())
      for (row in firstRow..lastRow) {
        for (column in firstColumn..lastColumn) {
          val cell = row * columns + column
          if (raster.kind[cell] == FlowField.KIND_LAND) continue
          val dy = (raster.south + (row + 0.5) * raster.stepLat - channel.lat) * KM_PER_DEG_LAT
          val dx = (raster.west + (column + 0.5) * raster.stepLon - channel.lon) * kmLon
          val away = max(0.0, sqrt(dx * dx + dy * dy) - channel.widthKm / 2) / fadeKm
          if (away >= 1) continue
          val inside = 1 - away * away * (3 - 2 * away)
          if (inside < depth[cell] || (inside == depth[cell] && coreKnots <= core[cell])) continue
          depth[cell] = inside
          owner[cell] = channel
          core[cell] = coreKnots
        }
      }
    }
    for (cell in owner.indices) {
      val channel = owner[cell] ?: continue
      val north = raster.vNorth[cell].toDouble()
      val east = raster.vEast[cell].toDouble()
      val speed = sqrt(north * north + east * east)
      if (!(speed > 0)) continue
      fun quicker(most: Double, knots: Double) = max(1.0, min(min((1 + (most - 1) * depth[cell]) * speed, knots), TOP_KNOTS) / speed)
      var factor = quicker(SECTION_TO_CORE, SECTION_TO_CORE * channel.knots)
      if (channel.coreKnots != null) {
        val most = channel.coreKnots / max(channel.knots, STILL_KNOTS)
        val moved = if (most < 1) 1 + (most - 1) * depth[cell] else quicker(most, channel.coreKnots)
        factor += (moved - factor) * alongGap(north / speed, east / speed, channel.headingDeg)
      }
      raster.vNorth[cell] = (north * factor).toFloat()
      raster.vEast[cell] = (east * factor).toFloat()
    }
  }

  /** How far water running this way (a unit vector) runs along a gap: 1 within 45° of its line, down to 0 square across it. */
  private fun alongGap(north: Double, east: Double, headingDeg: Double): Double {
    val heading = Math.toRadians(headingDeg)
    val along = north * cos(heading) + east * sin(heading)
    return min(1.0, 2 * along * along)
  }

  private const val TOLERANCE = 1e-3
  private const val MAX_ROUNDS = 80
  private const val COARSE_GAIN = 1.6
  private const val COARSEST_CELLS = 64
  private const val COARSEST_SWEEPS = 20

  private class Grid(val rows: Int, val columns: Int, val easeNorth: DoubleArray, val easeEast: DoubleArray, val open: DoubleArray)

  /**
   * A grid with a closed cell round it, so that every cell has four neighbours: cell (row, column) is at
   * (row + 1) * stride + column + 1. [cells] are those water moves in, in order, and [parents] the coarser grid's cell
   * each is in.
   */
  private class Level(grid: Grid) {
    val stride = grid.columns + 2
    private val size = (grid.rows + 2) * stride
    val easeNorth = DoubleArray(size)
    val easeEast = DoubleArray(size)
    val diagonal = DoubleArray(size)
    val x = DoubleArray(size)
    val b = DoubleArray(size)
    val r = DoubleArray(size)
    val cells: IntArray
    val parents: IntArray

    init {
      val list = IntArray(grid.rows * grid.columns)
      var count = 0
      for (row in 0 until grid.rows) {
        for (column in 0 until grid.columns) {
          val from = row * grid.columns + column
          val cell = (row + 1) * stride + column + 1
          easeNorth[cell] = grid.easeNorth[from]
          easeEast[cell] = grid.easeEast[from]
          diagonal[cell] = grid.open[from] + easeNorth[cell] + easeEast[cell] + easeNorth[cell - stride] + easeEast[cell - 1]
          if (diagonal[cell] > 0) {
            list[count] = cell
            count += 1
          }
        }
      }
      cells = list.copyOf(count)
      parents = IntArray(count)
    }
  }

  /** Conjugate gradients, each round first smoothed over ever coarser grids (lib/flow-balance.ts solvePressure). */
  private fun solvePressure(grid: Grid, need: DoubleArray): DoubleArray {
    val pressure = DoubleArray(need.size)
    val levels = coarsen(grid)
    val fine = levels[0]
    val cells = fine.cells
    val size = fine.x.size
    val x = DoubleArray(size)
    val r = DoubleArray(size)
    fun own(cell: Int) = (cell / fine.stride - 1) * grid.columns + cell % fine.stride - 1
    var start = 0.0
    for (cell in cells) {
      r[cell] = -need[own(cell)]
      start += r[cell] * r[cell]
    }
    if (start <= 0) return pressure
    val p = DoubleArray(size)
    val ap = DoubleArray(size)
    var rz = 0.0
    for (round in 0 until MAX_ROUNDS) {
      r.copyInto(fine.b)
      cycle(levels, 0)
      val z = fine.x
      var next = 0.0
      for (cell in cells) next += r[cell] * z[cell]
      val beta = if (round == 0) 0.0 else next / rz
      rz = next
      for (cell in cells) p[cell] = z[cell] + beta * p[cell]
      apply(fine, p, ap)
      var pap = 0.0
      for (cell in cells) pap += p[cell] * ap[cell]
      if (pap <= 0) break
      val alpha = rz / pap
      var left = 0.0
      for (cell in cells) {
        x[cell] += alpha * p[cell]
        r[cell] -= alpha * ap[cell]
        left += r[cell] * r[cell]
      }
      if (left <= TOLERANCE * TOLERANCE * start) break
    }
    for (cell in cells) pressure[own(cell)] = x[cell]
    return pressure
  }

  private fun coarsen(grid: Grid): List<Level> {
    val levels = ArrayList<Level>()
    var fine = grid
    while (true) {
      val level = Level(fine)
      levels.add(level)
      if (fine.rows * fine.columns <= COARSEST_CELLS || fine.rows < 3 || fine.columns < 3) return levels
      val rows = (fine.rows + 1) / 2
      val columns = (fine.columns + 1) / 2
      val coarse = Grid(rows, columns, DoubleArray(rows * columns), DoubleArray(rows * columns), DoubleArray(rows * columns))
      for (row in 0 until fine.rows) {
        for (column in 0 until fine.columns) {
          val cell = row * fine.columns + column
          val block = (row shr 1) * columns + (column shr 1)
          coarse.open[block] += fine.open[cell]
          // Only the sides between two blocks: those inside one join cells that move as one.
          if (row and 1 == 1) coarse.easeNorth[block] += fine.easeNorth[cell]
          if (column and 1 == 1) coarse.easeEast[block] += fine.easeEast[cell]
        }
      }
      for (index in level.cells.indices) {
        val row = level.cells[index] / level.stride - 1
        val column = level.cells[index] % level.stride - 1
        level.parents[index] = ((row shr 1) + 1) * (columns + 2) + (column shr 1) + 1
      }
      fine = coarse
    }
  }

  private fun apply(level: Level, x: DoubleArray, out: DoubleArray) {
    val stride = level.stride
    val easeNorth = level.easeNorth
    val easeEast = level.easeEast
    val diagonal = level.diagonal
    for (cell in level.cells) {
      out[cell] =
        diagonal[cell] * x[cell] -
          (easeNorth[cell] * x[cell + stride] + easeNorth[cell - stride] * x[cell - stride] + easeEast[cell] * x[cell + 1] + easeEast[cell - 1] * x[cell - 1])
    }
  }

  /** Each cell in turn at what its neighbours and its need ask of it. */
  private fun sweep(level: Level, back: Boolean) {
    val stride = level.stride
    val cells = level.cells
    val easeNorth = level.easeNorth
    val easeEast = level.easeEast
    val diagonal = level.diagonal
    val x = level.x
    val b = level.b
    for (step in cells.indices) {
      val cell = cells[if (back) cells.size - 1 - step else step]
      x[cell] =
        (b[cell] + easeNorth[cell] * x[cell + stride] + easeNorth[cell - stride] * x[cell - stride] + easeEast[cell] * x[cell + 1] + easeEast[cell - 1] * x[cell - 1]) /
          diagonal[cell]
    }
  }

  /** Solves level [at] for its `b` roughly, into its `x`: one sweep, the coarser grids, the same sweep back. */
  private fun cycle(levels: List<Level>, at: Int) {
    val level = levels[at]
    val cells = level.cells
    level.x.fill(0.0)
    if (at == levels.size - 1) {
      repeat(COARSEST_SWEEPS) { sweep(level, back = false) }
      repeat(COARSEST_SWEEPS) { sweep(level, back = true) }
      return
    }
    sweep(level, back = false)
    apply(level, level.x, level.r)
    val coarse = levels[at + 1]
    coarse.b.fill(0.0)
    for (index in cells.indices) coarse.b[level.parents[index]] += level.b[cells[index]] - level.r[cells[index]]
    cycle(levels, at + 1)
    for (index in cells.indices) level.x[cells[index]] += COARSE_GAIN * coarse.x[level.parents[index]]
    sweep(level, back = true)
  }
}
