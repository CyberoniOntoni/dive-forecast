package app.fiftybar.divecurrent.ui.map

import app.fiftybar.divecurrent.data.DataRepository
import app.fiftybar.divecurrent.data.FakeCacheDao
import app.fiftybar.divecurrent.data.OfflineAreas
import app.fiftybar.divecurrent.data.api.DiveCurrentApi
import app.fiftybar.divecurrent.data.db.CachedBody
import app.fiftybar.divecurrent.domain.MaldivesTime
import app.fiftybar.divecurrent.domain.WallHours
import app.fiftybar.divecurrent.ui.MainThread
import java.io.File
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The picked hour through the map's view model, from the server's answers to the rows. */
class MapViewModelTimeTest {
  private lateinit var main: MainThread
  private val server = MockWebServer()
  private val dao = FakeCacheDao()
  @Volatile private var weekUp = true
  @Volatile private var mapUp = true
  /** With the map down too: a first launch with no signal at all. */
  @Volatile private var sitesUp = true
  @Volatile private var sitesOnly = false
  /** Holds the week's answer back until it is counted down. */
  @Volatile private var hold: CountDownLatch? = null
  @Volatile private var weekAsked = 0

  @Volatile private var mapWall = MaldivesTime.nowWall()
  @Volatile private var clock: () -> Long = System::currentTimeMillis

  private val today = MaldivesTime.nowWall().take(10)
  private val tomorrow = WallHours.plus("${today}T00:00", 24)

  private fun glance(way: String, bearing: Int) =
    """{"arrowBearing":$bearing,"way":"$way","spokenWay":"$way","wayToward":"$way","label":"mild","tone":"$way","rank":2}"""

  @Before
  fun setUp() {
    main = MainThread()
    server.dispatcher =
      object : Dispatcher() {
        override fun dispatch(request: RecordedRequest): MockResponse {
          val body =
            when (request.path) {
              "/api/v1/sites" -> if (!sitesUp && (!mapUp || sitesOnly)) return MockResponse().setResponseCode(503) else """{"apiVersion":1,"sites":[{"id":"a","name":"A","atollId":"x","lat":4,"lon":73}]}"""
              "/api/v1/nowcast" -> {
                if (!mapUp) return MockResponse().setResponseCode(503)
                """{"apiVersion":1,"modelVersion":"m","maldivesWall":"$mapWall","nowcasts":[{"siteId":"a","atollId":"x",
                  "hour":{"time":"${MaldivesTime.nearestHour()}","direction":"incoming","strength":"mild","confidence":"low","glance":${glance("incoming", 40)}}}]}"""
              }
              "/api/v1/nowcast/week" -> {
                weekAsked += 1
                hold?.await(10, TimeUnit.SECONDS)
                if (!weekUp) return MockResponse().setResponseCode(503)
                """{"apiVersion":1,"modelVersion":"m","sites":[{"siteId":"a","fetchedAt":1000,"from":"${today}T00:00","hours":[${List(72) { 0 }.joinToString()}],
                  "looks":[{"direction":"outgoing","strength":"mild","confidence":"low","glance":${glance("outgoing", 220)}}]}]}"""
              }
              else -> return MockResponse().setResponseCode(404)
            }
          return MockResponse().setBody(body)
        }
      }
    server.start()
  }

  @After
  fun tearDown() {
    main.close()
    server.shutdown()
  }

  private fun model() = main.open(MapViewModel(DataRepository(DiveCurrentApi(server.url("/").toString()), dao), clock = { clock() }))

  private suspend fun MapViewModel.until(check: (MapUiState) -> Boolean) = withTimeout(10_000) { state.first(check) }

  private fun MapUiState.bearing() = rows.single().glance?.arrowBearing

  @Test
  fun `loads the week only for the picker, and shows the picked hour until back to now`() = main.test {
    val map = model()
    map.until { !it.loading }
    assertEquals(0, weekAsked)
    map.openPicker(true)
    map.until { it.time.length == 72 }
    map.pickHour(tomorrow)
    assertEquals(tomorrow, map.state.value.time.shown)
    assertEquals(220.0, map.state.value.bearing()!!, 0.0)
    map.pickHour(null)
    assertNull(map.state.value.time.shown)
    assertEquals(40.0, map.state.value.bearing()!!, 0.0)
  }

  @Test
  fun `a failed week can be tried again, and offline the last copy serves`() = main.test {
    weekUp = false
    val map = model()
    map.until { !it.loading }
    map.openPicker(true)
    map.until { it.time.failed }
    weekUp = true
    map.retryWeek()
    assertFalse(map.until { it.time.length == 72 }.weekOffline)

    // The next launch, with no answer for the week.
    weekUp = false
    val later = model()
    later.until { !it.loading }
    later.openPicker(true)
    later.until { it.weekOffline }
    later.pickHour(tomorrow)
    assertEquals(220.0, later.state.value.bearing()!!, 0.0)
    assertTrue(later.state.value.weekSavedAt != null)
  }

  @Test
  fun `now is the hour of the map on screen, so from half past the next hour can be picked`() = main.test {
    mapWall = "${today}T14:05"
    clock = { MaldivesTime.parse("${today}T14:40")!!.toInstant(MaldivesTime.OFFSET).toEpochMilli() }
    val map = model()
    map.until { !it.loading }
    map.openPicker(true)
    map.until { it.time.length == 72 && !it.time.updating }
    assertEquals("${today}T14:00", map.state.value.time.now)
    map.pickHour("${today}T15:00")
    assertEquals("${today}T15:00", map.state.value.time.shown)
    assertEquals(220.0, map.state.value.bearing()!!, 0.0)
    map.pickHour("${today}T14:00")
    assertNull(map.state.value.time.shown)
  }

  @Test
  fun `the minute check tries a failed first load again, but not every minute`() = main.test {
    mapUp = false
    sitesUp = false
    var now = System.currentTimeMillis()
    clock = { now }
    val map = model()
    map.until { !it.loading && it.error != null }
    mapUp = true
    map.refreshIfHourPassed(whileShown = true)
    assertNull(map.until { !it.loading }.error)

    // The next first launch: still nothing at the first check, so the one a minute later waits.
    mapUp = false
    dao.rows.clear()
    val later = model()
    later.until { !it.loading && it.error != null }
    later.refreshIfHourPassed(whileShown = true)
    later.until { !it.loading }
    mapUp = true
    now += 60_000
    later.refreshIfHourPassed(whileShown = true)
    assertTrue(!later.state.value.loading && later.state.value.error != null)
    now += MapViewModel.RETRY_AFTER_ERROR_MS
    later.refreshIfHourPassed(whileShown = true)
    assertNull(later.until { !it.loading }.error)
  }

  @Test
  fun `the minute check tries again when only the sites failed on a first launch`() = main.test {
    sitesUp = false
    sitesOnly = true
    val map = model()
    map.until { !it.loading && it.error != null }
    sitesUp = true
    map.refreshIfHourPassed(whileShown = true)
    assertEquals(1, map.until { !it.loading && it.error == null }.rows.size)
  }

  private fun clockAt(wall: String) {
    clock = { MaldivesTime.parse(wall)!!.toInstant(MaldivesTime.OFFSET).toEpochMilli() }
  }

  @Test
  fun `without a current map the week on the phone shows the current hour, marked as saved, until the map is back`() = main.test {
    mapWall = "${today}T14:05"
    clockAt("${today}T14:40")
    val map = model()
    map.until { !it.loading }
    map.openPicker(true)
    map.until { it.time.length == 72 && !it.time.updating }
    map.pickHour("${today}T15:00")

    mapUp = false
    weekUp = false
    clockAt("${today}T15:10")
    map.refreshIfHourPassed()
    fun assertSaved() {
      val s = map.state.value
      assertEquals("${today}T15:00", s.time.now)
      assertEquals(220.0, s.bearing()!!, 0.0)
      assertTrue(s.rows.single().fromSaved && s.weekInUse)
    }
    assertSaved()
    map.until { !it.loading && !it.time.updating }
    // Away from the hour and back to it.
    map.pickHour("${today}T16:00")
    assertFalse(map.state.value.rows.single().fromSaved)
    map.pickHour("${today}T15:00")
    assertSaved()

    mapUp = true
    mapWall = "${today}T15:12"
    map.refresh()
    map.until { !it.loading && it.bearing() == 40.0 }
    assertFalse(map.state.value.rows.single().fromSaved || map.state.value.weekInUse)
  }

  @Test
  fun `without signal a saved atoll newer than the week shows, now and at a picked hour`() = main.test {
    val dir = Files.createTempDirectory("areas").toFile()
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    try {
      File(dir, "areas.json").writeText("""[{"atollId":"x","name":"X","savedAt":${System.currentTimeMillis()},"siteIds":["a"],"keys":[]}]""")
      val hours = List(72) { """{"time":"${WallHours.plus("${today}T00:00", it)}","direction":"incoming","strength":"mild","confidence":"low","glance":${glance("incoming", 300)}}""" }
      dao.put(CachedBody(DataRepository.Keys.forecast("a"), """{"apiVersion":1,"modelVersion":"m","siteId":"a","fetchedAt":2000,"hours":$hours}""", 1))
      mapWall = "${today}T14:05"
      clockAt("${today}T14:10")
      val repository = DataRepository(DiveCurrentApi(server.url("/").toString()), dao)
      val map = main.open(MapViewModel(repository, OfflineAreas(repository, File(dir, "areas.json"), scope), clock = { clock() }))
      map.until { !it.loading }
      map.openPicker(true)
      map.until { it.time.length == 72 && !it.time.updating && !it.time.partial }
      // The server's week is as new as the map: its word.
      map.pickHour(tomorrow)
      assertEquals(220.0, map.state.value.bearing()!!, 0.0)

      mapUp = false
      weekUp = false
      clockAt("${today}T15:10")
      map.refreshIfHourPassed()
      map.until { !it.loading && !it.time.updating }
      assertEquals(300.0, map.state.value.bearing()!!, 0.0)
      map.pickHour(null)
      assertEquals(300.0, map.state.value.bearing()!!, 0.0)
      assertTrue(map.state.value.savedRows == 1 && !map.state.value.weekInUse)
    } finally {
      scope.cancel()
      dir.deleteRecursively()
    }
  }

  @Test
  fun `a week the map loads again by itself reads as updating until it is in`() = main.test {
    val map = model()
    map.until { !it.loading }
    map.openPicker(true)
    map.until { it.time.length == 72 && !it.time.updating }
    map.pickHour(tomorrow)
    map.openPicker(false)
    hold = CountDownLatch(1)
    map.refresh()
    assertTrue(map.state.value.time.updating)
    map.until { !it.loading }
    assertTrue(map.state.value.time.updating)
    hold!!.countDown()
    map.until { !it.time.updating }
    assertEquals(tomorrow, map.state.value.time.shown)
  }

  @Test
  fun `opening the picker loads the week again only once the map's own data is newer`() = main.test {
    val map = model()
    map.until { !it.loading }
    map.openPicker(true)
    map.until { it.time.length == 72 && !it.time.updating }
    map.openPicker(false)
    map.openPicker(true)
    assertFalse(map.state.value.time.updating)
    assertEquals(1, weekAsked)
    map.openPicker(false)
    map.refresh()
    map.until { !it.loading }
    assertEquals(1, weekAsked)
    map.openPicker(true)
    assertTrue(map.state.value.time.updating)
    map.until { !it.time.updating }
    assertEquals(2, weekAsked)
  }
}
