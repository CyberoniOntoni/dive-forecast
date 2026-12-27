package app.fiftybar.divecurrent.data

import app.fiftybar.divecurrent.data.api.ApiBounds
import app.fiftybar.divecurrent.data.api.DiveCurrentApi
import app.fiftybar.divecurrent.domain.OfflineArea
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class OfflineAreasTest {
  private val server = MockWebServer()
  private val dao = FakeCacheDao()
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
  private lateinit var dir: File
  private lateinit var repository: DataRepository
  private var online = true
  @Volatile private var namesFile = true
  /** A site whose forecast the server fails to give. */
  @Volatile private var failing: String? = null
  private val asked = java.util.Collections.synchronizedList(mutableListOf<String>())

  @Before
  fun setUp() {
    server.dispatcher =
      object : Dispatcher() {
        override fun dispatch(request: RecordedRequest): MockResponse {
          val path = request.path ?: ""
          asked += path
          if (!online) return MockResponse().setResponseCode(503)
          if (failing != null && path == "/api/v1/sites/$failing/forecast") return MockResponse().setResponseCode(503)
          val body =
            when {
              path == "/api/v1/sites" -> SITES
              path.endsWith("/forecast") -> """{ "apiVersion": 1, "modelVersion": "m", "siteId": "x", "hours": [] }"""
              path.endsWith("/reports") -> """{ "apiVersion": 1, "siteId": "x", "reports": [] }"""
              path.startsWith("/api/v1/sites/") -> """{ "id": "x", "name": "X", "atollId": "north-male", "lat": 4.2, "lon": 73.4 }"""
              path.endsWith("/index.json") -> INDEX
              path == "/overlays/place-names.json" && !namesFile -> return MockResponse().setResponseCode(404)
              path == "/overlays/place-names.json" -> """{ "atolls": [{ "name": "North Male Atoll", "lat": 4.43, "lon": 73.5 }], "islands": [] }"""
              path.startsWith("/overlays/") -> "[]"
              else -> return MockResponse().setResponseCode(404)
            }
          return MockResponse().setBody(body)
        }
      }
    server.start()
    dir = Files.createTempDirectory("offline").toFile()
    repository = DataRepository(DiveCurrentApi(server.url("/").toString()), dao)
  }

  @After
  fun tearDown() {
    scope.cancel()
    server.shutdown()
    dir.deleteRecursively()
  }

  private fun areas(imagery: OfflineImagery? = null) = OfflineAreas(repository, File(dir, "areas.json"), scope, imagery)

  /** Imagery saved in memory, or failing like a dropped signal. */
  private class FakeImagery(@Volatile var fail: Boolean = false) : OfflineImagery {
    val saved = java.util.concurrent.ConcurrentHashMap<String, ApiBounds>()

    override suspend fun save(atollId: String, box: ApiBounds, progress: (Float) -> Unit): Long {
      progress(0.5f)
      if (fail) throw java.io.IOException("No signal: the satellite imagery stopped part way.")
      saved[atollId] = box
      return 1_000_000
    }

    override suspend fun remove(atollId: String) {
      saved.remove(atollId)
    }
  }

  @Test
  fun `saves the imagery over the outline's box with the forecasts, and removes it with them`() = runBlocking {
    val imagery = FakeImagery()
    val offline = areas(imagery)
    offline.save("north-male")
    val area = withTimeout(10_000) { offline.areas.first { it.isNotEmpty() } }.getValue("north-male")
    assertTrue(area.imagery)
    assertEquals(4.08, area.box!!.south, 1e-9)
    assertEquals(area.box, imagery.saved["north-male"])
    assertTrue(area.bytes > 1_000_000)
    offline.remove("north-male")
    withTimeout(10_000) { offline.areas.first { it.isEmpty() } }
    assertTrue(imagery.saved.isEmpty())
  }

  @Test
  fun `a phone too full to write the list keeps the atoll and says so, and removes it once there is room`() = runBlocking {
    val imagery = FakeImagery()
    val offline = areas(imagery)
    offline.save("north-male")
    withTimeout(10_000) { offline.areas.first { it.isNotEmpty() } }
    withTimeout(10_000) { offline.saving.first { it.isEmpty() } }
    // A folder where the new list is written first: the write fails as it does with no space left.
    val blocked = File(dir, "areas.json.tmp").apply { mkdirs() }
    withTimeout(10_000) { offline.remove("north-male").join() }
    val left = offline.areas.value.getValue("north-male")
    // Its pictures went first, to make room: it no longer claims them.
    assertTrue(imagery.saved.isEmpty())
    assertFalse(left.imagery)
    assertNotNull(offline.errors.value["north-male"])
    blocked.deleteRecursively()
    withTimeout(10_000) { offline.remove("north-male").join() }
    assertTrue(offline.areas.value.isEmpty())
    assertTrue(offline.errors.value.isEmpty())
  }

  @Test
  fun `a refresh whose imagery fails keeps drawing what an earlier save completed`() = runBlocking {
    val imagery = FakeImagery()
    val offline = areas(imagery)
    offline.save("north-male")
    withTimeout(10_000) {
      offline.areas.first { it.isNotEmpty() }
      // The list shows the atoll a moment before its save has ended, and a save asked in that moment is ignored.
      scope.coroutineContext.job.children.forEach { it.join() }
    }
    imagery.fail = true
    offline.save("north-male")
    withTimeout(10_000) {
      offline.errors.first { "north-male" in it }
      offline.saving.first { "north-male" !in it }
    }
    val again = offline.areas.value.getValue("north-male")
    assertTrue(again.imagery)
    assertEquals(1_000_000L, again.imageryBytes)
    assertTrue(offline.errors.value.getValue("north-male").startsWith("No signal"))
  }

  /** Like MapLibre: the region is made even if the save is stopped while it is being made, then the download hangs. */
  private class SlowImagery : OfflineImagery {
    val saved = java.util.concurrent.ConcurrentHashMap<String, ApiBounds>()
    val started = kotlinx.coroutines.CompletableDeferred<Unit>()

    override suspend fun save(atollId: String, box: ApiBounds, progress: (Float) -> Unit): Long {
      started.complete(Unit)
      kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
        kotlinx.coroutines.delay(300)
        saved[atollId] = box
      }
      kotlinx.coroutines.awaitCancellation()
    }

    override suspend fun remove(atollId: String) {
      saved.remove(atollId)
    }
  }

  @Test
  fun `removing an atoll while its imagery is being made drops the region made`() = runBlocking {
    val imagery = SlowImagery()
    val offline = areas(imagery)
    offline.save("north-male")
    withTimeout(10_000) { imagery.started.await() }
    offline.remove("north-male")
    withTimeout(10_000) { offline.saving.first { "north-male" !in it } }
    kotlinx.coroutines.delay(600)
    assertTrue(imagery.saved.isEmpty())
  }

  @Test
  fun `removing an atoll never saved still drops its imagery`() = runBlocking {
    val imagery = FakeImagery()
    imagery.saved["north-male"] = ApiBounds(4.0, 73.0, 5.0, 74.0)
    val offline = areas(imagery)
    offline.remove("north-male")
    withTimeout(10_000) { while (imagery.saved.isNotEmpty()) kotlinx.coroutines.delay(10) }
  }

  @Test
  fun `keeps the forecasts when the imagery fails, and says why`() = runBlocking {
    val offline = areas(FakeImagery(fail = true))
    offline.save("north-male")
    val area = withTimeout(10_000) { offline.areas.first { it.isNotEmpty() } }.getValue("north-male")
    assertFalse(area.imagery)
    assertNotNull(dao.rows["forecast/kuda-haa"])
    assertTrue(offline.errors.value.getValue("north-male").startsWith("No signal"))
  }

  @Test
  fun `saves an atoll's forecasts and the Atlas tiles over it, then removes them`() = runBlocking {
    val offline = areas()
    offline.save("north-male")
    val area = withTimeout(10_000) { offline.areas.first { it.isNotEmpty() } }.getValue("north-male")
    assertEquals(listOf("kuda-haa", "banana-reef"), area.siteIds)
    assertEquals(0, area.missedSites)
    assertNotNull(dao.rows["forecast/kuda-haa"])
    // The map's place names too, for every atoll.
    assertNotNull(dao.rows["place-names"])
    // Only the tile inside the atoll's box, not the one far south.
    assertNotNull(dao.rows["atlas/reef-outline/4.00_73.25.json"])
    assertFalse(dao.rows.containsKey("atlas/reef-outline/-0.50_73.25.json"))
    assertTrue(area.bytes > 0)
    // Kept between launches.
    assertEquals(area, withTimeout(10_000) { areas().areas.first { it.isNotEmpty() } }["north-male"])
    // The other atoll's site is not saved.
    assertFalse(dao.rows.containsKey("forecast/far-away"))

    offline.remove("north-male")
    withTimeout(10_000) { offline.areas.first { it.isEmpty() } }
    assertFalse(dao.rows.containsKey("forecast/kuda-haa"))
    assertFalse(dao.rows.containsKey("atlas/reef-outline/4.00_73.25.json"))
    // Not the place names: the map keeps using them.
    assertTrue(dao.rows.containsKey("place-names"))
  }

  @Test
  fun `says nothing of place names the server has no file for`() = runBlocking {
    namesFile = false
    val offline = areas()
    offline.save("north-male")
    withTimeout(10_000) { offline.areas.first { it.isNotEmpty() } }
    assertFalse(dao.rows.containsKey("place-names"))
    // Saving again would not bring the file, so the atoll's line asks for nothing.
    assertFalse(offline.errors.value.containsKey("north-male"))
  }

  @Test
  fun `saving again right after removing keeps the new save`() = runBlocking {
    val offline = areas()
    offline.save("north-male")
    withTimeout(10_000) { offline.areas.first { it.isNotEmpty() } }
    // Removed and saved again at once: the removal's clean-up must not undo the new save halfway.
    val removal = offline.remove("north-male")
    offline.save("north-male")
    // Once the removal is done the atoll is gone until the new save has finished, so this waits for that save (waiting
    // on the flows alone could end before the removal had, while the atoll was still listed: a test that failed at times).
    withTimeout(10_000) { removal.join() }
    withTimeout(10_000) { offline.saving.first { it.isEmpty() && offline.areas.value.containsKey("north-male") } }
    assertTrue(offline.areas.value.containsKey("north-male"))
    assertNotNull(dao.rows["forecast/kuda-haa"])
  }

  @Test
  fun `says so without signal and saves nothing`() = runBlocking {
    online = false
    val offline = areas()
    offline.save("north-male")
    val error = withTimeout(10_000) { offline.errors.first { it.isNotEmpty() } }.getValue("north-male")
    assertTrue(error, error.startsWith("No signal"))
    assertTrue(offline.areas.value.isEmpty())
  }

  /** Waits for every job there is, and those they start: a refresh starts a save and ends. */
  private suspend fun settled() =
    withTimeout(10_000) {
      while (true) (scope.coroutineContext.job.children.firstOrNull() ?: break).join()
    }

  @Test
  fun `a refresh that misses a site keeps its older copy's age, and is tried again`() = runBlocking {
    var clock = 1_000_000_000L
    val hour = 3_600_000L
    repository = DataRepository(DiveCurrentApi(server.url("/").toString()), dao) { clock }
    val offline = OfflineAreas(repository, File(dir, "areas.json"), scope, null) { clock }
    offline.save("north-male")
    settled()
    val first = clock
    clock += 7 * hour
    failing = "banana-reef"
    offline.refreshStale()
    settled()
    val part = offline.areas.value.getValue("north-male")
    // The site still has its older week: it is not missing, and the atoll is as old as that week.
    assertEquals(0, part.missedSites)
    assertEquals(first, part.savedAt)
    assertTrue(offline.errors.value.isEmpty())
    // Not on every look at the map, but well before the next six hours.
    failing = null
    clock += 60_000L
    offline.refreshStale()
    settled()
    assertEquals(first, offline.areas.value.getValue("north-male").savedAt)
    clock += hour
    offline.refreshStale()
    settled()
    assertEquals(clock, offline.areas.value.getValue("north-male").savedAt)
  }

  @Test
  fun `a refresh with no signal is tried again as soon as there is some`() = runBlocking {
    var clock = 1_000_000_000L
    repository = DataRepository(DiveCurrentApi(server.url("/").toString()), dao) { clock }
    val offline = OfflineAreas(repository, File(dir, "areas.json"), scope, null) { clock }
    offline.save("north-male")
    settled()
    clock += 7 * 3_600_000L
    online = false
    offline.refreshStale()
    settled()
    online = true
    clock += 60_000L
    offline.refreshStale()
    settled()
    assertEquals(clock, offline.areas.value.getValue("north-male").savedAt)
  }

  @Test
  fun `a first save that misses a site counts it, and is filled in soon`() = runBlocking {
    var clock = 1_000_000_000L
    failing = "banana-reef"
    val offline = OfflineAreas(repository, File(dir, "areas.json"), scope, null) { clock }
    offline.save("north-male")
    settled()
    assertEquals(1, offline.areas.value.getValue("north-male").missedSites)
    assertTrue(offline.errors.value.getValue("north-male").startsWith("1 of 2 new forecasts were not saved"))
    // The refresh that follows misses it too: the line stays up.
    offline.refreshStale()
    settled()
    assertTrue(offline.errors.value.getValue("north-male").startsWith("1 of 2 new forecasts were not saved"))
    failing = null
    clock += OfflineArea.RETRY_AFTER_MS
    offline.refreshStale()
    settled()
    assertTrue(offline.errors.value.isEmpty())
    assertEquals(0, offline.areas.value.getValue("north-male").missedSites)
    assertNotNull(dao.rows["forecast/banana-reef"])
  }

  @Test
  fun `feeds the map the saved weeks`() = runBlocking {
    val offline = areas()
    offline.save("north-male")
    withTimeout(10_000) { offline.areas.first { it.isNotEmpty() } }
    assertEquals(setOf("kuda-haa", "banana-reef"), offline.savedForecasts().keys)
  }

  private companion object {
    val SITES =
      """
      {
        "apiVersion": 1,
        "atolls": [
          { "id": "north-male", "name": "North Malé", "bounds": { "south": 4.1, "west": 73.3, "north": 4.7, "east": 73.7 } },
          { "id": "addu", "name": "Addu", "bounds": null }
        ],
        "sites": [
          { "id": "kuda-haa", "name": "Kuda Haa", "atollId": "north-male", "lat": 4.31, "lon": 73.46 },
          { "id": "banana-reef", "name": "Banana Reef", "atollId": "north-male", "lat": 4.24, "lon": 73.53 },
          { "id": "far-away", "name": "Far Away", "atollId": "addu", "lat": -0.6, "lon": 73.1 }
        ]
      }
      """
        .trimIndent()

    val INDEX =
      """
      { "tiles": [
        { "file": "4.00_73.25.json", "south": 4.0, "west": 73.25, "north": 4.25, "east": 73.5 },
        { "file": "-0.50_73.25.json", "south": -0.5, "west": 73.25, "north": -0.25, "east": 73.5 }
      ] }
      """
        .trimIndent()
  }
}
