package app.fiftybar.divecurrent.domain

import app.fiftybar.divecurrent.data.api.ApiEditablePlan
import app.fiftybar.divecurrent.data.api.ApiJson
import app.fiftybar.divecurrent.data.api.ApiPlanLimits
import app.fiftybar.divecurrent.data.api.PlanBody
import app.fiftybar.divecurrent.data.api.PlanDayBody
import app.fiftybar.divecurrent.data.api.PlanStopBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlanDraftTest {
  private val limits = ApiPlanLimits()
  private val known = setOf("furana-south", "banana-reef")
  private val channels = setOf("furana-south")

  private fun twoDives(): PlanDraft {
    var draft = PlanDraft.new("2026-11-17", limits).withTitle("North Malé week")
    val day = draft.days.single().key
    draft = draft.addStop(day).addStop(day)
    val (first, second) = draft.days.single().stops
    return draft
      .changeStop(day, first.key) { it.copy(siteId = "furana-south", want = "incoming") }
      .changeStop(day, second.key) { it.copy(siteId = "banana-reef", want = "incoming", note = "  Drift  ") }
  }

  @Test
  fun `a new plan starts today at the default boat speed, and dives at the usual times`() {
    val draft = twoDives()
    assertEquals("8", draft.speed)
    assertEquals("2026-11-17", draft.days.single().date)
    assertEquals(listOf("07:00", "10:30"), draft.days.single().stops.map { it.time })
    assertEquals("2026-11-18", draft.addDay("2026-11-17").days.last().date)
  }

  @Test
  fun `a day moved to an earlier date takes its place in order`() {
    val two = twoDives().addDay("2026-11-17")
    val second = two.days.last()
    val moved = two.setDate(second.key, "2026-11-10")
    assertEquals(listOf("2026-11-10", "2026-11-17"), moved.days.map { it.date })
    assertEquals(second.key, moved.days.first().key)
  }

  @Test
  fun `sends a wanted way only at a channel, and leaves out empty text`() {
    val body = twoDives().body { it in channels }
    assertNull(body.notes)
    assertEquals(
      listOf(PlanStopBody("furana-south", "07:00", null, "incoming"), PlanStopBody("banana-reef", "10:30", "Drift", null)),
      body.days.single().stops,
    )
    assertEquals(8.0, body.boatSpeedKn, 0.0)
  }

  @Test
  fun `sends a day with no dives with its empty list`() {
    val body = PlanDraft.new("2026-11-17", limits).withTitle("Rest day").body { false }
    val sent = ApiJson.encodeToString(PlanBody.serializer(), body)
    assertTrue(sent, sent.contains(""""days":[{"date":"2026-11-17","stops":[]}]"""))
  }

  @Test
  fun `moving a dive keeps each slot's time`() {
    val draft = twoDives()
    val moved = draft.moveStop(draft.days.single().key, 0, 1).days.single().stops
    assertEquals(listOf("banana-reef", "furana-south"), moved.map { it.siteId })
    assertEquals(listOf("07:00", "10:30"), moved.map { it.time })
    assertEquals(draft, draft.moveStop(draft.days.single().key, 1, 1))
  }

  @Test
  fun `finds what the server would refuse, in its words`() {
    val ok = twoDives()
    assertNull(ok.problem(limits) { it in known })
    assertEquals("Give the plan a title", ok.withTitle("  ").problem(limits) { it in known })
    assertEquals("Boat speed must be 3 to 40 knots", ok.withSpeed("2").problem(limits) { it in known })
    assertNull(ok.withSpeed("7,5").problem(limits) { it in known })
    val day = ok.days.single().key
    assertEquals("Pick a dive site for each dive on Tue 17 Nov", ok.addStop(day).problem(limits) { it in known })
    val twice = ok.addDay("2026-11-17").let { it.setDate(it.days.last().key, "2026-11-17") }
    assertEquals("Tue 17 Nov is in the plan twice", twice.problem(limits) { it in known })
    assertEquals("Add at least one day", ok.removeDay(day).problem(limits) { it in known })
    assertEquals("Each day needs a date", ok.setDate(day, "2019-12-31").problem(limits) { it in known })
    assertEquals("Each day needs a date", ok.setDate(day, "2026-02-30").problem(limits) { it in known })
  }

  @Test
  fun `a dive added after the last usual time is later than it, never the next day`() {
    assertEquals("07:00", PlanDraft.nextDiveTime(""))
    assertEquals("21:00", PlanDraft.nextDiveTime("19:30"))
    assertEquals("22:00", PlanDraft.nextDiveTime("21:00"))
    assertEquals("23:30", PlanDraft.nextDiveTime("22:30"))
    assertEquals("23:30", PlanDraft.nextDiveTime("23:30"))
  }

  @Test
  fun `refuses a new plan when the diver keeps the most plans already`() {
    assertNull(PlanDraft.listFull(39, limits))
    assertEquals("You can keep up to 40 plans. Delete an old one first.", PlanDraft.listFull(40, limits))
  }

  @Test
  fun `opens a saved plan as it was`() {
    val plan =
      ApiEditablePlan(
        id = "Kq7vHtmWpdNrcXfa",
        title = "Ari",
        notes = "Bring a hook",
        boatSpeedKn = 7.5,
        days = listOf(PlanDayBody("2026-11-17", listOf(PlanStopBody("furana-south", "09:00", "Early", "outgoing")))),
      )
    val draft = PlanDraft.from(plan)
    assertEquals("7.5", draft.speed)
    assertEquals("Bring a hook", draft.notes)
    assertEquals(DraftStop(draft.days.single().stops.single().key, "furana-south", "09:00", "Early", "outgoing"), draft.days.single().stops.single())
    assertEquals(plan.days, draft.body { true }.days)
  }
}
