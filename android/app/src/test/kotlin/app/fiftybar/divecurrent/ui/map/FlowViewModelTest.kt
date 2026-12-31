package app.fiftybar.divecurrent.ui.map

import app.fiftybar.divecurrent.data.api.ApiException
import app.fiftybar.divecurrent.data.api.ApiFlowAtoll
import app.fiftybar.divecurrent.data.api.ApiFlowBox
import app.fiftybar.divecurrent.data.api.ApiFlowField
import app.fiftybar.divecurrent.data.api.ApiFlowGap
import app.fiftybar.divecurrent.data.api.ApiFlowOcean
import app.fiftybar.divecurrent.data.api.ApiFlowShapes
import app.fiftybar.divecurrent.domain.FlowVector
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class FlowViewModelTest {
  private val dispatcher = StandardTestDispatcher()
  private val hour = "2026-11-30T09:00"
  private val view = MapViewBox(3.5, 72.5, 4.5, 74.5, 8.0)

  /** Answers the queued fields in turn (null = a failed load), the last one again once the queue is empty. */
  private class FakeSource : FlowSource {
    val fields = ArrayDeque<ApiFlowField?>()
    var fieldCalls = 0
    var shapeCalls = 0

    override suspend fun flowField(time: String): ApiFlowField {
      fieldCalls += 1
      val next = if (fields.size > 1) fields.removeFirst() else fields.firstOrNull()
      return next ?: throw ApiException.Network(IOException("offline"))
    }

    override suspend fun flowShapes(wayId: String): ApiFlowShapes {
      shapeCalls += 1
      val lon = if (wayId == "a") 73.0 else 74.0
      return ApiFlowShapes(wayId = wayId, outline = listOf(listOf(3.95, lon - 0.05), listOf(4.05, lon - 0.05), listOf(4.05, lon + 0.05), listOf(3.95, lon + 0.05)))
    }
  }

  private fun atoll(wayId: String, gapKnots: Double = 0.8): ApiFlowAtoll {
    val lon = if (wayId == "a") 73.0 else 74.0
    return ApiFlowAtoll(
      wayId = wayId,
      box = ApiFlowBox(3.95, 4.05, lon - 0.05, lon + 0.05),
      ocean = listOf(ApiFlowOcean(4.1, lon, 0.3, 0.1), ApiFlowOcean(3.9, lon, 0.2, -0.1)),
      gaps = listOf(ApiFlowGap(4.05, lon, 300.0, 180.0, gapKnots, siteIds = listOf("$wayId-kandu"))),
    )
  }

  private fun field(vararg atolls: ApiFlowAtoll, missing: Int = 0) = ApiFlowField(time = hour, missing = missing, atolls = atolls.toList())

  private fun TestScope.model(source: FakeSource) =
    FlowViewModel(source, dispatcher, clock = { testScheduler.currentTime + 1_000_000 }).apply {
      setOn(true)
      setHour(hour, emptyMap())
      onView(view)
    }

  private fun FlowViewModel.raster(wayId: String) = state.value.rasters.firstOrNull { it.wayId == wayId }

  @Before fun setUp() = Dispatchers.setMain(dispatcher)

  @After fun tearDown() = Dispatchers.resetMain()

  @Test
  fun `a partial field is not asked for again while the map is out of sight`() =
    runTest(dispatcher) {
      val source = FakeSource().apply { fields += field(atoll("a"), missing = 1) }
      val flow = model(source)
      runCurrent()
      assertEquals(1, source.fieldCalls)
      flow.setVisible(false)
      advanceTimeBy(60 * 60_000L)
      assertEquals(1, source.fieldCalls)
      // In sight again, long after: asked at once.
      flow.setVisible(true)
      runCurrent()
      assertEquals(2, source.fieldCalls)
    }

  @Test
  fun `says it is building until every atoll near the view is there, or could not load`() =
    runTest(dispatcher) {
      class Held(val opens: CompletableDeferred<Boolean>) : FlowSource {
        val source = FakeSource().apply { fields += field(atoll("a"), atoll("b")) }

        override suspend fun flowField(time: String) = source.flowField(time)

        override suspend fun flowShapes(wayId: String): ApiFlowShapes {
          if (wayId == "b" && !opens.await()) throw ApiException.Network(IOException("offline"))
          return source.flowShapes(wayId)
        }
      }
      for (loads in listOf(true, false)) {
        val held = Held(CompletableDeferred())
        val flow = FlowViewModel(held, dispatcher, clock = { testScheduler.currentTime + 1_000_000 }).apply {
          setOn(true)
          setHour(hour, emptyMap())
          onView(view.copy(west = 72.9, east = 74.1))
        }
        runCurrent()
        assertTrue(flow.raster("a") != null && flow.raster("b") == null)
        assertTrue(flow.state.value.building)
        held.opens.complete(loads)
        runCurrent()
        assertEquals(loads, flow.raster("b") != null)
        assertFalse(flow.state.value.building)
      }
    }

  @Test
  fun `after a few tries on a timer only a move asks again`() =
    runTest(dispatcher) {
      val source = FakeSource().apply { fields += null }
      val flow = model(source)
      advanceTimeBy(2 * 60 * 60_000L)
      assertEquals(1 + FlowViewModel.AUTO_RETRIES, source.fieldCalls)
      flow.onView(view.copy(south = 3.6))
      runCurrent()
      assertEquals(2 + FlowViewModel.AUTO_RETRIES, source.fieldCalls)
      // A second move straight after waits its turn.
      flow.onView(view.copy(south = 3.7))
      runCurrent()
      assertEquals(2 + FlowViewModel.AUTO_RETRIES, source.fieldCalls)
    }

  @Test
  fun `a field that stays partial is asked for only the timer's few times`() =
    runTest(dispatcher) {
      val source = FakeSource().apply { fields += field(atoll("a"), missing = 1) }
      model(source)
      advanceTimeBy(2 * 60 * 60_000L)
      assertEquals(1 + FlowViewModel.AUTO_RETRIES, source.fieldCalls)
    }

  @Test
  fun `a retry cut short by a quick look at the list is taken up again`() =
    runTest(dispatcher) {
      val source = FakeSource().apply { fields += null }
      val flow = model(source)
      runCurrent()
      assertEquals(1, source.fieldCalls)
      // Hidden and shown again 5 s after the failed load: the try comes 10 s later, not only on a move.
      advanceTimeBy(5_000)
      flow.setVisible(false)
      flow.setVisible(true)
      advanceTimeBy(9_000)
      assertEquals(1, source.fieldCalls)
      advanceTimeBy(2_000)
      assertEquals(2, source.fieldCalls)
    }

  @Test
  fun `a failed reload keeps the field drawn and sets no timer`() =
    runTest(dispatcher) {
      val source = FakeSource().apply { fields += field(atoll("a")) }
      val flow = model(source)
      advanceUntilIdle()
      val drawn = flow.state.value.rasters
      source.fields.clear()
      source.fields += null
      advanceTimeBy(FlowViewModel.RELOAD_MS)
      flow.onView(view.copy(south = 3.6))
      runCurrent()
      assertEquals(2, source.fieldCalls)
      advanceTimeBy(60 * 60_000L)
      assertEquals(2, source.fieldCalls)
      assertEquals(drawn.map { it.wayId }.toSet(), flow.state.value.rasters.map { it.wayId }.toSet())
    }

  @Test
  fun `a complete field is asked for again on a move only after the reload time`() =
    runTest(dispatcher) {
      val source = FakeSource().apply { fields += field(atoll("a")) }
      val flow = model(source)
      advanceUntilIdle()
      flow.onView(view.copy(south = 3.6))
      runCurrent()
      assertEquals(1, source.fieldCalls)
      advanceTimeBy(FlowViewModel.RELOAD_MS)
      flow.onView(view.copy(south = 3.7))
      advanceUntilIdle()
      assertEquals(2, source.fieldCalls)
    }

  @Test
  fun `a new field keeps the raster of an atoll whose own part is the same`() =
    runTest(dispatcher) {
      val source = FakeSource().apply { fields += field(atoll("a"), atoll("b"), missing = 1) }
      val flow = model(source)
      // Not advanceUntilIdle: that would run the retries' timers too.
      runCurrent()
      val a = flow.raster("a")!!
      val b = flow.raster("b")!!
      // The retry brings b's gap running faster, a unchanged.
      source.fields.clear()
      source.fields += field(atoll("a"), atoll("b", gapKnots = 1.6))
      advanceTimeBy(FlowViewModel.RETRY_MS + 1)
      runCurrent()
      assertEquals(2, source.fieldCalls)
      assertSame(a, flow.raster("a"))
      assertNotSame(b, flow.raster("b"))
      assertEquals(2, source.shapeCalls)
    }

  @Test
  fun `new arrows build again only the atoll they change`() =
    runTest(dispatcher) {
      val source = FakeSource().apply { fields += field(atoll("a"), atoll("b")) }
      val flow = model(source)
      advanceUntilIdle()
      val a = flow.raster("a")!!
      val b = flow.raster("b")!!
      flow.setHour(hour, mapOf("b-kandu" to FlowVector(4.05, 74.0, 0.0, 2.5)))
      advanceUntilIdle()
      assertSame(a, flow.raster("a"))
      assertNotSame(b, flow.raster("b"))
      assertTrue(flow.state.value.rasters.any { it.regional })
    }

  /** A server that takes [TAKES_MS] an hour, however soon the map has moved on. */
  private class SlowSource : FlowSource {
    val asked = mutableListOf<String>()
    var now = 0
    var most = 0

    override suspend fun flowField(time: String): ApiFlowField {
      asked += time
      now += 1
      most = maxOf(most, now)
      delay(TAKES_MS)
      now -= 1
      return ApiFlowField(time = time, atolls = emptyList(), missing = 0)
    }

    override suspend fun flowShapes(wayId: String) = ApiFlowShapes(wayId = wayId)
  }

  private fun TestScope.slow(source: SlowSource) =
    FlowViewModel(source, dispatcher, clock = { testScheduler.currentTime + 1_000_000 }).apply {
      setOn(true)
      setHour(at(9), emptyMap())
      onView(view)
    }

  private fun at(hour: Int) = "2026-11-30T%02d:00".format(hour)

  @Test
  fun `hours a slider passes are not asked for, only the one it stops on`() =
    runTest(dispatcher) {
      val source = SlowSource()
      val flow = slow(source)
      for (hour in 10..20) {
        flow.setHour(at(hour), emptyMap())
        advanceTimeBy(100)
      }
      assertEquals(FlowWait.Loading, flow.state.value.wait)
      assertEquals(at(20), flow.state.value.time)
      advanceTimeBy(FlowViewModel.SETTLE_MS)
      assertEquals(listOf(at(9), at(20)), source.asked)
    }

  @Test
  fun `at most two hours load at once, then the one in view`() =
    runTest(dispatcher) {
      val source = SlowSource()
      val flow = slow(source)
      for (hour in 10..14) {
        flow.setHour(at(hour), emptyMap())
        advanceTimeBy(FlowViewModel.SETTLE_MS + 50)
      }
      assertEquals(listOf(at(9), at(10)), source.asked)
      advanceTimeBy(TAKES_MS)
      runCurrent()
      assertEquals(listOf(at(9), at(10), at(14)), source.asked)
      assertEquals(2, source.most)
    }

  @Test
  fun `an hour come back to while its flow is on the way waits for that one`() =
    runTest(dispatcher) {
      val source = SlowSource()
      val flow = slow(source)
      runCurrent()
      flow.setHour(at(10), emptyMap())
      flow.setHour(at(9), emptyMap())
      advanceTimeBy(TAKES_MS + 1)
      runCurrent()
      assertEquals(listOf(at(9)), source.asked)
      assertEquals(null, flow.state.value.wait)
    }

  private companion object {
    const val TAKES_MS = 5_000L
  }
}
