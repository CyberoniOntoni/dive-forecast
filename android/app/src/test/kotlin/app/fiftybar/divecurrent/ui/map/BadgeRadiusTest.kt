package app.fiftybar.divecurrent.ui.map

import org.junit.Assert.assertEquals
import org.junit.Test

class BadgeRadiusTest {
  @Test
  fun `the place kept clear for a badge is as wide as the map draws it`() {
    assertEquals(6f, badgeRadiusAt(4f), 0f)
    assertEquals(8.5f, badgeRadiusAt(8f), 1e-4f)
    assertEquals(10f, badgeRadiusAt(9.5f), 1e-4f)
    assertEquals(13f, badgeRadiusAt(15f), 0f)
  }
}
