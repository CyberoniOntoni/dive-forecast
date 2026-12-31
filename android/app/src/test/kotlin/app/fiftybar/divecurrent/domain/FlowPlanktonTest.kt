package app.fiftybar.divecurrent.domain

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.hypot
import java.lang.ref.WeakReference
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The plankton as lib/flow-plankton.test.ts has it, and when the flow comes and goes over a moving map (PlanktonSea). */
class FlowPlanktonTest {
  private val view = DpView(40.0, 40.0, 320.0, 240.0)
  private val everywhere = DpBox(-1e4, -1e4, 1e4, 1e4)

  /** Water running right at 40 dp a second (2 knots), with land right of x = 300. */
  private fun sea(vx: Float = 40f, vy: Float = 0f): WaterGrid =
    WaterGrid(0.0, 0.0, 4.0, 100, 80, everywhere).also { grid ->
      grid.vx.fill(vx)
      grid.vy.fill(vy)
      grid.knots.fill(2f)
      for (at in grid.wet.indices) grid.wet[at] = if (at % 100 < 75) 1 else 0
      grid.share = 0.75
    }

  private fun Motes.lit(): List<List<Float>> = numbers.toList().chunked(Motes.NUMBERS).filter { it[4] > 0 }

  private fun Motes.run(seconds: Double, grid: WaterGrid, over: DpView = view) = repeat((seconds * 60).toInt()) { step(1.0 / 60, grid, over) }

  @Test
  fun `reads the water between samples and gives land no say`() {
    val out = DoubleArray(3)
    assertTrue(sea().waterAt(299.0, 100.0, out))
    assertEquals(40.0, out[0], 1e-6)
    assertFalse(sea().waterAt(301.0, 100.0, out))
    assertFalse(sea().waterAt(-1.0, 100.0, out))
  }

  @Test
  fun `fills the view, runs with the water and keeps off the land`() {
    val grid = sea()
    val motes = Motes(600, FlowPlankton.sameChance())
    motes.fill(grid, view)
    motes.run(5.0, grid)
    val seen = motes.lit()
    assertTrue("${seen.size}", seen.size > 300)
    assertTrue(seen.all { it[2] > 0 && it[0] + view.left <= 300 })
  }

  @Test
  fun `follows a drag onto new water`() {
    val grid = sea()
    val narrow = view.copy(width = 120.0)
    val motes = Motes(600, FlowPlankton.sameChance())
    motes.fill(grid, narrow)
    motes.step(1.0 / 60, grid, narrow)
    motes.run(1.0, grid, narrow.copy(left = 150.0))
    val seen = motes.lit()
    assertTrue("${seen.size}", seen.size > 300)
    assertTrue(seen.all { it[0] in -30f..150f })
  }

  @Test
  fun `lets the ones too many go out and brings them back when wanted`() {
    val grid = sea()
    val motes = Motes(600, FlowPlankton.sameChance())
    motes.fill(grid, view)
    motes.run(1.0, grid)
    val full = motes.lit().size
    motes.wanted = 200
    motes.step(1.0 / 60, grid, view)
    // None vanishes at once.
    assertTrue(motes.lit().size > full * 0.95)
    motes.run(2.0, grid)
    assertTrue(motes.lit().size <= 200)
    motes.wanted = 600
    motes.run(4.0, grid)
    assertTrue(motes.lit().size > full * 0.8)
  }

  @Test
  fun `keeps the bend through a frame that takes no time`() {
    val grid = sea()
    val motes = Motes(200, FlowPlankton.sameChance())
    motes.fill(grid, view)
    motes.run(1.0, grid)
    val before = motes.lit().map { it[8] }
    repeat(2) { motes.step(0.0, grid, view) }
    assertEquals(before, motes.lit().map { it[8] })
  }

  @Test
  fun `bends a mote's smear along the way it came`() {
    // Water turning round (160, 160), clockwise on screen: every path is a circle.
    val grid = sea()
    grid.wet.fill(1)
    grid.knots.fill(0.0001f)
    for (at in grid.vx.indices) {
      grid.vx[at] = (-((at / 100 + 0.5) * 4 - 160) / 2).toFloat()
      grid.vy[at] = (((at % 100 + 0.5) * 4 - 160) / 2).toFloat()
    }
    val motes = Motes(600, FlowPlankton.sameChance(), Stirred { 1.0 })
    motes.fill(grid, view)
    motes.run(2.0, grid)
    fun away(mote: List<Float>) = hypot(mote[0] + view.left - 160, mote[1] + view.top - 160)
    val round = motes.lit().filter { away(it) > 40 && away(it) < 80 }.map { it[8] * away(it) }.sorted()
    assertTrue(round.size > 20)
    // One over the circle's radius, turning right.
    assertEquals(1.0, round[round.size / 2], 0.2)
  }

  @Test
  fun `combs the plankton along the current, not across it`() {
    fun change(grid: WaterGrid, dx: Double, dy: Double): Double {
      var sum = 0.0
      for (at in 0 until 400) {
        val x = 60.0 + at % 20 * 10
        val y = 60.0 + floor(at / 20.0) * 10
        sum += abs(FlowPlankton.plenty(grid, x, y, 0.0) - FlowPlankton.plenty(grid, x + dx, y + dy, 0.0))
      }
      return sum
    }
    assertTrue(change(sea(40f, 0f), 9.0, 0.0) < change(sea(40f, 0f), 0.0, 9.0) / 2)
    assertTrue(change(sea(0f, 40f), 0.0, 9.0) < change(sea(0f, 40f), 9.0, 0.0) / 2)
  }

  @Test
  fun `finds no water where there is no raster`() {
    assertEquals(0.0, WaterSampler(emptyList(), 0.0, 0.0, 80.0, 40.0, MapAnchor(1e6, 0.0, 0.0)).sample().share, 0.0)
  }

  /** What the graphics chip was asked for. */
  private class Asked(var room: Boolean = true) : PlanktonSurface {
    var soaked = 0
    var cleared = 0
    val moved = mutableListOf<Pair<Double, Double>>()
    var motes: FloatArray = FloatArray(0)

    override fun draw(motes: Motes, width: Double, height: Double, seconds: Double, dx: Double, dy: Double): Boolean {
      moved += dx to dy
      this.motes = motes.numbers.copyOf()
      return room
    }

    override fun soak(motes: Motes, width: Double, height: Double, seconds: Double) {
      soaked += 1
    }

    override fun clear() {
      cleared += 1
    }
  }

  /** Open sea running east at a knot, four degrees wide. */
  private fun openSea() =
    FlowRaster("sea", 2.0, 71.0, 6.0, 75.0, 0.1, 0.1, 40, 40, regional = true).also { it.vEast.fill(1f) }

  private val open = openSea()

  private val world = 512.0 * 1024
  private val place = MapPlace(world, world * 253 / 360, MapAnchor.worldY(4.0, world), 360.0, 700.0)

  private fun PlanktonSea.untilShown(at: MapPlace, still: Boolean = false): Int {
    var frames = 1
    while (!draw(at, 1.0 / 60, still)) {
      frames += 1
      assertTrue("never shown", frames < 500)
    }
    return frames
  }

  @Test
  fun `a new flow is run ahead out of sight before it shows, and a drag keeps it on the water`() {
    val asked = Asked()
    val sea = PlanktonSea(asked, Runnable::run).apply { setRasters(listOf(open)) }
    assertFalse(sea.shown)
    sea.untilShown(place)
    assertTrue(sea.shown)
    assertEquals(12, asked.soaked)
    assertEquals(0.0 to 0.0, asked.moved.last())
    assertTrue(sea.draw(place.copy(x = place.x + 5, y = place.y - 3), 1.0 / 60))
    assertEquals(5.0, asked.moved.last().first, 1e-6)
    assertEquals(-3.0, asked.moved.last().second, 1e-6)
    sea.settled(place.copy(x = place.x + 5))
    assertTrue(sea.shown)
    // New rasters while it shows: sampled as it goes on.
    sea.setRasters(listOf(open, open))
    repeat(60) { assertTrue(sea.draw(place, 1.0 / 60)) }
    assertEquals(12, asked.soaked)
  }

  @Test
  fun `goes on with the water it has while the new is sampled, and shows nothing until the first is`() {
    val asked = Asked()
    val waiting = ArrayDeque<Runnable>()
    val sea = PlanktonSea(asked, waiting::add).apply { setRasters(listOf(open)) }
    repeat(20) { assertFalse(sea.draw(place, 1.0 / 60)) }
    assertEquals(1, waiting.size)
    waiting.removeFirst().run()
    sea.untilShown(place)
    // A drag past half the margin asks once for more water and goes on.
    val dragged = place.copy(x = place.x + 60)
    repeat(20) { assertTrue(sea.draw(dragged, 1.0 / 60)) }
    assertEquals(1, waiting.size)
    waiting.removeFirst().run()
    assertTrue(sea.draw(dragged, 1.0 / 60))
    assertTrue(waiting.isEmpty())
  }

  @Test
  fun `another zoom or a jump elsewhere starts the flow anew`() {
    val asked = Asked()
    val sea = PlanktonSea(asked, Runnable::run).apply { setRasters(listOf(open)) }
    sea.untilShown(place)
    val near = MapPlace(world * 2, place.x * 2, place.y * 2, 360.0, 700.0)
    sea.draw(near, 1.0 / 60)
    assertFalse(sea.shown)
    sea.untilShown(near)
    assertEquals(24, asked.soaked)
    val far = near.copy(x = near.x + 2000)
    sea.settled(far)
    assertFalse(sea.shown)
    sea.untilShown(far)
    assertEquals(36, asked.soaked)
  }

  @Test
  fun `a still picture comes at once and is the same each time`() {
    val asked = Asked()
    fun picture(): FloatArray {
      val sea = PlanktonSea(asked, Runnable::run).apply { setRasters(listOf(open)) }
      assertEquals(1, sea.untilShown(place, still = true))
      return asked.motes
    }
    assertArrayEquals(picture(), picture(), 0f)
  }

  /** Gives it rasters nobody else keeps. */
  private fun PlanktonSea.given(): WeakReference<FlowRaster> {
    val raster = openSea()
    setRasters(listOf(raster))
    return WeakReference(raster)
  }

  @Test
  fun `a layer switched off lets its rasters go, and starts anew when switched on`() {
    val asked = Asked()
    val sea = PlanktonSea(asked, Runnable::run)
    val gone = sea.given()
    sea.untilShown(place)
    sea.forget()
    assertFalse(sea.shown)
    repeat(50) { if (gone.get() != null) System.gc().also { Thread.sleep(10) } }
    assertEquals(null, gone.get())
    sea.setRasters(listOf(open))
    sea.untilShown(place)
    assertEquals(24, asked.soaked)
  }

  @Test
  fun `says so when the graphics chip has no room for it`() {
    val sea = PlanktonSea(Asked(room = false), Runnable::run).apply { setRasters(listOf(open)) }
    repeat(200) { assertFalse(sea.draw(place, 1.0 / 60)) }
    assertTrue(sea.full)
    assertFalse(sea.shown)
  }

  @Test
  fun `the water lights its plankton brighter the faster it runs, never past full`() {
    assertEquals(0.34, FlowPlankton.stirred(0.0), 1e-9)
    val steps = (0..60).map { FlowPlankton.stirred(it / 10.0) }
    assertTrue(steps.zipWithNext().all { (a, b) -> b >= a })
    assertEquals(1.0, steps.last(), 0.0)
  }
}
