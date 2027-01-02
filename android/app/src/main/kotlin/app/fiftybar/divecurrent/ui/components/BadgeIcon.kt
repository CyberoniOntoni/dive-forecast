package app.fiftybar.divecurrent.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser

/** One path of a badge's picture: filled, or a round-ended line [line] wide. */
internal class BadgeShape(val color: Long, val path: String, val line: Float = 0f)

/** A badge's medal on a 48 x 48 square, as the web draws it. The list is [BADGE_ART], written by `npm run badge-icons`. */
internal class BadgeArt(val frame: String, val top: Long, val bottom: Long, val rim: Long, val shapes: List<BadgeShape>)

private const val SIDE = 48f
private const val RIM_WIDTH = 1.6f
private const val LOCKED_ALPHA = 0.45f

/** A badge this version of the app has no picture for (the server added it since) is a plain medal with a star. */
private val UNKNOWN =
  BadgeArt(
    BADGE_ART.getValue("first-report").frame,
    0xFF17807C,
    0xFF07393F,
    0xFF5EF0D6,
    listOf(BadgeShape(0xFFEAFFFA, "M24 11l3.8 8.4 9.2 1 -6.9 6.2 2 9.1L24 31l-8.1 4.7 2 -9.1L11 20.4l9.2 -1Z")),
  )

/** A gray of the same lightness, for a badge not earned yet (the web's grayscale filter). */
internal fun grayOf(argb: Long): Color {
  val color = Color(argb)
  val light = 0.2126f * color.red + 0.7152f * color.green + 0.0722f * color.blue
  return Color(light, light, light)
}

/** The badge's medal: in color once earned, gray and faint until then. The label beside it says what it is. */
@Composable
internal fun BadgeIcon(id: String, earned: Boolean, modifier: Modifier = Modifier) {
  val art = BADGE_ART[id] ?: UNKNOWN
  val paths = remember(art) { art.shapes.map { it.path.toPath() } }
  val frame = remember(art) { art.frame.toPath() }
  fun tone(argb: Long) = if (earned) Color(argb) else grayOf(argb)
  // On the whole medal, not each path: see-through paths would show the ones under them.
  Canvas(modifier.alpha(if (earned) 1f else LOCKED_ALPHA)) {
    scale(size.minDimension / SIDE, pivot = Offset.Zero) {
      drawPath(frame, Brush.verticalGradient(listOf(tone(art.top), tone(art.bottom)), startY = 0f, endY = SIDE))
      drawPath(frame, tone(art.rim), style = Stroke(RIM_WIDTH, join = StrokeJoin.Round))
      art.shapes.forEachIndexed { index, shape ->
        if (shape.line > 0f) drawPath(paths[index], tone(shape.color), style = Stroke(shape.line, cap = StrokeCap.Round, join = StrokeJoin.Round))
        else drawPath(paths[index], tone(shape.color))
      }
    }
  }
}

private fun String.toPath(): Path = PathParser().parsePathString(this).toPath()
