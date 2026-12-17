package app.fiftybar.divecurrent.domain

import kotlinx.serialization.Serializable

/**
 * The map's two name layers, as the web's lib/place-names.ts: "Atoll names" zoomed out and "Island names" zoomed in,
 * each switched on or off on its own, from the static file public/overlays/place-names.json on the app's server
 * (npm run place-names).
 */
@Serializable
data class PlaceNamesFile(
  val attribution: String = "",
  val atolls: List<AtollName> = emptyList(),
  val islands: List<IslandName> = emptyList(),
)

/** [areaHa] is the atoll's size (0 when the file has none), so the bigger atoll's name wins where two collide. */
@Serializable data class AtollName(val name: String, val lat: Double, val lon: Double, val areaHa: Double = 0.0)

/** [minZoom] is the web map's (Leaflet) zoom from which the name shows; the app's is one less ([PlaceNames.mapZoom]). */
@Serializable
data class IslandName(val name: String, val lat: Double, val lon: Double, val areaHa: Double = 0.0, val minZoom: Int = PlaceNames.ISLAND_NAMES_FROM_ZOOM + 2)

/**
 * One name to draw: [text] is the name on its lines ([PlaceNames.lines]); [minZoom] is MapLibre's zoom it shows from
 * (an atoll's name shows until [PlaceNames.atollsUntil]); [rank] orders the bigger first.
 */
data class PlaceLabel(val text: String, val lat: Double, val lon: Double, val atoll: Boolean, val minZoom: Double, val rank: Double)

object PlaceNames {
  /** The web's ISLAND_NAMES_FROM_ZOOM: atoll names below this web zoom, island names from it. */
  const val ISLAND_NAMES_FROM_ZOOM = 11

  /** MapLibre's tiles are twice Leaflet's, so the same scale on screen is one zoom less (as AtlasOverlay.minZoom). */
  fun mapZoom(webZoom: Int): Double = webZoom - 1.0

  /** The zooms island names first show at (MapLibre's), one map layer each, biggest islands first. */
  val islandZooms: List<Double> = (ISLAND_NAMES_FROM_ZOOM..ISLAND_NAMES_FROM_ZOOM + 2).map(::mapZoom)

  /** The MapLibre zoom atoll names show until (not included): where island names start. */
  val atollsUntil: Double = mapZoom(ISLAND_NAMES_FROM_ZOOM)

  /**
   * How far a name may move off its point when a pin covers it, in ems of its 12 sp text: the web's LABEL_SHIFT_PX
   * (28 px, past a pin's half width and the gap names keep).
   */
  const val LABEL_SHIFT_EM = 28f / 12f

  /** The web's ONE_LINE_CHARS: atoll names longer than this are drawn on two lines; island names never are. */
  const val ONE_LINE_CHARS = 16

  /**
   * The lines a name is drawn on, as the web's labelLines: one, or for a long atoll name two, split at the space nearest
   * its middle ("Thiladhunmathi and" / "Miladhunmadulu"). The map draws the lines as given and never wraps a name itself.
   */
  fun lines(name: String, atoll: Boolean): List<String> {
    if (!atoll || name.length <= ONE_LINE_CHARS) return listOf(name)
    val middle = name.length / 2.0
    val split = name.indices.filter { name[it] == ' ' }.minByOrNull { kotlin.math.abs(it - middle) } ?: return listOf(name)
    return listOf(name.substring(0, split), name.substring(split + 1))
  }

  /**
   * Every name with the zoom it shows from: atoll names until island names start ([atollsUntil]), each island name
   * from its own zoom on (never before island names start, whatever the file says). The bigger name ranks first. Blank
   * names are left out, as on the web.
   */
  fun labels(file: PlaceNamesFile): List<PlaceLabel> {
    val atolls =
      file.atolls
        .filter { it.name.isNotBlank() }
        .map { PlaceLabel(lines(it.name, atoll = true).joinToString("\n"), it.lat, it.lon, atoll = true, minZoom = 0.0, rank = -it.areaHa) }
    val islands =
      file.islands
        .filter { it.name.isNotBlank() }
        .map {
          val from = mapZoom(it.minZoom.coerceIn(ISLAND_NAMES_FROM_ZOOM, ISLAND_NAMES_FROM_ZOOM + 2))
          PlaceLabel(it.name, it.lat, it.lon, atoll = false, minZoom = from, rank = -it.areaHa)
        }
    return atolls + islands
  }
}
