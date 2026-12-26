package app.fiftybar.divecurrent.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The web's lib/site-search.ts rules. */
class SiteSearchTest {
  @Test
  fun `every word starts a word of the name or atoll, accents and dashes ignored`() {
    assertTrue(SiteSearch.matches("Fesdu Wreck", "North Ari", "fesdu-wreck"))
    assertTrue(SiteSearch.matches("Kandooma Thila", "South Malé", "male kand"))
    assertTrue(SiteSearch.matches("Kandooma Thila", "South Malé", ""))
    assertFalse(SiteSearch.matches("Kandooma Thila", "South Malé", "ooma"))
  }

  @Test
  fun `atolls with sites, counted and sorted by name`() {
    val choices = SiteSearch.atollChoices(listOf("nm" to "North Malé", "ari" to "Ari", "nm" to "North Malé", "x" to null))
    assertEquals(listOf(SiteSearch.AtollChoice("ari", "Ari", 1), SiteSearch.AtollChoice("nm", "North Malé", 2)), choices)
  }

  @Test
  fun `an empty list says what emptied it`() {
    fun line(matching: Int, searched: Boolean, inAtoll: Boolean, strength: String?, total: Int = 346) =
      SiteSearch.emptyLine(total, matching, shown = 0, searched, inAtoll, strength)
    assertEquals("No site or atoll by that name.", line(0, searched = true, inAtoll = false, strength = null))
    // A search that finds nothing is the cause, whatever strength is picked.
    assertEquals("No site or atoll by that name.", line(0, searched = true, inAtoll = false, strength = "strong"))
    assertTrue(line(0, searched = true, inAtoll = true, strength = null)!!.contains("in this atoll"))
    assertTrue(line(4, searched = false, inAtoll = true, strength = "very strong")!!.startsWith("No site in this atoll runs very strong now."))
    assertTrue(line(346, searched = false, inAtoll = false, strength = "strong")!!.startsWith("No site runs strong now."))
    assertTrue(SiteSearch.emptyLine(346, 346, shown = 0, searched = false, inAtoll = false, strengthWord = "strong", at = "at this hour")!!.startsWith("No site runs strong at this hour."))
    // Still loading, or sites listed: nothing to explain.
    assertNull(line(0, searched = true, inAtoll = false, strength = null, total = 0))
    assertNull(SiteSearch.emptyLine(346, 4, 4, searched = true, inAtoll = false, strengthWord = null))
  }
}
