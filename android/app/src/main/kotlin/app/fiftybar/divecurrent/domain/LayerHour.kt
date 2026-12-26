package app.fiftybar.divecurrent.domain

/**
 * The hour a map layer with an hour picker of its own shows. It follows the map's hour ([map], null for now) until the
 * diver steps it, and goes back to the map's when that changes. Now moves on with the clock. The web's
 * lib/layer-hour.ts: change both together.
 */
data class LayerHour(val map: String? = null, val now: String? = null, private val own: String? = null, private val ownNow: Boolean = false) {
  /** The wall hour to show; null before the map has said what now is. */
  val shown: String?
    get() = if (ownNow) now else own ?: map ?: now

  val isNow: Boolean
    get() = shown == now

  /** The map's hour or the clock moved on. A stepped hour that the clock has reached is now from then on. */
  fun follow(nextMap: String?, nextNow: String): LayerHour {
    // The map's hour going because the clock reached it is no pick: a stepped hour stays.
    val passed = nextMap == null && map != null && now != null && map > now && map <= nextNow
    if (nextMap != map && !passed) return LayerHour(nextMap, nextNow)
    val reached = own != null && own <= nextNow && (now == null || own > now)
    return copy(map = nextMap, now = nextNow, own = own.takeUnless { reached }, ownNow = ownNow || reached)
  }

  /** The layer's own step to an hour. */
  fun step(hour: String): LayerHour = if (hour == now) toNow() else copy(own = hour, ownNow = false)

  fun toNow(): LayerHour = copy(own = null, ownNow = true)

  /** The map's hour again, as when the layer is switched on. */
  fun reset(): LayerHour = LayerHour(map, now)
}
