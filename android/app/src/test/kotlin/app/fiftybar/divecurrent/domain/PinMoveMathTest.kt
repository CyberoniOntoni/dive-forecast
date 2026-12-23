package app.fiftybar.divecurrent.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PinMoveMathTest {
  @Test
  fun wordsAMoveAsTheWebDoes() {
    // The same case as lib/pin-moves.test.ts: about 330 m north-east.
    assertEquals("330 m north-east", PinMoveMath.summary(4.0, 73.0, 4.0021, 73.0021))
    assertEquals("1.1 km south", PinMoveMath.summary(4.0, 73.0, 3.99, 73.0))
  }

  @Test
  fun refusesTheSameSpotAndOneTooFar() {
    assertEquals("That is where the pin is already. Put it where the site is.", PinMoveMath.refusal(4.0, 73.0, 4.00005, 73.0, 10, 10))
    assertEquals("That is over 10 km away: add it as a new site instead.", PinMoveMath.refusal(4.0, 73.0, 4.1, 73.0, 10, 10))
    assertNull(PinMoveMath.refusal(4.0, 73.0, 4.0021, 73.0021, 10, 10))
  }

  @Test
  fun opensFarEnoughOutToShowBothSpots() {
    // 512 dp of map at zoom 0 is the way round the world.
    fun dp(metres: Double, zoom: Double) = metres / (40_075_017.0 / 512 / Math.pow(2.0, zoom))
    assertEquals(15.0, PinMoveMath.zoomFor(4.0, 73.0, 4.0, 73.0, 360.0, 300.0), 0.0)
    assertEquals(15.0, PinMoveMath.zoomFor(4.0, 73.0, 4.0021, 73.0021, 360.0, 300.0), 0.0)
    // Far apart, the spots fill the map up to its margins, whichever side is the tight one.
    val north = PinMoveMath.metres(4.0, 73.0, 4.08, 73.0)
    assertEquals(300 - 64.0, dp(north, PinMoveMath.zoomFor(4.0, 73.0, 4.08, 73.0, 360.0, 300.0)), 0.01)
    val east = PinMoveMath.metres(4.0, 73.0, 4.0, 73.08)
    assertEquals(360 - 64.0, dp(east, PinMoveMath.zoomFor(4.0, 73.0, 4.0, 73.08, 360.0, 300.0)), 0.01)
    // A map squeezed by the keyboard still shows both.
    assertTrue(dp(north, PinMoveMath.zoomFor(4.0, 73.0, 4.08, 73.0, 360.0, 60.0)) < 60)
  }
}
