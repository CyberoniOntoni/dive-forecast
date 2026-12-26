package app.fiftybar.divecurrent.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LayerHourTest {
  private val one = "2026-12-26T13:00"
  private val two = "2026-12-26T14:00"
  private val three = "2026-12-26T15:00"
  private val four = "2026-12-26T16:00"

  @Test
  fun `is now, and moves on with the clock`() {
    assertNull(LayerHour().shown)
    val at = LayerHour().follow(null, one)
    assertEquals(one, at.shown)
    assertEquals(two, at.follow(null, two).shown)
    assertTrue(at.follow(null, two).isNow)
  }

  @Test
  fun `goes with the map's picked hour until it is stepped, and again when the map's changes`() {
    val picked = LayerHour().follow(null, one).follow(three, one)
    assertEquals(three, picked.shown)
    val stepped = picked.step(four)
    assertEquals(four, stepped.follow(three, one).shown)
    assertEquals(two, stepped.follow(two, one).shown)
    assertEquals(one, stepped.follow(null, one).shown)
  }

  @Test
  fun `is now from when the clock reaches the hour stepped to`() {
    val stepped = LayerHour().follow(null, one).step(two)
    assertEquals(three, stepped.follow(null, two).follow(null, three).shown)
    // The app slept past it.
    assertEquals(four, stepped.follow(null, four).shown)
  }

  @Test
  fun `stays on the hour stepped to when the map's own hour becomes now`() {
    val picked = LayerHour().follow(null, one).follow(two, one)
    assertEquals(four, picked.step(four).follow(null, two).shown)
    // Not stepped, it is now with the map.
    assertEquals(three, picked.follow(null, three).shown)
  }

  @Test
  fun `keeps an hour already past that was stepped back to, and Now over the map's hour`() {
    assertEquals(one, LayerHour().follow(null, three).step(one).follow(null, four).shown)
    assertEquals(two, LayerHour().follow(four, one).toNow().follow(four, two).shown)
  }
}
