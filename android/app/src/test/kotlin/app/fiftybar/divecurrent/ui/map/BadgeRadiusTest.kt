package app.fiftybar.divecurrent.ui.map

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BadgeRadiusTest {
  @Test
  fun `the place kept clear for a badge is as wide as the map draws it`() {
    assertEquals(6f, badgeRadiusAt(4f), 0f)
    assertEquals(8.5f, badgeRadiusAt(8f), 1e-4f)
    assertEquals(10f, badgeRadiusAt(9.5f), 1e-4f)
    assertEquals(13f, badgeRadiusAt(15f), 0f)
  }

  @Test
  fun `a still picture is made again only for pins that came, went or moved`() {
    val drawn = floatArrayOf(10f, 20f, 8f, 0f)
    assertTrue(PlanktonView.samePlaces(drawn, floatArrayOf(10.4f, 19.8f, 8f, 0f)))
    assertFalse(PlanktonView.samePlaces(floatArrayOf(), drawn))
    assertFalse(PlanktonView.samePlaces(drawn, floatArrayOf(14f, 20f, 8f, 0f)))
  }
}
