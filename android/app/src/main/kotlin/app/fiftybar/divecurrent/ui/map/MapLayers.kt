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
 * The web map's overlays (lib/map-layers.ts OVERLAYS), in its menu order. The current flow and the coordinate grid start
 * on, over the satellite base (the web also starts seamarks on; on a phone they crowd the badges). [key] is the web's id and the
 * saved preference's name.
 */
enum class MapOverlay(val key: String, val label: String, val defaultOn: Boolean, val atlas: AtlasOverlay? = null) {
  Seamarks("seamarks", "Seamarks", false),
  ReefOutline("reefOutline", "Reef outline", false, AtlasOverlay.ReefOutline),
  ReefZones("reefZones", "Reef zones", false, AtlasOverlay.ReefZones),
  BottomTypes("bottomTypes", "Bottom types", false, AtlasOverlay.BottomTypes),
  DepthShading("depthShading", "Depth shading", false),
  SonarDepths("sonarDepths", "Sonar depths", false),
  DepthContours("depthContours", "Depth contours", false),
  Shelter("shelter", "Sheltered water", false),
  Flow("flow", "Current flow", true),
  Grid("grid", "Coordinate grid", true),
}

/** Overlays drawn as colour fills or labels that clash with satellite imagery (lib/map-layers.ts NEEDS_STREET_BASE). */
private val NEEDS_STREET_BASE = setOf(MapOverlay.DepthShading, MapOverlay.DepthContours)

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

  /** The Atlas overlays switched on. */
  val atlas: Set<AtlasOverlay>
    get() = overlays.mapNotNull { it.atlas }.toSet()

  /**
   * The base to show, as the web's readableBase: depth shading or contours over satellite move to the street map,
   * since they read badly over imagery. The choice itself stays satellite; None stays none.
   */
  val shownBase: BaseMap
    get() = if (base == BaseMap.Satellite && overlays.any { it in NEEDS_STREET_BASE }) BaseMap.Street else base

  fun toggled(overlay: MapOverlay): MapLayers = copy(overlays = if (overlay in overlays) overlays - overlay else overlays + overlay)
}

/** The diver's last choice, kept between launches in shared prefs "map-layers", one boolean per overlay key. */
object MapLayersPrefs {
  private const val PREFS = "map-layers"

  /**
   * Bumped when the defaults change: a choice saved under older defaults is dropped once, so every diver starts from
   * the new ones (2: seamarks start off).
   */
  private const val DEFAULTS_VERSION = 2

  fun read(context: Context): MapLayers {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    if (prefs.getInt("defaults", 1) < DEFAULTS_VERSION) prefs.edit().clear().putInt("defaults", DEFAULTS_VERSION).apply()
    return MapLayers(
      base = BaseMap.entries.firstOrNull { it.name == prefs.getString("base", null) } ?: BaseMap.Satellite,
      overlays = MapOverlay.entries.filter { prefs.getBoolean(it.key, it.defaultOn) }.toSet(),
    )
  }

  fun write(context: Context, layers: MapLayers) {
    val editor =
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putInt("defaults", DEFAULTS_VERSION).putString("base", layers.base.name)
    MapOverlay.entries.forEach { editor.putBoolean(it.key, it in layers.overlays) }
    editor.apply()
  }
}

/** The atoll picked on the map, kept between launches in shared prefs "map-atoll"; "" for all atolls. */
object MapAtollPrefs {
  private const val PREFS = "map-atoll"

  fun read(context: Context): String = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("atoll", null) ?: ""

  fun write(context: Context, atollId: String) {
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("atoll", atollId).apply()
  }
}
