package app.fiftybar.divecurrent.domain

import kotlin.math.PI
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * How far and which way a "Wrong pin?" move takes a pin, worded as the web's (lib/pin-move-limits.ts), and whether
 * the server would take it: at least [minMetres] from the pin and at most [maxKm] away.
 */
object PinMoveMath {
  /** Great-circle distance, metres. */
  fun metres(fromLat: Double, fromLon: Double, toLat: Double, toLon: Double): Double {
    val rad = PI / 180
    val dLat = (toLat - fromLat) * rad
    val dLon = (toLon - fromLon) * rad
    val h = sin(dLat / 2).let { it * it } + cos(fromLat * rad) * cos(toLat * rad) * sin(dLon / 2).let { it * it }
    return 2 * 6371_000 * asin(min(1.0, sqrt(h)))
  }

  /** Initial bearing, degrees clockwise from north, in [0, 360). */
  fun bearing(fromLat: Double, fromLon: Double, toLat: Double, toLon: Double): Double {
    val rad = PI / 180
    val east = sin((toLon - fromLon) * rad) * cos(toLat * rad)
    val north = cos(fromLat * rad) * sin(toLat * rad) - sin(fromLat * rad) * cos(toLat * rad) * cos((toLon - fromLon) * rad)
    return ((atan2(east, north) / rad) % 360 + 360) % 360
  }

  /**
   * The zoom at which a map this big, centred between two spots, shows both clear of its edges: [CLOSE_ZOOM], close
   * enough to tell a channel from the reef beside it, or further out for a long move. The world is 512 dp wide at zoom 0.
   */
  fun zoomFor(fromLat: Double, fromLon: Double, toLat: Double, toLon: Double, widthDp: Double, heightDp: Double): Double {
    val east = maxOf(metres(fromLat, fromLon, fromLat, toLon), 1.0)
    val north = maxOf(metres(fromLat, fromLon, toLat, fromLon), 1.0)
    val dpPerMetre = min(room(widthDp) / east, room(heightDp) / north)
    return min(CLOSE_ZOOM, ln(40_075_017.0 / 512 * dpPerMetre) / ln(2.0))
  }

  /** What is left of a map's side between its margins; a sliver of a map (the keyboard up) still gives some. */
  private fun room(sideDp: Double): Double = maxOf(sideDp - 2 * EDGE_DP, sideDp / 4, 8.0)

  const val CLOSE_ZOOM = 15.0

  /** Kept clear along the map's edges: a spot's dot and its ring are 14 dp from the middle out. */
  const val EDGE_DP = 32.0

  /** "350 m north-east", or "1.4 km south". */
  fun summary(fromLat: Double, fromLon: Double, toLat: Double, toLon: Double): String {
    val m = metres(fromLat, fromLon, toLat, toLon)
    val distance = if (m < 1000) "${m.roundToInt()} m" else if (m < 10_000) String.format(java.util.Locale.ROOT, "%.1f km", m / 1000) else "${(m / 1000).roundToInt()} km"
    val names = listOf("north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west")
    return "$distance ${names[(bearing(fromLat, fromLon, toLat, toLon) / 45).roundToInt() % 8]}"
  }

  /** Why the server would refuse this move, in its words, or null when it would take it. */
  fun refusal(fromLat: Double, fromLon: Double, toLat: Double, toLon: Double, minMetres: Int, maxKm: Int): String? {
    val m = metres(fromLat, fromLon, toLat, toLon)
    return when {
      m < minMetres -> "That is where the pin is already. Put it where the site is."
      m > maxKm * 1000 -> "That is over $maxKm km away: add it as a new site instead."
      else -> null
    }
  }
}
