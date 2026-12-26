package app.fiftybar.divecurrent.domain

import app.fiftybar.divecurrent.data.api.ApiGlance
import app.fiftybar.divecurrent.data.api.ApiNowcastWeek
import app.fiftybar.divecurrent.data.api.ApiSiteWeek
import app.fiftybar.divecurrent.data.api.ApiWeekLook
import java.time.OffsetDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The time picker's rules, as the web's components/MapTimePicker.tsx. */
class MapTimeTest {
  private fun ms(wall: String) = OffsetDateTime.parse("$wall:00+05:00").toInstant().toEpochMilli()

  /** A week of 7 days and 6 hours from the start of the 26th, a Saturday. */
  private val length = 7 * 24 + 6

  private fun at(now: String, picked: String? = null, length: Int = this.length) = MapTime.at(ms(now), picked, length, open = true, asked = true)

  @Test
  fun `a picked hour is kept only while it means something`() {
    assertEquals("2026-12-28T08:00", at("2026-12-26T14:12", "2026-12-28T08:00").shown)
    // Earlier today stays, now itself is now, yesterday's is gone.
    assertEquals("2026-12-26T06:00", at("2026-12-26T14:12", "2026-12-26T06:00").shown)
    assertNull(at("2026-12-26T14:12", "2026-12-26T14:00").shown)
    assertNull(at("2026-12-27T00:01", "2026-12-26T20:00").shown)
    // The last hour of the week, and the one past it.
    assertEquals("2027-01-02T05:00", at("2026-12-26T14:12", "2027-01-02T05:00").shown)
    assertNull(at("2026-12-26T14:12", "2027-01-02T06:00").shown)
  }

  @Test
  fun `another day keeps the hour of day, and today goes back to now`() {
    val time = at("2026-12-26T14:12", "2026-12-27T08:00")
    assertEquals(1, time.day)
    assertEquals(8, time.days)
    assertEquals("2026-12-30T08:00", time.onDay(4))
    assertEquals("2026-12-26T14:00", time.onDay(0))
    // The short last day ends at its last hour.
    assertEquals("2027-01-02T05:00", time.onDay(7))
    assertEquals(168..173, at("2026-12-26T14:12", "2027-01-02T03:00").span)
  }

  @Test
  fun `just before midnight now is tomorrow's first hour, and today its own last`() {
    val time = at("2026-12-26T23:45")
    assertEquals("2026-12-27T00:00", time.now)
    assertEquals(1, time.day)
    assertEquals("2026-12-26T23:00", time.onDay(0))
  }

  @Test
  fun `names today, tomorrow, then the date`() {
    val time = at("2026-12-26T14:12")
    assertEquals("Today, 18:00", time.label("2026-12-26T18:00"))
    assertEquals("Tomorrow, 08:00", time.label("2026-12-27T08:00"))
    assertEquals("Mon 28 Dec, 08:00", time.label("2026-12-28T08:00"))
    assertEquals(listOf("Today", "Sun", "Mon"), (0..2).map(time::dayName))
  }

  @Test
  fun `a week that ended before now offers nothing and says so`() {
    val time = at("2026-12-26T14:12", "2026-12-26T06:00", length = 10)
    assertEquals(0, time.length)
    assertNull(time.shown)
    assertTrue(time.failed)
    assertFalse(at("2026-12-26T14:12").failed)
  }

  @Test
  fun `with only the saved atolls' weeks it says the other sites are loading or did not load`() {
    fun partial(updating: Boolean) = MapTime.at(ms("2026-12-26T14:12"), null, length, open = true, asked = true, partial = true, updating = updating)
    assertTrue(partial(updating = true).let { it.partial && it.updating && !it.failed && it.length == length })
    assertTrue(partial(updating = false).let { it.partial && it.failed && it.length == length })
  }

  @Test
  fun `reads a site's hours by wall time, across midnight and gaps`() {
    val look = ApiWeekLook("incoming", "mild", "low", ApiGlance(40.0, "incoming", "incoming", "incoming, toward NE", "mild", "incoming", rank = 2))
    val other = look.copy(strength = "unheard of")
    val week =
      MapWeek.of(
        ApiNowcastWeek(1, "m", listOf(ApiSiteWeek("a", stale = true, from = "2026-12-25T23:00", looks = listOf(look, other), hours = listOf(0, -1, 1, 0)), ApiSiteWeek("dry")))
      )
    assertEquals(40.0, week.glance("a", "2026-12-25T23:00")!!.arrowBearing, 0.0)
    assertEquals(40.0, week.glance("a", "2026-12-26T02:00")!!.arrowBearing, 0.0)
    // A gap, a strength this app does not know, before, after, and a site with no hours.
    for (wall in listOf("2026-12-26T00:00", "2026-12-26T01:00", "2026-12-25T22:00", "2026-12-26T03:00")) assertNull(wall, week.glance("a", wall))
    assertNull(week.glance("dry", "2026-12-26T02:00"))
    assertEquals(3, week.length("2026-12-26"))
    assertTrue(week.stale("a"))
  }
}
