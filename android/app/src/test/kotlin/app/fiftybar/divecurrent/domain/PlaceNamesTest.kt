package app.fiftybar.divecurrent.domain

import app.fiftybar.divecurrent.data.api.ApiJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The web's lib/place-names.test.ts zoom steps, in MapLibre's zooms. */
class PlaceNamesTest {
  private val file =
    ApiJson.decodeFromString(
      PlaceNamesFile.serializer(),
      """
      {"attribution":"test","atolls":[{"name":"North Male Atoll","lat":4.43,"lon":73.5}],
       "islands":[{"name":"Malé","lat":4.175,"lon":73.51,"areaHa":194,"minZoom":11},
                  {"name":"Sandbank","lat":4.2,"lon":73.4,"areaHa":2,"minZoom":13},
                  {"name":"Odd","lat":4.3,"lon":73.4,"areaHa":1,"minZoom":3}]}
      """,
    )

  @Test
  fun `atoll names show until island names start, one zoom below the web's`() {
    val atoll = PlaceNames.labels(file).single { it.atoll }
    assertEquals("North Male Atoll", atoll.name)
    assertEquals(10.0, atoll.maxZoom, 0.0)
  }

  @Test
  fun `island names show from their own zoom, biggest ranked first`() {
    val islands = PlaceNames.labels(file).filterNot { it.atoll }.associateBy { it.name }
    assertEquals(10.0, islands.getValue("Malé").minZoom, 0.0)
    assertEquals(12.0, islands.getValue("Sandbank").minZoom, 0.0)
    // Never before island names start, whatever the file says.
    assertEquals(10.0, islands.getValue("Odd").minZoom, 0.0)
    assertTrue(islands.getValue("Malé").rank < islands.getValue("Sandbank").rank)
    assertEquals(listOf(10.0, 11.0, 12.0), PlaceNames.islandZooms)
  }

  @Test
  fun `atoll names stay at every zoom while the file has no island names, bigger atolls ranked first`() {
    val atollsOnly =
      ApiJson.decodeFromString(
        PlaceNamesFile.serializer(),
        """{"attribution":"test","atolls":[{"name":"Small","lat":4,"lon":73,"areaHa":10},{"name":"Big","lat":3,"lon":73,"areaHa":1000}],"islands":[]}""",
      )
    val labels = PlaceNames.labels(atollsOnly)
    assertEquals(PlaceNames.MAX_ZOOM, PlaceNames.atollsUntil(labels), 0.0)
    assertTrue(labels.all { it.maxZoom == PlaceNames.MAX_ZOOM })
    assertTrue(labels.single { it.name == "Big" }.rank < labels.single { it.name == "Small" }.rank)
    assertEquals(10.0, PlaceNames.atollsUntil(PlaceNames.labels(file)), 0.0)
  }
}
