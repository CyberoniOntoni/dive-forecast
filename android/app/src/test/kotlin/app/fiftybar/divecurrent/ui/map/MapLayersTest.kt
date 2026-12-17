package app.fiftybar.divecurrent.ui.map

import app.fiftybar.divecurrent.domain.AtlasOverlay
import org.junit.Assert.assertEquals
import org.junit.Test

/** The map key's credits, and the Atlas drawing zooms in MapLibre's terms. */
class MapLayersTest {
  @Test
  fun `credits follow what the map shows, data credit last`() {
    val satellite = MapLayers(base = BaseMap.Satellite, overlays = emptySet())
    assertEquals(listOf(SATELLITE_CREDIT, DATA_CREDIT), satellite.credits())
    // Our Sentinel-2 imagery is only under the satellite base.
    assertEquals(listOf(SATELLITE_CREDIT, SENTINEL2_CREDIT, DATA_CREDIT), satellite.credits(imagery = true))
    val street = MapLayers(base = BaseMap.Street, overlays = setOf(MapOverlay.Seamarks, MapOverlay.ReefZones, MapOverlay.BottomTypes))
    assertEquals(listOf(STREET_CREDIT, SEAMARKS_CREDIT, AtlasOverlay.CREDIT, DATA_CREDIT), street.credits(imagery = true))
    assertEquals(listOf(DATA_CREDIT), MapLayers(base = BaseMap.None, overlays = emptySet()).credits())
    // Island names from OpenStreetMap, credited while they show (on by default), and only once the file has some: the
    // atoll names alone are the catalog's.
    val islands = MapLayers(overlays = setOf(MapOverlay.IslandNames))
    assertEquals(listOf(SATELLITE_CREDIT, DATA_CREDIT), islands.credits())
    assertEquals(listOf(SATELLITE_CREDIT, DATA_CREDIT, PLACE_NAMES_CREDIT), islands.credits(namesLoaded = true))
    assertEquals(listOf(SATELLITE_CREDIT, DATA_CREDIT), MapLayers(overlays = setOf(MapOverlay.AtollNames)).credits(namesLoaded = true))
    assertEquals(true, MapLayers().atollNames && MapLayers().islandNames)
  }

  @Test
  fun `Atlas overlays start one MapLibre zoom below the web's Leaflet zoom`() {
    // Web (Leaflet): reef outline 10, reef zones 11, bottom types 12.
    assertEquals(9.0, AtlasOverlay.ReefOutline.minZoom, 0.0)
    assertEquals(10.0, AtlasOverlay.ReefZones.minZoom, 0.0)
    assertEquals(11.0, AtlasOverlay.BottomTypes.minZoom, 0.0)
  }
}
