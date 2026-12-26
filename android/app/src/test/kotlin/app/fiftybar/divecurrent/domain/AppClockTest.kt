package app.fiftybar.divecurrent.domain

import java.time.Instant
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

class AppClockTest {
  private val noon = Instant.parse("2026-12-26T07:00:00Z").toEpochMilli() // 12:00 in the Maldives
  private var phoneMs = noon
  private var steadyMs = 5_000L
  private val phone = AppClock.phone
  private val steady = AppClock.steady

  @Before
  fun setUp() {
    AppClock.phone = { phoneMs }
    AppClock.steady = { steadyMs }
  }

  @After
  fun tearDown() {
    AppClock.serverSaid(phoneMs)
    AppClock.keep = {}
    AppClock.phone = phone
    AppClock.steady = steady
  }

  @Test
  fun `a phone an hour ahead, on an island's own time, is on the right hour once the server has answered`() {
    phoneMs = noon + 3_600_000
    assertEquals("2026-12-26T13:00", MaldivesTime.nearestHour())
    AppClock.serverSaid(noon)
    assertEquals("2026-12-26T12:00", MaldivesTime.nearestHour())
    assertEquals("2026-12-26T11:00", ReportTime.hoursAgo(1))
    // Time goes on without another answer, whatever the phone is set to meanwhile.
    steadyMs += 3_600_000
    phoneMs = noon - 86_400_000
    assertEquals("2026-12-26T13:00", MaldivesTime.nearestHour())
  }

  @Test
  fun `the app's next start goes on from what the last one kept, and a phone set right keeps nothing`() {
    val kept = mutableListOf<Long?>()
    AppClock.keep = { kept += it }
    phoneMs = noon + 3_600_000
    AppClock.serverSaid(noon)
    AppClock.serverSaid(noon + 1_000)
    assertEquals(listOf<Long?>(noon - steadyMs), kept)

    AppClock.serverSaid(phoneMs)
    assertEquals(listOf(noon - steadyMs, null), kept)
    assertEquals(phoneMs, AppClock.now())
    // Opened again without signal.
    AppClock.restore(noon - steadyMs)
    assertEquals(noon, AppClock.now())
  }

  @Test
  fun `a phone within two minutes of the server keeps its own clock, also once it has been set right`() {
    AppClock.serverSaid(noon + 90_000)
    assertEquals(noon, AppClock.now())
    AppClock.serverSaid(noon + 600_000)
    assertEquals(noon + 600_000, AppClock.now())
    phoneMs = noon + 600_000
    AppClock.serverSaid(noon + 600_000)
    phoneMs += 1_000
    assertEquals(noon + 601_000, AppClock.now())
  }
}
