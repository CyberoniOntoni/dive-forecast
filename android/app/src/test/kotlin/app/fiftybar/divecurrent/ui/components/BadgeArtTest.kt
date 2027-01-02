package app.fiftybar.divecurrent.ui.components

import androidx.compose.ui.graphics.vector.PathParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BadgeArtTest {
  @Test
  fun everyPathOfEveryBadgeReads() {
    assertEquals(19, BADGE_ART.size)
    for ((id, art) in BADGE_ART) {
      assertTrue(id, art.shapes.isNotEmpty())
      for (path in art.shapes.map { it.path } + art.frame) assertTrue("$id: $path", PathParser().parsePathString(path).toNodes().size > 1)
    }
  }

  @Test
  fun aLockedBadgeIsGray() {
    val gray = grayOf(0xFF17807C)
    assertEquals(gray.red, gray.green, 0.001f)
    assertEquals(gray.green, gray.blue, 0.001f)
  }
}
