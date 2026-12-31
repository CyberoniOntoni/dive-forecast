package app.fiftybar.divecurrent.domain

import app.fiftybar.divecurrent.data.api.ApiFlowBox
import app.fiftybar.divecurrent.data.api.Strength
import kotlin.math.PI
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * How the map draws the current-flow particles, as the web's lib/flow-layer.ts: the speed classes and their strokes,
 * how many particles a screen holds, how fast they move on screen, and which atolls are near the view. Sizes are dp,
 * where the web's are CSS pixels. The plankton itself is in FlowPlankton.kt; the trails here are the plain drawing kept for
 * phones that cannot draw it.
 */
object FlowDraw {
  /**
   * One speed class, from [fromKnots] up. The plankton (ui/map/PlanktonGl.kt) glows in [glow] round a [heart]; the plain
   * drawing for phones that cannot draw it is a stroke of [widthDp] in [line] at [alpha] at the trail's head.
   */
  data class SpeedClass(val fromKnots: Double, val label: String, val heart: Int, val glow: Int, val line: Int, val widthDp: Float, val alpha: Float)

  /**
   * Slack and drifting, mild, strong, very strong (lib/flow-layer.ts FLOW_CLASSES: same edges and colours). The edges sit
   * between the band speeds ([KNOTS]), so a channel's jet draws in its band's class. Deep blue slack, blue mild, ice blue
   * strong, rose very strong, each brighter than the one before.
   */
  val CLASSES: List<SpeedClass> =
    listOf(
      SpeedClass(0.0, "Slack", heart = 0x96C8FF, glow = 0x3273FF, line = 0x78B0FF, widthDp = 1f, alpha = 0.45f),
      SpeedClass(0.55, "Mild", heart = 0xDCF3FF, glow = 0x268EFF, line = 0x9CD0FF, widthDp = 1.1f, alpha = 0.6f),
      SpeedClass(1.8, "Strong", heart = 0xF0FEFF, glow = 0x46CDFF, line = 0xB9EEFF, widthDp = 1.4f, alpha = 0.75f),
      SpeedClass(4.6, "Very strong", heart = 0xFFECF2, glow = 0xFF548C, line = 0xFF9EBE, widthDp = 1.7f, alpha = 0.85f),
    )

  /** The class a speed in knots draws in. */
  fun classOf(knots: Double): Int {
    var chosen = 0
    for (index in 1 until CLASSES.size) if (knots >= CLASSES[index].fromKnots) chosen = index
    return chosen
  }

  /** The map's speed for each forecast band, knots (lib/flow-wire.ts FLOW_KNOTS): a pin's arrow as the flow reads it. */
  val KNOTS: Map<Strength, Double> = mapOf(Strength.Slack to 0.1, Strength.Mild to 1.2, Strength.Strong to 3.0, Strength.TooStrong to 5.0)

  /** The legend's words; the lagoon part is approximate, and none of it is for navigation (lib/flow-layer.ts FLOW_NOTE). */
  const val NOTE =
    "How the water moves this hour: through every reef gap and along the outer reefs from the forecast, the open sea from the ocean model. Inside the lagoon the flow is indicative only. Not for navigation."

  /** The web's zoom 7: MapLibre's tiles are twice Leaflet's, so one zoom less. Below it an atoll is a few dots wide. */
  const val MIN_ZOOM = 6.0

  /** On-screen speed: dp per second for one knot, at every zoom. */
  const val DP_PER_KNOT = 22.0

  /** Trail points kept per particle, one every [TRAIL_EVERY_S]: about 1 s of path. */
  const val TRAIL = 16
  const val TRAIL_EVERY_S = 0.065

  /** Trails are drawn in this many fading steps from tail to head. */
  const val FADE_STEPS = 5

  /** Longest step a frame may take, so a slow frame or the app coming back does not throw the particles. */
  const val MAX_STEP_S = 0.05

  private const val AREA_PER_PARTICLE_DP2 = 1100.0
  private const val MIN_PARTICLES = 150
  /** The web's cap for phones and small windows, so the map stays smooth and the battery lasts. */
  private const val MAX_PARTICLES = 500

  /** How near an atoll's box must come to the view, in degrees, for its raster to be built. */
  private const val NEAR_DEG = 0.06

  fun particleCount(widthDp: Double, heightDp: Double): Int =
    max(MIN_PARTICLES, min(MAX_PARTICLES, ((widthDp * heightDp) / AREA_PER_PARTICLE_DP2).roundToInt()))

  /** Degrees of latitude a knot moves a particle in one second, for a view [heightDp] tall. */
  fun degPerKnotSecond(view: FlowView, heightDp: Double): Double = DP_PER_KNOT * (view.north - view.south) / max(1.0, heightDp)

  /** Whether [box] comes within a little of [view]. */
  fun near(box: ApiFlowBox, view: FlowView): Boolean =
    box.north + NEAR_DEG >= view.south && box.south - NEAR_DEG <= view.north && box.east + NEAR_DEG >= view.west && box.west - NEAR_DEG <= view.east

  /** Web Mercator's y for a latitude, 0 at the equator, growing north; the map's screen y is linear in it. */
  fun mercatorY(lat: Double): Double {
    val s = sin(max(-85.0, min(85.0, lat)) * PI / 180)
    return ln((1 + s) / (1 - s)) / 2
  }

  /**
   * How bright a fade step is, 0 to 1, eased so most of a trail is faint and the head is bright: step 0 is the tail,
   * [FADE_STEPS] - 1 the head.
   */
  fun fadeShare(step: Int): Float {
    val share = (step + 1f) / FADE_STEPS
    return share * share
  }

  /**
   * The fade step of segment [segment] of a still streamline of [segments], tail first: the web draws each still line
   * with a gradient from clear at its start to the class's alpha at its end, here in [FADE_STEPS] steps by where the
   * segment's middle falls.
   */
  fun stillFadeStep(segment: Int, segments: Int): Int = min(FADE_STEPS - 1, kotlin.math.floor((segment + 0.5) / segments * FADE_STEPS).toInt())

  /** How bright a still line's fade step is, 0 to 1: the gradient's value at the step's middle, linear as the web's. */
  fun stillFadeShare(step: Int): Float = (step + 0.5f) / FADE_STEPS

  /**
   * The fade step of a trail segment: [fromHead] segments back from the particle on a trail of [filled] points, at the
   * particle's own [shown] opacity (fading in and out).
   */
  fun fadeStep(fromHead: Int, filled: Int, shown: Double): Int =
    min(FADE_STEPS - 1, kotlin.math.floor(((filled - 1 - fromHead).toDouble() / filled) * shown * FADE_STEPS).toInt())
}

/**
 * Turns lat/lon into screen pixels for a flat, unrotated map: x is linear in longitude and y in Mercator y. Set from
 * two points whose screen places are known (the view's corners).
 */
class FlowScreen(lat0: Double, lon0: Double, x0: Double, y0: Double, lat1: Double, lon1: Double, x1: Double, y1: Double) {
  private val xPerLon = if (lon1 != lon0) (x1 - x0) / (lon1 - lon0) else 0.0
  private val xAt0 = x0 - xPerLon * lon0
  private val m0 = FlowDraw.mercatorY(lat0)
  private val m1 = FlowDraw.mercatorY(lat1)
  private val yPerM = if (m1 != m0) (y1 - y0) / (m1 - m0) else 0.0
  private val yAt0 = y0 - yPerM * m0

  fun x(lon: Double): Float = (xAt0 + xPerLon * lon).toFloat()

  fun y(lat: Double): Float = (yAt0 + yPerM * FlowDraw.mercatorY(lat)).toFloat()

  /** The lat/lon at a screen point, for the still streamlines' seeds. */
  fun lon(x: Double): Double = if (xPerLon != 0.0) (x - xAt0) / xPerLon else 0.0

  fun lat(y: Double): Double {
    if (yPerM == 0.0) return 0.0
    val m = (y - yAt0) / yPerM
    return Math.toDegrees(kotlin.math.atan(kotlin.math.sinh(m)))
  }
}
