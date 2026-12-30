package app.fiftybar.divecurrent.domain

import app.fiftybar.divecurrent.data.api.ApiFlowBox
import app.fiftybar.divecurrent.data.api.Strength
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The map's drawing of the flow, held to the web's lib/flow-layer.ts. */
class FlowDrawTest {
  @Test
  fun `each forecast band's speed draws in its own class, as a channel's jet does on the web`() {
    assertEquals(0, FlowDraw.classOf(FlowDraw.KNOTS.getValue(Strength.Slack)))
    assertEquals(1, FlowDraw.classOf(FlowDraw.KNOTS.getValue(Strength.Mild)))
    assertEquals(2, FlowDraw.classOf(FlowDraw.KNOTS.getValue(Strength.Strong)))
    assertEquals(3, FlowDraw.classOf(FlowDraw.KNOTS.getValue(Strength.TooStrong)))
    // The edges themselves start the class above.
    FlowDraw.CLASSES.forEachIndexed { index, item -> assertEquals(index, FlowDraw.classOf(item.fromKnots)) }
    assertEquals(0, FlowDraw.classOf(0.549))
  }

  @Test
  fun `a phone screen holds between 150 and 500 particles, one per 1100 dp square`() {
    assertEquals(150, FlowDraw.particleCount(100.0, 100.0))
    assertEquals(500, FlowDraw.particleCount(1000.0, 2000.0))
    assertEquals(327, FlowDraw.particleCount(400.0, 900.0))
  }

  @Test
  fun `a knot moves 22 dp a second whatever the zoom`() {
    val view = FlowView(4.0, 73.0, 4.5, 73.3)
    // Half a degree over 500 dp: 22 dp is 0.022 degrees.
    assertEquals(0.022, FlowDraw.degPerKnotSecond(view, 500.0), 1e-12)
  }

  @Test
  fun `puts lat and lon on screen from two corners, and back`() {
    val screen = FlowScreen(4.5, 73.0, 0.0, 0.0, 4.0, 73.5, 1000.0, 1002.0)
    assertEquals(0f, screen.x(73.0), 1e-3f)
    assertEquals(1000f, screen.x(73.5), 1e-3f)
    assertEquals(1002f, screen.y(4.0), 1e-3f)
    assertEquals(4.25, screen.lat(screen.y(4.25).toDouble()), 1e-6)
    assertEquals(73.2, screen.lon(screen.x(73.2).toDouble()), 1e-6)
    // Mercator: the middle latitude sits a little south of the middle of the screen.
    assertTrue(screen.y(4.25) > 500f)
  }

  @Test
  fun `an atoll is built when its box comes within a little of the view`() {
    val view = FlowView(4.0, 73.0, 4.5, 73.5)
    assertTrue(FlowDraw.near(ApiFlowBox(4.4, 4.8, 73.4, 73.8), view))
    assertTrue(FlowDraw.near(ApiFlowBox(4.55, 4.9, 73.1, 73.2), view))
    assertFalse(FlowDraw.near(ApiFlowBox(4.7, 4.9, 73.1, 73.2), view))
  }

  @Test
  fun `a trail fades from a faint tail to a bright head, and fades whole with the particle`() {
    val filled = FlowDraw.TRAIL
    // The oldest segment, then the one at the particle.
    assertEquals(0, FlowDraw.fadeStep(filled - 2, filled, 1.0))
    assertEquals(FlowDraw.FADE_STEPS - 1, FlowDraw.fadeStep(-1, filled, 1.0))
    assertEquals(0, FlowDraw.fadeStep(-1, filled, 0.1))
    assertTrue(FlowDraw.fadeShare(0) < FlowDraw.fadeShare(FlowDraw.FADE_STEPS - 1))
    assertEquals(1f, FlowDraw.fadeShare(FlowDraw.FADE_STEPS - 1), 0f)
  }

  @Test
  fun `a still line fades in from its tail to its head, as the web's gradient`() {
    // 20 segments: the first quarter or so in the faintest step, the last in the brightest.
    assertEquals(0, FlowDraw.stillFadeStep(0, 20))
    assertEquals(FlowDraw.FADE_STEPS - 1, FlowDraw.stillFadeStep(19, 20))
    assertEquals(2, FlowDraw.stillFadeStep(10, 20))
    // A one-segment line sits in the middle step.
    assertEquals(2, FlowDraw.stillFadeStep(0, 1))
    assertEquals(0.1f, FlowDraw.stillFadeShare(0), 1e-6f)
    assertEquals(0.9f, FlowDraw.stillFadeShare(FlowDraw.FADE_STEPS - 1), 1e-6f)
  }
}
