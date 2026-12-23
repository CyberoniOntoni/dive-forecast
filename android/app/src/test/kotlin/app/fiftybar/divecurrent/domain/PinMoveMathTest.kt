package app.fiftybar.divecurrent.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
    assertEquals(15.0, PinMoveMath.zoomFor(0.0), 0.0)
    assertEquals(15.0, PinMoveMath.zoomFor(330.0), 0.0)
    // 512 dp of map at zoom 0 is the way round the world: 10 km at the zoom chosen spans 180 dp.
    val metresPerDp = 40_075_017.0 / 512 / Math.pow(2.0, PinMoveMath.zoomFor(10_000.0))
    assertEquals(180.0, 10_000 / metresPerDp, 0.01)
  }
}
