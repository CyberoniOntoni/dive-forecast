package app.fiftybar.divecurrent.domain

import app.fiftybar.divecurrent.data.api.Confidence
import app.fiftybar.divecurrent.data.api.GlanceTone
import app.fiftybar.divecurrent.data.api.Strength
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SiteOutlookTest {
  // Kandooma Thila, 17 Nov 2026 from 00:00 (levelM rounded): high 05:00, low 12:00, high 17:00, low 23:00.
  private val day =
    listOf(-0.11, -0.03, 0.06, 0.15, 0.22, 0.25, 0.23, 0.17, 0.09, 0.01, -0.06, -0.10, -0.11, -0.09, -0.05, -0.01, 0.01,
      0.02, 0.01, -0.03, -0.07, -0.10, -0.12, -0.13, -0.12)

  @Test
  fun `highs and lows are found where the tide turns`() {
    val turns = SiteOutlook.tideTurns(day)
    assertEquals(listOf(TideTurn(5, true), TideTurn(12, false), TideTurn(17, true), TideTurn(23, false)), turns)
  }

  @Test
  fun `a flat top counts once and the ends are never turns`() {
    assertEquals(listOf(TideTurn(2, true)), SiteOutlook.tideTurns(listOf(0.0, 0.1, 0.2, 0.2, 0.1)))
    assertEquals(emptyList<TideTurn>(), SiteOutlook.tideTurns(listOf(0.3, 0.2, 0.1)))
  }

  @Test
  fun `next turn and trend read from the hour`() {
    val turns = SiteOutlook.tideTurns(day)
    assertEquals(TideTurn(12, false), SiteOutlook.nextTurn(turns, 7))
    assertEquals(TideTurn(12, false), SiteOutlook.nextTurn(turns, 5))
    assertNull(SiteOutlook.nextTurn(turns, 23))
    assertEquals(TideTrend.Falling, SiteOutlook.trend(day, 7))
    assertEquals(TideTrend.Rising, SiteOutlook.trend(day, 0))
    assertEquals(TideTrend.Rising, SiteOutlook.trend(day, 14))
    // At a turn, the way it goes from there, as the turn named beside it: falling from the high, rising from the low.
    assertEquals(TideTrend.Falling, SiteOutlook.trend(day, 5))
    assertEquals(TideTrend.Rising, SiteOutlook.trend(day, 12))
    assertEquals(TideTrend.Rising, SiteOutlook.trend(day, day.lastIndex))
    assertNull(SiteOutlook.trend(listOf(0.1), 0))
  }

  private fun g(label: String, tone: GlanceTone, way: String = "outgoing") =
    Glance(90.0, way, way, way, label, Strength.Mild, Confidence.Low, 1f, tone, 1, false)

  @Test
  fun `the flow changes on a new strength word or a new way`() {
    val week =
      listOf(
        g("strong", GlanceTone.Outgoing),
        g("strong", GlanceTone.Outgoing),
        g("mild", GlanceTone.Outgoing),
        g("mild", GlanceTone.Incoming),
      )
    assertEquals(2, SiteOutlook.nextFlowChange(week, 0))
    assertEquals(3, SiteOutlook.nextFlowChange(week, 2))
    assertNull(SiteOutlook.nextFlowChange(week, 3))
    // An hour without a reading is where the flow next changes, so the page can say the forecast stops there.
    assertEquals(1, SiteOutlook.nextFlowChange(listOf(g("strong", GlanceTone.Outgoing), null, g("mild", GlanceTone.Outgoing)), 0))
  }

  @Test
  fun `along a reef a new heading is a change even with the same word and tone`() {
    val week =
      listOf(
        g("mild", GlanceTone.Along, "running NE"),
        g("mild", GlanceTone.Along, "running NE"),
        g("mild", GlanceTone.Along, "running SW"),
      )
    assertEquals(2, SiteOutlook.nextFlowChange(week, 0))
  }

  @Test
  fun `turns take the short way round`() {
    assertEquals(370f, SiteOutlook.shortTurnTarget(350f, 10f))
    assertEquals(-10f, SiteOutlook.shortTurnTarget(10f, 350f))
    assertEquals(90f, SiteOutlook.shortTurnTarget(0f, 90f))
  }

  @Test
  fun `days start at the first hour and every midnight`() {
    val times = listOf("2026-11-16T22:00", "2026-11-16T23:00", "2026-11-17T00:00", "2026-11-17T01:00", "2026-11-18T00:00")
    val starts = SiteOutlook.dayStarts(times)
    assertEquals(listOf(0, 2, 4), starts)
    assertEquals(0, SiteOutlook.dayOf(starts, 1))
    assertEquals(1, SiteOutlook.dayOf(starts, 3))
    assertEquals(2, SiteOutlook.dayOf(starts, 4))
  }

  @Test
  fun `a day whose midnight hour is missing still starts at its first hour`() {
    // The server leaves out hours it has no reading for: here 21:00 is followed by 02:00 the next day.
    val times = listOf("2026-10-06T20:00", "2026-10-06T21:00", "2026-10-07T02:00", "2026-10-07T03:00", "2026-10-08T00:00")
    assertEquals(listOf(0, 2, 4), SiteOutlook.dayStarts(times))
  }

  @Test
  fun `hours between counts the clock, not the steps, as the web's flow-next line`() {
    assertEquals(5L, SiteOutlook.hoursBetween("2026-10-06T21:00", "2026-10-07T02:00"))
    assertEquals(1L, SiteOutlook.hoursBetween("2026-10-06T21:00", "2026-10-06T22:00"))
    assertEquals(null, SiteOutlook.hoursBetween("soon", "2026-10-06T22:00"))
  }
}
