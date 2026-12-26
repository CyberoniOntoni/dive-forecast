package app.fiftybar.divecurrent.domain

import app.fiftybar.divecurrent.data.api.ApiForecast
import app.fiftybar.divecurrent.data.api.ApiHour
import app.fiftybar.divecurrent.data.api.ApiNowcastWeek
import java.time.ZoneOffset

/** Whole hours between Maldives wall times, "YYYY-MM-DDTHH:00" (the web's lib/nowcast-week.ts). */
object WallHours {
  fun plus(wall: String, hours: Int): String =
    MaldivesTime.parse(wall)?.let { MaldivesTime.nowHour(it.plusHours(hours.toLong()).toInstant(MaldivesTime.OFFSET).toEpochMilli()) } ?: wall

  /** The wall time as a count of whole hours; null when it does not parse. */
  fun of(wall: String): Int? = MaldivesTime.parse(wall)?.let { Math.floorDiv(it.toEpochSecond(ZoneOffset.UTC), 3600L).toInt() }

  /** How many hours after [from] the wall time [to] is; null when either does not parse. */
  fun between(from: String, to: String): Int? {
    return (of(to) ?: return null) - (of(from) ?: return null)
  }
}

/** Every site's hours for the map's time picker, read once from GET /api/v1/nowcast/week. */
class MapWeek private constructor(private val sites: Map<String, SiteWeek>) {
  private class SiteWeek(val from: Int, val stale: Boolean, val fetchedAt: Long?, val looks: List<Glance?>, val hours: List<Int>)

  /** How the site reads at [hour] ([WallHours.of]); null when it has no forecast then. */
  fun glance(siteId: String, hour: Int?): Glance? {
    val site = sites[siteId] ?: return null
    return site.hours.getOrNull((hour ?: return null) - site.from)?.let(site.looks::getOrNull)
  }

  fun glance(siteId: String, wall: String): Glance? = glance(siteId, WallHours.of(wall))

  /** Whether the week reaches [hour] at the site, with an arrow or with word that there is none. */
  fun covers(siteId: String, hour: Int?): Boolean = sites[siteId]?.let { hour != null && hour - it.from in it.hours.indices } == true

  /** When the site's ocean data was fetched, Unix ms: which of two weeks is the newer. */
  fun fetchedAt(siteId: String): Long? = sites[siteId]?.fetchedAt

  fun stale(siteId: String): Boolean = sites[siteId]?.stale == true

  /** The hours from the start of [today] ("YYYY-MM-DD") to the last one any site has; 0 or less when all are past. */
  fun length(today: String): Int = WallHours.of("${today}T00:00")?.let { start -> sites.values.maxOfOrNull { it.from + it.hours.size - start } } ?: 0

  companion object {
    fun of(body: ApiNowcastWeek): MapWeek =
      MapWeek(
        body.sites
          .mapNotNull { site ->
            val wall = site.from ?: return@mapNotNull null
            val from = WallHours.of(wall) ?: return@mapNotNull null
            val looks = site.looks.map { glance(ApiHour(wall, it.direction, it.strength, it.confidence, glance = it.glance)) }
            site.siteId to SiteWeek(from, site.stale, site.fetchedAt, looks, site.hours)
          }
          .toMap()
      )

    /** [length] for the saved atolls' own weeks, which stand in when the map's week never reached this phone. */
    fun savedLength(saved: Collection<ApiForecast>, today: String): Int =
      saved.mapNotNull { week -> week.hours.lastOrNull()?.let { WallHours.between("${today}T00:00", it.time) } }.maxOfOrNull { it + 1 } ?: 0
  }
}

/**
 * The hour the map and the list show, and what the picker offers: hours are counted from the start of today, so a day
 * is 24 of them. As the web's components/MapTimePicker.tsx.
 */
data class MapTime(
  /** The picked wall hour; null while the map shows now. */
  val shown: String? = null,
  /** The hour the map shows as now: the current nowcast's, else the nearest to the clock (just before midnight, tomorrow's first). */
  val now: String = MaldivesTime.nearestHour(),
  /** The Maldives date, "YYYY-MM-DD". */
  val today: String = MaldivesTime.nowWall().take(10),
  /** How many hours there are to pick from; 0 until the week has loaded. */
  val length: Int = 0,
  val open: Boolean = false,
  /** The week was asked for and did not come: no hours to pick from, or only the saved atolls' ([partial]). */
  val failed: Boolean = false,
  /** The hours come from the saved atolls' own weeks: every other site's are not on this phone. */
  val partial: Boolean = false,
  /** A newer week is on its way. */
  val updating: Boolean = false,
) {
  private val start = "${today}T00:00"

  private fun indexOf(wall: String) = WallHours.between(start, wall) ?: 0

  val selected: Int
    get() = indexOf(shown ?: now).coerceIn(0, (length - 1).coerceAtLeast(0))

  val day: Int
    get() = selected / DAY

  val days: Int
    get() = (length + DAY - 1) / DAY

  /** The hours of the day on the slider. */
  val span: IntRange
    get() = day * DAY until minOf((day + 1) * DAY, length)

  fun hourAt(index: Int): String = WallHours.plus(start, index)

  /** Today opens on now (its last hour once now is tomorrow's); another day keeps the hour of day, so mornings compare. */
  fun onDay(next: Int): String =
    hourAt(if (next == 0) indexOf(now).coerceIn(0, DAY - 1) else minOf(next * DAY + selected % DAY, length - 1))

  /** "Today", then "Sun". */
  fun dayName(day: Int): String = if (day == 0) "Today" else MaldivesTime.dayLabel(hourAt(day * DAY)).take(3)

  /** "27" */
  fun dayOfMonth(day: Int): String = MaldivesTime.parse(hourAt(day * DAY))?.dayOfMonth?.toString() ?: ""

  /** "Today, 18:00", "Tomorrow, 08:00", then "Mon 28 Dec, 08:00". */
  fun label(wall: String): String =
    when (Math.floorDiv(indexOf(wall), DAY)) {
      0 -> "Today, ${MaldivesTime.clock(wall)}"
      1 -> "Tomorrow, ${MaldivesTime.clock(wall)}"
      else -> MaldivesTime.label(wall)
    }

  companion object {
    const val DAY = 24

    /**
     * The picker at [nowMs] with [picked] kept only while it means something: not once now has caught up with it, its
     * day has passed, or the forecast week ends before it. A week that ended before now offers nothing. [now] is the
     * hour of the map on screen, which from half past is not the clock's nearest: the map is fetched again on the hour.
     */
    fun at(
      nowMs: Long,
      picked: String?,
      weekLength: Int,
      open: Boolean,
      asked: Boolean,
      now: String = MaldivesTime.nearestHour(nowMs),
      partial: Boolean = false,
      updating: Boolean = false,
    ): MapTime {
      val today = MaldivesTime.nowWall(nowMs).take(10)
      val base = MapTime(now = now, today = today)
      val length = if (weekLength > base.indexOf(now)) weekLength else 0
      val kept = picked?.takeIf { it != now && it.take(10) >= today && base.indexOf(it) < length }
      return base.copy(shown = kept, length = length, open = open, failed = asked && !updating && (partial || length == 0), partial = partial && length > 0, updating = updating)
    }
  }
}
