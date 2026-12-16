package app.fiftybar.divecurrent.domain

import kotlinx.serialization.Serializable

/**
 * The map's "Place names" overlay, as the web's lib/place-names.ts: atoll names zoomed out, island names zoomed in,
 * from the static file public/overlays/place-names.json on the app's server (npm run place-names).
 */
@Serializable
data class PlaceNamesFile(
  val attribution: String = "",
  val atolls: List<AtollName> = emptyList(),
  val islands: List<IslandName> = emptyList(),
)

@Serializable data class AtollName(val name: String, val lat: Double, val lon: Double)

/** [minZoom] is the web map's (Leaflet) zoom from which the name shows; the app's is one less ([PlaceNames.mapZoom]). */
@Serializable
data class IslandName(val name: String, val lat: Double, val lon: Double, val areaHa: Double = 0.0, val minZoom: Int = PlaceNames.ISLAND_NAMES_FROM_ZOOM + 2)

/** One name to draw: [minZoom] and [maxZoom] are MapLibre's ([maxZoom] not included); [rank] orders the bigger first. */
data class PlaceLabel(val name: String, val lat: Double, val lon: Double, val atoll: Boolean, val minZoom: Double, val maxZoom: Double, val rank: Double)

object PlaceNames {
  /** The web's ISLAND_NAMES_FROM_ZOOM: atoll names below this web zoom, island names from it. */
  const val ISLAND_NAMES_FROM_ZOOM = 11

  /** MapLibre's tiles are twice Leaflet's, so the same scale on screen is one zoom less (as AtlasOverlay.minZoom). */
  fun mapZoom(webZoom: Int): Double = webZoom - 1.0

  /** The zooms island names first show at (MapLibre's), one map layer each, biggest islands first. */
  val islandZooms: List<Double> = (ISLAND_NAMES_FROM_ZOOM..ISLAND_NAMES_FROM_ZOOM + 2).map(::mapZoom)

  /**
   * Every name with the zooms it shows between: atoll names up to where island names start, each island name from its
   * own zoom on (never before island names start, whatever the file says).
   */
  fun labels(file: PlaceNamesFile): List<PlaceLabel> {
    val islandsFrom = mapZoom(ISLAND_NAMES_FROM_ZOOM)
    val atolls = file.atolls.filter { it.name.isNotBlank() }.map { PlaceLabel(it.name, it.lat, it.lon, atoll = true, minZoom = 0.0, maxZoom = islandsFrom, rank = 0.0) }
    val islands =
      file.islands
        .filter { it.name.isNotBlank() }
        .map {
          val from = mapZoom(it.minZoom.coerceIn(ISLAND_NAMES_FROM_ZOOM, ISLAND_NAMES_FROM_ZOOM + 2))
          PlaceLabel(it.name, it.lat, it.lon, atoll = false, minZoom = from, maxZoom = 24.0, rank = -it.areaHa)
        }
    return atolls + islands
  }
}
