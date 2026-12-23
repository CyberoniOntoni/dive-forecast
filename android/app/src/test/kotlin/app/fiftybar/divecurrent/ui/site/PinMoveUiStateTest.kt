package app.fiftybar.divecurrent.ui.site

import app.fiftybar.divecurrent.data.api.ApiLatLon
import app.fiftybar.divecurrent.data.api.ApiMyPinMove
import app.fiftybar.divecurrent.data.api.ApiPinMove
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PinMoveUiStateTest {
  private val pin = ApiLatLon(4.0, 73.0)
  private val spot = ApiLatLon(4.0021, 73.0021)
  private val picked = PinMoveUiState(form = ApiPinMove(siteId = "s", pin = pin, canAsk = true), picked = spot, note = "GPS", busy = true)

  private fun answer(status: String, waitingForCatalog: Boolean = false, note: String? = null) =
    ApiPinMove(siteId = "s", pin = pin, canAsk = true, mine = ApiMyPinMove("m", status, spot, note, waitingForCatalog = waitingForCatalog))

  @Test
  fun aModeratorsCatalogMoveKeepsItsSpotOnTheMap() {
    val sent = picked.showing(answer("approved", waitingForCatalog = true), "Saved.")
    assertEquals(spot, sent.picked)
    assertEquals("330 m north-east", sent.summary)
    assertTrue(sent.approvedSpot)
    // Nothing left to send or lose until another spot is picked.
    assertFalse(sent.dirty)
    val again = sent.copy(picked = ApiLatLon(4.003, 73.0))
    assertTrue(again.dirty)
    assertFalse(again.approvedSpot)
  }

  @Test
  fun aWaitingRequestKeepsItsSpotAndNote() {
    val sent = picked.showing(answer("pending", note = "GPS"), "Thanks.")
    assertEquals(spot, sent.picked)
    assertFalse(sent.dirty)
    assertFalse(sent.approvedSpot)
    assertTrue(sent.copy(note = "GPS from the boat").dirty)
  }

  @Test
  fun aMoveDoneOrRefusedLeavesNoSpot() {
    assertNull(picked.showing(answer("approved"), "Saved.").picked)
    assertNull(picked.showing(answer("rejected"), null).picked)
  }

  @Test
  fun readingTheFormAgainKeepsWhatIsNotSentYet() {
    val fresh = ApiPinMove(siteId = "s", pin = pin, canAsk = true)
    // Signed in again after the sign-in ran out on Send.
    val back = picked.showing(fresh, null, keepTyped = true)
    assertEquals(spot, back.picked)
    assertEquals("GPS", back.note)
    // A note typed before any spot stays too.
    assertEquals("GPS", picked.copy(picked = null).showing(fresh, null, keepTyped = true).note)
    // Nothing typed: the standing move's own spot shows.
    assertEquals(spot, PinMoveUiState().showing(answer("pending", note = "GPS"), null, keepTyped = true).picked)
  }
}
