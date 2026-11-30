package app.fiftybar.divecurrent.ui.map

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class FlowLinesTest {
  @Test
  fun `segments past the first buffer are kept in order, and clear starts the next frame empty`() {
    val lines = FlowLines()
    val segments = 100
    for (index in 0 until segments) lines.add(index.toFloat(), index + 0.5f, index + 1f, index + 1.5f)
    assertEquals(4 * segments, lines.size)
    assertArrayEquals(floatArrayOf(99f, 99.5f, 100f, 100.5f), lines.points.copyOfRange(4 * 99, 4 * 100), 0f)
    assertArrayEquals(floatArrayOf(0f, 0.5f, 1f, 1.5f), lines.points.copyOfRange(0, 4), 0f)
    lines.clear()
    assertEquals(0, lines.size)
    lines.add(1f, 2f, 3f, 4f)
    assertArrayEquals(floatArrayOf(1f, 2f, 3f, 4f), lines.points.copyOfRange(0, 4), 0f)
  }
}
