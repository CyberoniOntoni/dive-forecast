package app.fiftybar.divecurrent.domain

import app.fiftybar.divecurrent.data.api.ApiFlowRim
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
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
  private const val LAGOON_DEPTH_M = 40.0
  private const val SEA_DEPTH_M = 60.0
  private const val MOUTH_REACH_KM = 0.4
  private const val MOUTH_DEPTH_KM = 0.35
  private const val MOUTH_DEPTH_MIN_M = 8.0
  private const val MOUTH_DEPTH_MAX_M = 80.0
  private const val EDGE_KM = 2.0
  private const val TOP_KNOTS = 4.0
  private const val POOL_MIN_M3S = 5.0
  /** The web's Math.SQRT2. */
  private const val SQRT2 = 1.4142135623730951

  private class Opening(val lat: Double, val lon: Double, val halfKm: Double, val inflowM3s: Double, val areaM2: Double)

  /** One cell side on the outline between a sea and a lagoon cell; [inward] is 1 where north or east of it is the lagoon. */
  private class Mouth(val northward: Boolean, val at: Int, val inward: Int, val lengthM: Double, val opening: Int)

  private class Mouths(val mouths: List<Mouth>, val lengths: DoubleArray, val widths: DoubleArray)

  /** Balances [raster] in place (lib/flow-balance.ts balanceFlow). Does nothing when no opening reaches it. */
  fun balance(raster: FlowRaster, channels: List<FlowChannel>, rim: List<ApiFlowRim>) {
    val rows = raster.rows
    val columns = raster.columns
    val kind = raster.kind
    val size = rows * columns
    val kmLon = (raster.stepLat / raster.stepLon) * KM_PER_DEG_LAT
    val cellM = raster.stepLat * KM_PER_DEG_LAT * 1000
    val openings = ArrayList<Opening>()
    for (channel in channels) {
      val areaM2 = channel.areaM2 ?: continue
      openings += Opening(channel.lat, channel.lon, channel.widthKm / 2, ((if (channel.inward == true) 1 else -1) * channel.knots * areaM2) / KNOTS_PER_MS, areaM2)
    }
    for (stretch in rim) {
      openings +=
        Opening(stretch.lat, stretch.lon, stretch.lengthM / 2000, (stretch.knots * stretch.lengthM * stretch.depthM) / KNOTS_PER_MS, stretch.lengthM * stretch.depthM)
    }
    val found = findMouths(raster, openings, kmLon, cellM)
    val mouths = found.mouths
    if (mouths.isEmpty()) return

    val depth = DoubleArray(size) { if (kind[it] == FlowField.KIND_LAGOON) LAGOON_DEPTH_M else SEA_DEPTH_M }
    val reachCells = ceil((MOUTH_DEPTH_KM * 1000) / cellM).toInt()
    for (mouth in mouths) {
      val own = min(MOUTH_DEPTH_MAX_M, max(MOUTH_DEPTH_MIN_M, openings[mouth.opening].areaM2 / found.widths[mouth.opening]))
      val row = mouth.at / columns
      val column = mouth.at % columns
      for (r in max(0, row - reachCells)..min(rows - 1, row + reachCells)) {
        for (c in max(0, column - reachCells)..min(columns - 1, column + reachCells)) {
          if ((r - row) * (r - row) + (c - column) * (c - column) <= reachCells * reachCells) depth[r * columns + c] = own
        }
      }
    }

    val fluxNorth = DoubleArray(size)
    val fluxEast = DoubleArray(size)
    val easeNorth = DoubleArray(size)
    val easeEast = DoubleArray(size)
    fun sideDepth(a: Int, b: Int) = (2 * depth[a] * depth[b]) / (depth[a] + depth[b])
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
      val share = (opening.inflowM3s * mouth.lengthM) / found.lengths[mouth.opening]
      (if (mouth.northward) fluxNorth else fluxEast)[mouth.at] = mouth.inward * share
      if (!counted[mouth.opening]) inflow += opening.inflowM3s
      counted[mouth.opening] = true
    }

    val lagoonCells = kind.count { it == FlowField.KIND_LAGOON }
    val lift = inflow / lagoonCells
    val need = DoubleArray(size)
    for (cell in 0 until size) {
      if (kind[cell] == FlowField.KIND_LAND) continue
      if (kind[cell] == FlowField.KIND_LAGOON) need[cell] += lift
      need[cell] += fluxNorth[cell] + fluxEast[cell]
      if (cell + columns < size) need[cell + columns] -= fluxNorth[cell]
      if ((cell + 1) % columns != 0) need[cell + 1] -= fluxEast[cell]
    }
    val open = DoubleArray(size)
    for (row in 0 until rows) {
      for (column in 0 until columns) {
        val cell = row * columns + column
        if (kind[cell] != FlowField.KIND_SEA) continue
        if (row == 0 || row == rows - 1 || column == 0 || column == columns - 1) open[cell] = 2 * SEA_DEPTH_M
      }
    }
    drainPools(kind, rows, columns, easeNorth, easeEast, open, need)
    val pressure = solvePressure(Level(rows, columns, easeNorth, easeEast, open), need)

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
      val sidesNorth = max(1, (if (northOpen) 1 else 0) + (if (southOpen) 1 else 0))
      val sidesEast = max(1, (if (eastOpen) 1 else 0) + (if (westOpen) 1 else 0))
      val vNorth = ((if (northOpen) north[cell] else 0.0) + (if (southOpen) north[below] else 0.0)) / sidesNorth
      val vEast = ((if (eastOpen) east[cell] else 0.0) + (if (westOpen) east[left] else 0.0)) / sidesEast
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

  private fun findMouths(raster: FlowRaster, list: List<Opening>, kmLon: Double, sideM: Double): Mouths {
    val rows = raster.rows
    val columns = raster.columns
    val found = ArrayList<Mouth>()
    val sums = DoubleArray(list.size)
    val northSums = DoubleArray(list.size)
    val eastSums = DoubleArray(list.size)
    fun add(cell: Int, other: Int, northward: Boolean) {
      val a = raster.kind[cell]
      val b = raster.kind[other]
      if (a == b || a == FlowField.KIND_LAND || b == FlowField.KIND_LAND) return
      val lat = raster.south + ((cell / columns) + (if (northward) 1.0 else 0.5)) * raster.stepLat
      val lon = raster.west + ((cell % columns) + (if (northward) 0.5 else 1.0)) * raster.stepLon
      var best = -1
      var bestKm = MOUTH_REACH_KM
      list.forEachIndexed { index, opening ->
        val dy = (opening.lat - lat) * KM_PER_DEG_LAT
        val dx = (opening.lon - lon) * kmLon
        val km = sqrt(dx * dx + dy * dy) - opening.halfKm
        if (km < bestKm) {
          best = index
          bestKm = km
        }
      }
      if (best < 0) return
      val inward = if (b == FlowField.KIND_LAGOON) 1 else -1
      found += Mouth(northward, cell, inward, sideM, best)
      (if (northward) northSums else eastSums)[best] += inward * sideM
      sums[best] += sideM
    }
    for (row in 0 until rows) {
      for (column in 0 until columns) {
        val cell = row * columns + column
        if (row + 1 < rows) add(cell, cell + columns, true)
        if (column + 1 < columns) add(cell, cell + 1, false)
      }
    }
    val widths = DoubleArray(list.size) { max(sums[it] / SQRT2, sqrt(northSums[it] * northSums[it] + eastSums[it] * eastSums[it])) }
    return Mouths(found, sums, widths)
  }

  private class Pool(val cells: IntArray, val kind: Byte, val surplus: Double, val open: Boolean)

  /** Hands a shut-in pool's surplus on to the main water (lib/flow-balance.ts drainPools). */
  private fun drainPools(kind: ByteArray, rows: Int, columns: Int, easeNorth: DoubleArray, easeEast: DoubleArray, open: DoubleArray, need: DoubleArray) {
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

  private const val TOLERANCE = 1e-4
  private const val MAX_ROUNDS = 80
  private const val COARSE_GAIN = 1.6
  private const val COARSEST_CELLS = 64
  private const val COARSEST_SWEEPS = 20

  private class Level(val rows: Int, val columns: Int, val easeNorth: DoubleArray, val easeEast: DoubleArray, val open: DoubleArray) {
    val size = rows * columns
    val diagonal =
      DoubleArray(size) { cell ->
        open[cell] + easeNorth[cell] + easeEast[cell] + (if (cell >= columns) easeNorth[cell - columns] else 0.0) + (if (cell % columns != 0) easeEast[cell - 1] else 0.0)
      }
    val x = DoubleArray(size)
    val b = DoubleArray(size)
    val r = DoubleArray(size)

    /** What a cell's neighbours give it: each open side's ease times the value across it. */
    fun around(values: DoubleArray, cell: Int): Double {
      var sum = 0.0
      if (cell < (rows - 1) * columns) sum += easeNorth[cell] * values[cell + columns]
      if (cell >= columns) sum += easeNorth[cell - columns] * values[cell - columns]
      val column = cell % columns
      if (column != columns - 1) sum += easeEast[cell] * values[cell + 1]
      if (column != 0) sum += easeEast[cell - 1] * values[cell - 1]
      return sum
    }

    fun apply(values: DoubleArray, out: DoubleArray) {
      for (cell in 0 until size) out[cell] = if (diagonal[cell] > 0) diagonal[cell] * values[cell] - around(values, cell) else 0.0
    }
  }

  /** Conjugate gradients, each round first smoothed over ever coarser grids (lib/flow-balance.ts solvePressure). */
  private fun solvePressure(grid: Level, need: DoubleArray): DoubleArray {
    val size = need.size
    val levels = coarsen(grid)
    val x = DoubleArray(size)
    val r = DoubleArray(size)
    var start = 0.0
    for (cell in 0 until size) {
      r[cell] = if (grid.diagonal[cell] > 0) -need[cell] else 0.0
      start += r[cell] * r[cell]
    }
    if (!(start > 0)) return x
    val p = DoubleArray(size)
    val ap = DoubleArray(size)
    var rz = 0.0
    for (round in 0 until MAX_ROUNDS) {
      r.copyInto(grid.b)
      cycle(levels, 0)
      val z = grid.x
      var next = 0.0
      for (cell in 0 until size) next += r[cell] * z[cell]
      val beta = if (round == 0) 0.0 else next / rz
      rz = next
      for (cell in 0 until size) p[cell] = z[cell] + beta * p[cell]
      grid.apply(p, ap)
      var pap = 0.0
      for (cell in 0 until size) pap += p[cell] * ap[cell]
      if (!(pap > 0)) break
      val alpha = rz / pap
      var left = 0.0
      for (cell in 0 until size) {
        x[cell] += alpha * p[cell]
        r[cell] -= alpha * ap[cell]
        left += r[cell] * r[cell]
      }
      if (left <= TOLERANCE * TOLERANCE * start) break
    }
    return x
  }

  private fun coarsen(grid: Level): List<Level> {
    val levels = arrayListOf(grid)
    while (true) {
      val fine = levels.last()
      if (fine.size <= COARSEST_CELLS || fine.rows < 3 || fine.columns < 3) return levels
      val rows = (fine.rows + 1) / 2
      val columns = (fine.columns + 1) / 2
      val easeNorth = DoubleArray(rows * columns)
      val easeEast = DoubleArray(rows * columns)
      val open = DoubleArray(rows * columns)
      for (row in 0 until fine.rows) {
        for (column in 0 until fine.columns) {
          val cell = row * fine.columns + column
          val block = (row shr 1) * columns + (column shr 1)
          open[block] += fine.open[cell]
          if (row and 1 == 1) easeNorth[block] += fine.easeNorth[cell]
          if (column and 1 == 1) easeEast[block] += fine.easeEast[cell]
        }
      }
      levels += Level(rows, columns, easeNorth, easeEast, open)
    }
  }

  /** Solves level [at] for its b roughly, into its x: one sweep down, the coarser grids, the same sweep back. */
  private fun cycle(levels: List<Level>, at: Int) {
    val level = levels[at]
    val x = level.x
    val b = level.b
    val diagonal = level.diagonal
    val columns = level.columns
    x.fill(0.0)
    val sweeps = if (at == levels.size - 1) COARSEST_SWEEPS else 1
    repeat(sweeps) { for (cell in 0 until level.size) if (diagonal[cell] > 0) x[cell] = (b[cell] + level.around(x, cell)) / diagonal[cell] }
    if (at < levels.size - 1) {
      val coarse = levels[at + 1]
      coarse.b.fill(0.0)
      level.apply(x, level.r)
      for (cell in 0 until level.size) {
        if (diagonal[cell] > 0) coarse.b[((cell / columns) shr 1) * coarse.columns + ((cell % columns) shr 1)] += b[cell] - level.r[cell]
      }
      cycle(levels, at + 1)
      for (cell in 0 until level.size) {
        if (diagonal[cell] > 0) x[cell] += COARSE_GAIN * coarse.x[((cell / columns) shr 1) * coarse.columns + ((cell % columns) shr 1)]
      }
    }
    repeat(sweeps) { for (cell in level.size - 1 downTo 0) if (diagonal[cell] > 0) x[cell] = (b[cell] + level.around(x, cell)) / diagonal[cell] }
  }
}
