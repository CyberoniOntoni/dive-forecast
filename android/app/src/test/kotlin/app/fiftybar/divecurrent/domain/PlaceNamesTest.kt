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
    assertEquals("North Male Atoll", atoll.text)
    assertEquals(10.0, PlaceNames.atollsUntil, 0.0)
  }

  @Test
  fun `island names show from their own zoom, biggest ranked first`() {
    val islands = PlaceNames.labels(file).filterNot { it.atoll }.associateBy { it.text }
    assertEquals(10.0, islands.getValue("Malé").minZoom, 0.0)
    assertEquals(12.0, islands.getValue("Sandbank").minZoom, 0.0)
    // Never before island names start, whatever the file says.
    assertEquals(10.0, islands.getValue("Odd").minZoom, 0.0)
    assertTrue(islands.getValue("Malé").rank < islands.getValue("Sandbank").rank)
    assertEquals(listOf(10.0, 11.0, 12.0), PlaceNames.islandZooms)
  }

  @Test
  fun `long atoll names split on two lines as on the web, island names never`() {
    // The web's labelLines cases (lib/place-names.test.ts).
    assertEquals(listOf("Thiladhunmathi and", "Miladhunmadulu"), PlaceNames.lines("Thiladhunmathi and Miladhunmadulu", atoll = true))
    assertEquals(listOf("Baa Atoll"), PlaceNames.lines("Baa Atoll", atoll = true))
    // 14 to 16 letters stay on one line (the map used to wrap these).
    assertEquals(listOf("North Ari Atoll"), PlaceNames.lines("North Ari Atoll", atoll = true))
    assertEquals(listOf("South Male Atoll"), PlaceNames.lines("South Male Atoll", atoll = true))
    assertEquals(listOf("Thiladhunmathi and Miladhunmadulu"), PlaceNames.lines("Thiladhunmathi and Miladhunmadulu", atoll = false))
    val long = PlaceNamesFile(atolls = listOf(AtollName("Thiladhunmathi and Miladhunmadulu", 6.3, 73.1)))
    assertEquals("Thiladhunmathi and\nMiladhunmadulu", PlaceNames.labels(long).single().text)
  }

  @Test
  fun `blank names are left out, bigger atolls ranked first`() {
    val atolls =
      ApiJson.decodeFromString(
        PlaceNamesFile.serializer(),
        """{"attribution":"test","atolls":[{"name":"Small","lat":4,"lon":73,"areaHa":10},{"name":"Big","lat":3,"lon":73,"areaHa":1000},{"name":" ","lat":3,"lon":73}],"islands":[{"name":"","lat":4,"lon":73}]}""",
      )
    val labels = PlaceNames.labels(atolls)
    assertEquals(listOf("Small", "Big"), labels.map { it.text })
    assertTrue(labels.single { it.text == "Big" }.rank < labels.single { it.text == "Small" }.rank)
  }
}
