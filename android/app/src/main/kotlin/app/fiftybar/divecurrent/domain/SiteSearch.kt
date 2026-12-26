package app.fiftybar.divecurrent.domain

import java.text.Normalizer

/** The web site list's search and atoll filter (lib/site-search.ts). */
object SiteSearch {
  // Built once: the map matches every site again at each hour the time slider passes.
  private val ACCENTS = Regex("[\\u0300-\\u036f]")
  private val SEPARATORS = Regex("[^a-z0-9]+")

  /** Lower case, accents dropped, and anything but letters and digits as single spaces: "Fesdu Wreck" ≈ "fesdu-wreck". */
  fun normalize(value: String): String =
    Normalizer.normalize(value, Normalizer.Form.NFD)
      .replace(ACCENTS, "")
      .lowercase()
      .replace(SEPARATORS, " ")
      .trim()

  /** Every word of the query starts a word in the site's name or its atoll's name, in any order. */
  fun matches(name: String, atollName: String?, query: String): Boolean {
    if (query.isBlank()) return true
    val words = normalize(query).split(" ").filter { it.isNotEmpty() }
    if (words.isEmpty()) return true
    val haystack = " ${normalize(name)} ${normalize(atollName ?: "")} "
    return words.all { haystack.contains(" $it") }
  }

  /**
   * Why the site list is empty, and what brings the sites back: the search, the atoll or the strength picked. Null
   * when it is not. [matching] counts the sites passing the search and the atoll, [shown] those passing the strength
   * ([strengthWord], "very strong") too, at the hour shown ([at]).
   */
  fun emptyLine(total: Int, matching: Int, shown: Int, searched: Boolean, inAtoll: Boolean, strengthWord: String?, at: String = "now"): String? =
    when {
      total == 0 || shown > 0 -> null
      matching == 0 && searched && inAtoll -> "No site by that name in this atoll. Change the search, or pick all atolls."
      matching == 0 && searched -> "No site or atoll by that name."
      matching == 0 -> "No sites in this atoll yet."
      searched -> "No site matching your search runs $strengthWord $at. Tap the count again to show them all."
      inAtoll -> "No site in this atoll runs $strengthWord $at. Tap the count again to show them all."
      else -> "No site runs $strengthWord $at. Tap the count again to show them all."
    }

  /** An atoll in the picker: "North Malé (23)". */
  data class AtollChoice(val id: String, val name: String, val count: Int)

  /** The atolls that have sites, by name (lib/site-search.ts atollChoices). */
  fun atollChoices(sites: List<Pair<String, String?>>): List<AtollChoice> =
    sites
      .filter { it.second != null }
      .groupBy { it.first }
      .map { (id, list) -> AtollChoice(id, list.first().second!!, list.size) }
      .sortedBy { normalize(it.name) }
}
