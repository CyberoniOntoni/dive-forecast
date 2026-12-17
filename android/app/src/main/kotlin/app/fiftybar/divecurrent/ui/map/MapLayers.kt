package app.fiftybar.divecurrent.ui.map

import android.content.Context
import app.fiftybar.divecurrent.domain.AtlasOverlay

/** The base maps, as the web map's (lib/map-layers.ts BASE_LAYERS). "None" is the map's own dark background. */
enum class BaseMap(val label: String) {
  Satellite("Satellite"),
  Street("Street map"),
  None("None"),
}

/**
 * The web map's overlays (lib/map-layers.ts OVERLAYS), in its menu order. The current flow, the coordinate grid and the
 * atoll and island names start on, over the satellite base (the web also starts seamarks on; on a phone they crowd the badges). [key] is the web's id and the
 * saved preference's name.
 */
enum class MapOverlay(val key: String, val label: String, val defaultOn: Boolean, val atlas: AtlasOverlay? = null) {
  Seamarks("seamarks", "Seamarks", false),
  Shelter("shelter", "Sheltered water", false),
  Flow("flow", "Current flow", true),
  Grid("grid", "Coordinate grid", true),
  AtollNames("atollNames", "Atoll names", true),
  IslandNames("islandNames", "Island names", true),
  ReefOutline("reefOutline", "Reef outline", false, AtlasOverlay.ReefOutline),
  ReefZones("reefZones", "Reef zones", false, AtlasOverlay.ReefZones),
  BottomTypes("bottomTypes", "Bottom types", false, AtlasOverlay.BottomTypes),
}

/** The menu heading over the Atlas overlays, which come last and together: the web's OVERLAY_GROUPS.reef. */
const val REEF_MAP_HEADING = "Reef map (Allen Coral Atlas)"

/** The map layers a diver can switch, as the web map's layer menu: one base, and overlays on or off each. */
data class MapLayers(
  val base: BaseMap = BaseMap.Satellite,
  val overlays: Set<MapOverlay> = MapOverlay.entries.filter { it.defaultOn }.toSet(),
) {
  val shelter: Boolean
    get() = MapOverlay.Shelter in overlays

  val grid: Boolean
    get() = MapOverlay.Grid in overlays

  val flow: Boolean
    get() = MapOverlay.Flow in overlays

  val atollNames: Boolean
    get() = MapOverlay.AtollNames in overlays

  val islandNames: Boolean
    get() = MapOverlay.IslandNames in overlays

  /** The Atlas overlays switched on. */
  val atlas: Set<AtlasOverlay>
    get() = overlays.mapNotNull { it.atlas }.toSet()

  /**
   * The map and data credits for what is on, as the web's attribution control lists them: the base, our Sentinel-2
   * imagery where saved atolls put it under the satellite base, seamarks, the Atlas, the forecast's own data, then the
   * island names while they show ([namesLoaded]: once the names file holds some; the atoll names are the catalog's own),
   * which the web adds last, once the file has loaded.
   */
  fun credits(imagery: Boolean = false, namesLoaded: Boolean = false): List<String> =
    listOfNotNull(
      when (base) {
        BaseMap.Satellite -> SATELLITE_CREDIT
        BaseMap.Street -> STREET_CREDIT
        BaseMap.None -> null
      },
      SENTINEL2_CREDIT.takeIf { imagery && base == BaseMap.Satellite },
      SEAMARKS_CREDIT.takeIf { MapOverlay.Seamarks in overlays },
      AtlasOverlay.CREDIT.takeIf { atlas.isNotEmpty() },
      DATA_CREDIT,
      PLACE_NAMES_CREDIT.takeIf { islandNames && namesLoaded },
    )

  fun toggled(overlay: MapOverlay): MapLayers = copy(overlays = if (overlay in overlays) overlays - overlay else overlays + overlay)
}

internal const val SATELLITE_CREDIT = "Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community"
internal const val STREET_CREDIT = "© OpenStreetMap contributors"
internal const val SEAMARKS_CREDIT = "© OpenSeaMap contributors"
/** The web's PLACE_NAMES_CREDIT (lib/place-names-layer.ts); the atoll names are the catalog's own. */
internal const val PLACE_NAMES_CREDIT = "Island names © OpenStreetMap contributors"
internal const val SENTINEL2_CREDIT = "Contains modified Copernicus Sentinel data 2023–2026"

/** The web's DATA_CREDIT_HTML (components/Attribution.tsx) as plain text. */
internal const val DATA_CREDIT = "Open-Meteo and Meteo-France SMOC and MFWAM. Atoll and island outlines © OpenStreetMap contributors"

/** The diver's last choice, kept between launches in shared prefs "map-layers", one boolean per overlay key. */
object MapLayersPrefs {
  private const val PREFS = "map-layers"

  /**
   * Bumped when the defaults change: a choice saved under older defaults is dropped once, so every diver starts from
   * the new ones (2: seamarks start off; 3: a one-off reset with the depth layers' removal, on the owner's ask, so divers who had
   * switched satellite, current flow or the grid off see them on again).
   */
  private const val DEFAULTS_VERSION = 3

  fun read(context: Context): MapLayers {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    if (prefs.getInt("defaults", 1) < DEFAULTS_VERSION) prefs.edit().clear().putInt("defaults", DEFAULTS_VERSION).apply()
    // The one "Place names" overlay before it split in two: its choice carries over to both, until each is picked.
    val names = if (prefs.contains(OLD_NAMES_KEY)) prefs.getBoolean(OLD_NAMES_KEY, true) else null
    return MapLayers(
      base = BaseMap.entries.firstOrNull { it.name == prefs.getString("base", null) } ?: BaseMap.Satellite,
      overlays = MapOverlay.entries.filter { prefs.getBoolean(it.key, it.namesDefault(names)) }.toSet(),
    )
  }

  fun write(context: Context, layers: MapLayers) {
    val editor =
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putInt("defaults", DEFAULTS_VERSION).putString("base", layers.base.name)
    MapOverlay.entries.forEach { editor.putBoolean(it.key, it in layers.overlays) }
    editor.remove(OLD_NAMES_KEY).apply()
  }

  private const val OLD_NAMES_KEY = "names"

  /** An overlay's default: for the two name layers, the old Place names choice where one was saved. */
  private fun MapOverlay.namesDefault(names: Boolean?): Boolean =
    if (names != null && (this == MapOverlay.AtollNames || this == MapOverlay.IslandNames)) names else defaultOn
}

/** The atoll picked on the map, kept between launches in shared prefs "map-atoll"; "" for all atolls. */
object MapAtollPrefs {
  private const val PREFS = "map-atoll"

  fun read(context: Context): String = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("atoll", null) ?: ""

  fun write(context: Context, atollId: String) {
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("atoll", atollId).apply()
  }
}
