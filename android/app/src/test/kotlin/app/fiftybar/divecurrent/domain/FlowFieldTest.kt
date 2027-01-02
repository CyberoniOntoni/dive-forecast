package app.fiftybar.divecurrent.domain

import app.fiftybar.divecurrent.data.api.ApiFlowAtoll
import app.fiftybar.divecurrent.data.api.ApiFlowBox
import app.fiftybar.divecurrent.data.api.ApiFlowGap
import app.fiftybar.divecurrent.data.api.ApiFlowOcean
import app.fiftybar.divecurrent.data.api.ApiFlowRim
import app.fiftybar.divecurrent.data.api.ApiFlowSea
import app.fiftybar.divecurrent.data.api.ApiFlowShapes
import app.fiftybar.divecurrent.data.api.ApiJson
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlinx.serialization.Serializable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The port held to the web: android/app/src/test/resources/flow-golden.json is what lib/flow-raster.ts and gatesOf
 * build from one real outline and a made-up hour of flow (scripts/flow-golden.ts; tests/flow-golden.test.ts keeps it
 * true to the web code). Cells are compared in thousandths of a knot, with room for the last bit of a sine.
 */
class FlowFieldTest {
  @Serializable private data class Arrow(val id: String, val lat: Double, val lon: Double, val headingDeg: Double, val knots: Double)

  @Serializable
  private data class Shapes(val outline: List<List<Double>>, val islands: List<List<List<Double>>>, val reefs: List<List<List<Long>>>)

  @Serializable private data class Input(val atoll: ApiFlowAtoll, val shapes: Shapes, val arrows: List<Arrow>, val land: List<ApiFlowBox>)

  @Serializable
  private data class Raster(
    val south: Double,
    val west: Double,
    val north: Double,
    val east: Double,
    val stepLat: Double,
    val stepLon: Double,
    val rows: Int,
    val columns: Int,
    val openRim: Boolean,
    val kind: String,
    val gate: String,
    val shore: List<Int>? = null,
    val vEast: List<Int>,
    val vNorth: List<Int>,
    val jets: List<FlowJet>,
  )

  @Serializable private data class Particles(val lat: List<Double>, val lon: List<Double>, val raster: List<Int>, val filled: List<Int>, val speed: List<Double>)

  @Serializable private data class Wall(val lat: Double, val lon: Double, val headingDeg: Double, val knots: Double)

  @Serializable
  private data class Output(val gates: List<FlowChannel>, val walls: List<Wall>, val raster: Raster, val sea: Raster, val particles: Particles)

  @Serializable private data class Beside(val channels: List<FlowChannel>, val rim: List<ApiFlowRim>)

  /**
   * The same outline and arrows in a solved lagoon (FlowBalance): its gaps with their sections, and its open rim. The sea
   * is the ocean model's grid, and a neighbouring atoll with openings of its own reaches into the sea margin.
   */
  @Serializable
  private data class Solved(
    val gaps: List<ApiFlowGap>,
    val rim: List<ApiFlowRim>,
    val gates: List<FlowChannel>,
    val neighbours: List<List<List<Double>>>,
    val sea: ApiFlowSea,
    val beside: Beside,
    val raster: Raster,
  )

  @Serializable private data class Anchor(val scale: Double, val x: Double, val y: Double)

  @Serializable
  private data class PlanktonOut(
    val anchor: Anchor,
    val columns: Int,
    val rows: Int,
    val share: Double,
    val wet: String,
    val shut: String,
    val knots: List<Int>,
    val vx: List<Int>,
    val vy: List<Int>,
    val motes: List<List<Int>>,
  )

  @Serializable private data class Golden(val input: Input, val output: Output, val solved: Solved, val plankton: PlanktonOut)

  private val golden: Golden by lazy {
    val text = javaClass.classLoader!!.getResource("flow-golden.json")!!.readText()
    ApiJson.decodeFromString(Golden.serializer(), text)
  }

  private val shapes by lazy {
    val s = golden.input.shapes
    FlowShapes.of(ApiFlowShapes(wayId = golden.input.atoll.wayId, outline = s.outline, islands = s.islands, reefs = s.reefs))
  }

  private val arrows by lazy { golden.input.arrows.associate { it.id to FlowVector(it.lat, it.lon, it.headingDeg, it.knots) } }

  private val gates by lazy { FlowField.gatesOf(golden.input.atoll, arrows) }

  private val walls by lazy { FlowField.wallsOf(listOf(golden.input.atoll), arrows) }

  private val raster by lazy { FlowField.buildFlowRaster(golden.input.atoll, shapes, gates, golden.input.atoll.ocean, walls) }

  private val sea by lazy { FlowField.buildSeaRaster(golden.input.atoll.ocean, golden.input.land + golden.input.atoll.box!!)!! }

  /** The web's goldenRandom: Numerical Recipes' LCG on 32 bits. */
  private fun goldenRandom(seed: Long): () -> Double {
    var state = seed and 0xffffffffL
    return {
      state = (state * 1664525L + 1013904223L) and 0xffffffffL
      state / 4294967296.0
    }
  }

  private fun thousandths(value: Float) = Math.floor(value.toDouble() * 1000 + 0.5).toInt()

  private fun assertRaster(name: String, expected: Raster, actual: FlowRaster) {
    assertEquals("$name rows", expected.rows, actual.rows)
    assertEquals("$name columns", expected.columns, actual.columns)
    assertEquals("$name south", expected.south, actual.south, 1e-12)
    assertEquals("$name west", expected.west, actual.west, 1e-12)
    assertEquals("$name north", expected.north, actual.north, 1e-12)
    assertEquals("$name east", expected.east, actual.east, 1e-12)
    assertEquals("$name stepLat", expected.stepLat, actual.stepLat, 1e-15)
    assertEquals("$name openRim", expected.openRim, actual.openRim)
    val kind = actual.kind.joinToString("") { it.toString() }
    val gate = actual.gate.joinToString("") { it.toString() }
    assertEquals("$name kind", expected.kind, kind)
    assertEquals("$name gate", expected.gate, gate)
    assertEquals("$name shore", expected.shore, actual.shore?.map { it.toInt() and 0xFFFF })
    var worst = 0
    for (cell in 0 until actual.rows * actual.columns) {
      worst = maxOf(worst, abs(thousandths(actual.vEast[cell]) - expected.vEast[cell]), abs(thousandths(actual.vNorth[cell]) - expected.vNorth[cell]))
    }
    assertTrue("$name velocities off by $worst thousandths of a knot", worst <= 1)
  }

  @Test
  fun `the gates take a pinned channel's band and way along its gap, and add the pass in no gap`() {
    assertEquals(golden.output.gates.size, gates.size)
    golden.output.gates.zip(gates).forEach { (expected, actual) ->
      assertEquals(expected.lat, actual.lat, 1e-12)
      assertEquals(expected.lon, actual.lon, 1e-12)
      assertEquals(expected.headingDeg, actual.headingDeg, 1e-12)
      assertEquals(expected.knots, actual.knots, 1e-12)
      assertEquals(expected.widthKm, actual.widthKm, 1e-12)
    }
  }

  @Test
  fun `the wall pins are the atoll's wall sites with an arrow, as the web's wallsOf`() {
    assertEquals(golden.output.walls.map { FlowVector(it.lat, it.lon, it.headingDeg, it.knots) }, walls)
    assertEquals(golden.output.walls, golden.output.walls.distinct())
    assertTrue(walls.isNotEmpty())
  }

  @Test
  fun `builds the atoll's raster as the web does, with reef tops, islands, gates, fans, jets and the lagoon scale`() {
    assertRaster("atoll", golden.output.raster, raster)
    assertEquals(golden.output.raster.jets.size, raster.jets.size)
    golden.output.raster.jets.zip(raster.jets).forEach { (expected, actual) ->
      assertEquals(expected.east, actual.east, 1e-12)
      assertEquals(expected.north, actual.north, 1e-12)
      assertEquals(expected.widthKm, actual.widthKm, 1e-12)
    }
  }

  @Test
  fun `makes a solved lagoon one body of water as the web does`() {
    val atoll = golden.input.atoll.copy(gaps = golden.solved.gaps, rim = golden.solved.rim)
    val solvedGates = FlowField.gatesOf(atoll, arrows)
    assertEquals(golden.solved.gates.map { listOf(it.knots, it.headingDeg, it.areaM2, it.inward) }, solvedGates.map { listOf(it.knots, it.headingDeg, it.areaM2, it.inward) })
    val s = golden.solved
    val beside = FlowBeside(s.sea, s.beside.channels, s.beside.rim, s.neighbours.map { FlowRing.of(it) })
    assertRaster("solved", s.raster, FlowField.buildFlowRaster(atoll, shapes, solvedGates, atoll.ocean, walls, beside))
  }

  @Test
  fun `walls off only the atolls beside it that are in this hour's field`() {
    val here = golden.input.atoll
    val beside = FlowNeighbour("beside", FlowRing.of(golden.solved.neighbours.first()))
    val (lat, lon) = golden.solved.neighbours.first().first()
    val there = here.copy(wayId = "beside", gaps = emptyList(), channels = emptyList(), rim = listOf(ApiFlowRim(lat, lon, 500.0, 15.0, 0.3)))
    val both = FlowField.besideOf(listOf(here, there), here.wayId, listOf(beside), arrows, null)
    assertEquals(listOf(beside.outline), both.outlines)
    assertEquals(there.rim, both.rim)
    // Left out this hour: no raster draws its water, so the sea runs over it.
    assertEquals(FlowBeside(), FlowField.besideOf(listOf(here), here.wayId, listOf(beside), arrows, null))
  }

  @Test
  fun `builds the open sea between the atolls as the web does`() {
    assertRaster("sea", golden.output.sea, sea)
  }

  @Test
  fun `particles spawn, drift, pass between the rasters and stop at the reef as on the web`() {
    val expected = golden.output.particles
    val flock = FlowParticles(expected.lat.size, 16, goldenRandom(20261128))
    val rasters = listOf(raster, sea)
    val view = FlowView(raster.south - 0.1, raster.west - 0.1, raster.north + 0.1, raster.east + 0.1)
    // tests/flow-golden.ts: 12 steps of 0.05 s, 0.03° a knot-second, the trail every other step.
    for (step in 0 until 12) flock.step(0.05, rasters, view, 0.03, step % 2 == 1)
    for (index in 0 until flock.count) {
      assertEquals("particle $index raster", expected.raster[index], flock.rasterOf(index))
      assertEquals("particle $index lat", expected.lat[index], flock.lat[index], 1e-9)
      assertEquals("particle $index lon", expected.lon[index], flock.lon[index], 1e-9)
      assertEquals("particle $index trail", expected.filled[index], flock.filled[index])
      assertEquals("particle $index speed", expected.speed[index], flock.speed[index].toDouble(), 1e-5)
    }
  }

  @Test
  fun `the plankton's water and motes are the web's`() {
    val expected = golden.plankton
    val anchor = MapAnchor(expected.anchor.scale, expected.anchor.x, expected.anchor.y)
    val grid = WaterSampler(listOf(raster, sea), 0.0, 0.0, 360.0, 480.0, anchor).sample()
    assertEquals(expected.columns, grid.columns)
    assertEquals(expected.rows, grid.rows)
    assertEquals(expected.share, grid.share, 1e-9)
    assertEquals(expected.wet, grid.wet.joinToString(""))
    assertEquals(expected.shut, grid.shut.joinToString(""))
    fun assertSevenths(name: String, wanted: List<Int>, actual: FloatArray, within: Double) =
      wanted.forEachIndexed { at, value -> assertEquals("$name $at", value.toDouble(), actual[at * 7] * 1000.0, within) }
    assertSevenths("knots", expected.knots, grid.knots, 1.5)
    assertSevenths("vx", expected.vx, grid.vx, 5.0)
    assertSevenths("vy", expected.vy, grid.vy, 5.0)
    val view = DpView(60.0, 80.0, 240.0, 320.0)
    val motes = Motes(expected.motes.size, FlowPlankton.sameChance())
    motes.fill(grid, view)
    repeat(30) { motes.step(0.05, grid, view) }
    expected.motes.forEachIndexed { index, mote ->
      mote.forEachIndexed { at, value -> assertEquals("mote $index number $at", value.toDouble(), motes.numbers[index * Motes.NUMBERS + at] * 1000.0, 5.0) }
    }
  }

  @Test
  fun `a particle running off an atoll's grid with no open sea to take it is placed again, not read off the grid`() {
    // The open sea not built yet: a particle leaving the atoll's grid has nowhere to go (a crash on the phone).
    val flock = FlowParticles(300, 16, goldenRandom(7))
    val rasters = listOf(raster)
    val view = FlowView(raster.south - 0.2, raster.west - 0.2, raster.north + 0.2, raster.east + 0.2)
    for (step in 0 until 400) flock.step(0.05, rasters, view, 0.3, step % 2 == 1)
    for (index in 0 until flock.count) assertTrue(flock.rasterOf(index) in -1..0)
  }

  @Test
  fun `reads the lagoon vectors as signed byte pairs in steps of a fortieth of a knot, and refuses text that is not base64`() {
    // [1, -2] and [127, -128]: base64 of 01 FE 7F 80.
    val (east, north) = FlowField.decodeVectors("Af5/gA==")!!
    assertEquals(0.025f, east[0])
    assertEquals(-0.05f, north[0])
    assertEquals(3.175f, east[1])
    assertEquals(-3.2f, north[1])
    assertNull(FlowField.decodeVectors("not base64!"))
  }

  @Test
  fun `a raster with no reef tops keeps the outline as the wall but for the gates`() {
    val square = listOf(listOf(4.0, 73.0), listOf(4.0, 73.1), listOf(4.1, 73.1), listOf(4.1, 73.0), listOf(4.0, 73.0))
    val atoll = ApiFlowAtoll(wayId = "1", ocean = listOf(ApiFlowOcean(3.95, 73.05, 0.5, 0.0)), gaps = listOf(ApiFlowGap(4.0, 73.05, 300.0, 0.0, 1.6)))
    val plain = FlowField.buildFlowRaster(atoll, FlowShapes.of(ApiFlowShapes(wayId = "1", outline = square)), FlowField.gatesOf(atoll, emptyMap()))
    assertFalse(plain.openRim)
    val inside = FlowField.cellAt(plain, 4.05, 73.05)
    val outside = FlowField.cellAt(plain, 3.95, 73.02)
    assertEquals(FlowField.KIND_LAGOON, plain.kind[inside])
    assertEquals(FlowField.KIND_SEA, plain.kind[outside])
    // Across the outline away from the gap, the water stops; through the gap it goes on.
    assertTrue(FlowField.stopsBetween(plain, FlowField.cellAt(plain, 3.999, 73.02), FlowField.cellAt(plain, 4.001, 73.02)))
    assertFalse(FlowField.stopsBetween(plain, FlowField.cellAt(plain, 3.9995, 73.05), FlowField.cellAt(plain, 4.0005, 73.05)))
  }

  /** 12 ocean points on a ring of [km] round a centre, all running ([east], [north]) knots (lib/flow-raster.test.ts ringOf). */
  private fun ringOf(lat: Double, lon: Double, km: Double, east: Double, north: Double): List<ApiFlowOcean> =
    (0 until 12).map { index ->
      val angle = index / 12.0 * 2 * PI
      ApiFlowOcean(lat + km * cos(angle) / 110.57, lon + km * sin(angle) / 111, east, north)
    }

  private fun northAt(raster: FlowRaster, lat: Double, lon: Double): Double {
    val out = DoubleArray(2)
    assertTrue(FlowField.velocityAt(raster, lat, lon, out))
    return out[1]
  }

  @Test
  fun `keeps a wall pin's turn near it when the atoll has no along-reef samples, as the web does`() {
    val rim = listOf(listOf(3.9, 73.4), listOf(3.9, 73.6), listOf(4.1, 73.6), listOf(4.1, 73.4), listOf(3.9, 73.4))
    val atoll = ApiFlowAtoll(wayId = "1", ocean = ringOf(4.0, 73.5, 14.0, 0.0, 1.0))
    val wall = FlowVector(4.0, 73.602, 180.0, 1.6)
    val raster = FlowField.buildFlowRaster(atoll, FlowShapes.of(ApiFlowShapes(wayId = "1", outline = rim)), emptyList(), atoll.ocean, listOf(wall))
    assertTrue(northAt(raster, 4.0, 73.603) < -0.8)
    // Across the atoll, 22 km off, the ocean's own along-reef part.
    assertTrue(northAt(raster, 4.0, 73.397) > 0.5)
  }

  @Test
  fun `by a small atoll its own raster draws the sea though a big atoll's box reaches deeper, as the web does`() {
    val big = listOf(listOf(3.5, 73.0), listOf(4.5, 73.0), listOf(3.5, 74.0), listOf(3.5, 73.0))
    val small = listOf(listOf(4.3, 73.85), listOf(4.3, 73.89), listOf(4.34, 73.89), listOf(4.34, 73.85), listOf(4.3, 73.85))
    val a = FlowField.buildFlowRaster(ApiFlowAtoll(wayId = "1", ocean = ringOf(4.0, 73.5, 60.0, 0.0, 1.0)), FlowShapes.of(ApiFlowShapes(wayId = "1", outline = big)), emptyList())
    val b = FlowField.buildFlowRaster(ApiFlowAtoll(wayId = "2", ocean = ringOf(4.32, 73.87, 5.0, 0.0, -1.0)), FlowShapes.of(ApiFlowShapes(wayId = "2", outline = small)), emptyList())
    val rasters = listOf(a, b)
    // 1 km north of the small atoll's reef, 40 km from the big one's: the small one keeps it, and takes it from the big.
    assertEquals(FlowField.KIND_SEA, a.kind[FlowField.cellAt(a, 4.35, 73.87)])
    assertEquals(FlowField.KIND_SEA, b.kind[FlowField.cellAt(b, 4.35, 73.87)])
    assertEquals(-1, FlowField.nearerAtollSea(rasters, 1, 4.35, 73.87, FlowField.HAND_OVER_KM))
    assertEquals(1, FlowField.nearerAtollSea(rasters, 0, 4.35, 73.87, FlowField.HAND_OVER_KM))
  }
}
