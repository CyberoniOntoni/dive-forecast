package app.fiftybar.divecurrent.ui.map

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.fiftybar.divecurrent.data.DataRepository
import app.fiftybar.divecurrent.data.Loaded
import app.fiftybar.divecurrent.data.OfflineAreas
import app.fiftybar.divecurrent.data.api.ApiForecast
import app.fiftybar.divecurrent.domain.OfflineArea
import app.fiftybar.divecurrent.data.api.ApiException
import app.fiftybar.divecurrent.data.api.ApiNowcast
import app.fiftybar.divecurrent.data.api.ApiNowcastWeek
import app.fiftybar.divecurrent.data.api.ApiSite
import app.fiftybar.divecurrent.data.api.ApiSites
import app.fiftybar.divecurrent.domain.AppClock
import app.fiftybar.divecurrent.domain.Glance
import app.fiftybar.divecurrent.domain.MaldivesTime
import app.fiftybar.divecurrent.domain.MapTime
import app.fiftybar.divecurrent.domain.MapWeek
import app.fiftybar.divecurrent.domain.glance
import app.fiftybar.divecurrent.domain.WallHours
import app.fiftybar.divecurrent.domain.glanceRank
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.abs

/**
 * One pin and list row: the site and how the hour shown reads, now or a picked one. [fromSaved] is set when the hour comes from the
 * week on this phone, the picker's or the saved atoll's (no current map from the server), not from the nowcast.
 * [fromWeek] is set when it comes from the picker's week.
 */
data class SiteRow(val site: ApiSite, val glance: Glance?, val stale: Boolean, val fromSaved: Boolean = false, val fromWeek: Boolean = false)

data class MapUiState(
  val rows: List<SiteRow> = emptyList(),
  /** The Maldives wall time the nowcast was picked for. */
  val maldivesWall: String? = null,
  /** When the phone received the nowcast, Unix ms. */
  val savedAt: Long? = null,
  val loading: Boolean = true,
  /** Set when the last refresh failed; the rows may still be the phone's copy. */
  val error: String? = null,
  val fromCache: Boolean = false,
  /**
   * The saved nowcast is for an earlier Maldives hour than now (offline, or the app left open), so its arrows are
   * not shown: they would read as the current hour. Set with the wall time it was for.
   */
  val outdatedWall: String? = null,
  /** How many rows draw this hour from a week on this phone, because the server's map for it is missing or old. */
  val savedRows: Int = 0,
  /** Some rows come from the time picker's week, so its age is theirs. */
  val weekInUse: Boolean = false,
  /** The hour the rows are for, and what the time picker offers. */
  val time: MapTime = MapTime(),
  /** When the phone received the week a picked hour comes from, Unix ms. */
  val weekSavedAt: Long? = null,
  /** That week is the phone's copy: the last try for a new one failed. */
  val weekOffline: Boolean = false,
)

class MapViewModel(
  private val repository: DataRepository,
  private val offline: OfflineAreas? = null,
  /** Where the week's large body is read. */
  private val decodeOn: CoroutineDispatcher = Dispatchers.Default,
  private val clock: () -> Long = AppClock::now,
) : ViewModel() {
  private val _state = MutableStateFlow(MapUiState())
  val state: StateFlow<MapUiState> = _state.asStateFlow()

  /** The last site list and nowcast shown, so the rows can be built again when the saved weeks change. */
  private var lastSites: ApiSites? = null
  private var lastNowcast: ApiNowcast? = null

  /** The saved atolls' weeks, by site id. */
  private var saved: Map<String, ApiForecast> = emptyMap()

  /** Every site's week for the time picker; null until the picker is first opened. */
  private var week: MapWeek? = null
  private var picked: String? = null
  private var pickerOpen = false
  private var weekLoad: Job? = null
  /** Another week is wanted once the one on the way is in: it was asked for before the map's newest data. */
  private var weekAgain = false
  /** How many times the map's own data came from the server, and how many the week in hand was asked for after. */
  private var mapLoads = 0
  private var weekAfter = -1

  init {
    viewModelScope.launch {
      val sites = repository.cachedSites()
      val nowcast = repository.cachedNowcast()
      if (sites != null) {
        lastSites = sites.value
        lastNowcast = nowcast?.value
        _state.update {
          withRows(it, sites.value, nowcast?.value).copy(
            savedAt = nowcast?.savedAt,
            maldivesWall = nowcast?.value?.maldivesWall,
            outdatedWall = outdated(nowcast?.value, clock()),
          )
        }
      }
      refresh()
    }
    // A site added on this phone shows on the map at once.
    viewModelScope.launch { repository.sitesChanged.drop(1).collect { refresh() } }
    // An atoll saved, saved again or removed: its weeks fill the hours the server's map lacks.
    if (offline != null) {
      viewModelScope.launch {
        offline.areas.collect {
          saved = offline.savedForecasts()
          showRows()
        }
      }
    }
  }

  private fun withRows(current: MapUiState, sites: ApiSites, nowcast: ApiNowcast?, nowMs: Long = clock()): MapUiState {
    val timed = withTime(current, nowcast, nowMs)
    val whole = usableWeek(timed.time.today, timed.time.now)
    val shown = timed.time.shown
    // A week from the server as new as the map is its word on every site; an older one gives way to a saved atoll's newer.
    val fresh = whole != null && !current.weekOffline && weekAfter == mapLoads && nowcast != null && outdated(nowcast, nowMs) == null
    val own = if (fresh) emptyMap() else saved
    val rows = if (shown != null) rowsAt(sites, whole, own, shown) else rows(sites, nowcast, own, nowMs, whole)
    return timed.copy(rows = rows, savedRows = rows.count { it.fromSaved }, weekInUse = rows.any { it.fromWeek })
  }

  /** The week while it still has hours past [now]; an older copy gives way to the saved atolls' weeks. */
  private fun usableWeek(today: String, now: String): MapWeek? = week?.takeIf { it.length(today) > (WallHours.between("${today}T00:00", now) ?: 0) }

  /** The picker is open or an hour is picked: the map needs the week. */
  private val weekWanted: Boolean
    get() = pickerOpen || picked != null

  private fun withTime(current: MapUiState, nowcast: ApiNowcast?, nowMs: Long): MapUiState {
    val today = MaldivesTime.nowWall(nowMs).take(10)
    // The hour the rows for now are for, so the row, the thumb and the arrows agree.
    val now = nowcast?.takeIf { outdated(it, nowMs) == null }?.maldivesWall?.let(MaldivesTime::nearestHourOf) ?: MaldivesTime.nearestHour(nowMs)
    val whole = usableWeek(today, now)
    val length = whole?.length(today) ?: MapWeek.savedLength(saved.values, today)
    val time = MapTime.at(nowMs, picked, length, pickerOpen, asked = weekWanted, now = now, partial = whole == null, updating = weekLoad?.isActive == true || (weekWanted && current.loading))
    // An hour that no longer means anything (passed, or past the week's end) is let go, not brought back later.
    picked = time.shown
    return current.copy(time = time)
  }

  private fun showRows(nowMs: Long = clock()) {
    val sites = lastSites
    _state.update { if (sites == null) withTime(it, lastNowcast, nowMs) else withRows(it, sites, lastNowcast, nowMs) }
  }

  /** Shows a picked hour, "YYYY-MM-DDTHH:00", on the map and the list; null (or the hour that is now) goes back to now. */
  fun pickHour(hour: String?) {
    if (hour == picked) return
    picked = hour
    showRows()
  }

  /**
   * The week is asked for when the picker is first opened (most visits only look at now), and again on opening once
   * the map's own data is newer: a new hour, or a site just added.
   */
  fun openPicker(open: Boolean) {
    pickerOpen = open
    if (open && (week == null || _state.value.weekOffline || _state.value.time.length == 0 || weekAfter != mapLoads)) loadWeek()
    showRows()
  }

  fun retryWeek() = loadWeek()

  /** One at a time: asked for while one is on the way, nothing more is, unless the map's data came in since ([weekAgain]). */
  private fun loadWeek() {
    if (weekLoad?.isActive == true) return
    weekLoad =
      viewModelScope.launch {
        // The phone's copy meanwhile: on a boat's signal the answer can take half a minute.
        if (week == null) withContext(decodeOn) { repository.cachedNowcastWeek()?.let(::readWeek) }?.let(::keepWeek)
        var loaded: Pair<Loaded<ApiNowcastWeek>, MapWeek>?
        do {
          weekAgain = false
          val after = mapLoads
          loaded =
            try {
              withContext(decodeOn) { readWeek(repository.nowcastWeek()) }
            } catch (_: ApiException) {
              null
            }
          if (loaded?.first?.fromCache == false) weekAfter = after
          if (weekAgain && loaded != null) keepWeek(loaded)
        } while (weekAgain)
        weekLoad = null
        if (loaded != null) keepWeek(loaded) else showRows()
      }
    // Whoever asked, the picker says a newer week is on its way.
    showRows()
  }

  private fun readWeek(loaded: Loaded<ApiNowcastWeek>) = loaded to MapWeek.of(loaded.value)

  private fun keepWeek(read: Pair<Loaded<ApiNowcastWeek>, MapWeek>) {
    val (loaded, next) = read
    week = next
    _state.update { it.copy(weekSavedAt = loaded.savedAt, weekOffline = loaded.fromCache) }
    showRows()
  }

  /**
   * On coming back to the map, and once a minute while it shows (MapScreen): fetch again once the Maldives hour has
   * moved past the one shown. Until the new map comes, the old hour's arrows go (rows() hides an outdated nowcast) and
   * [MapUiState.outdatedWall] says so, so last hour's water never reads as now's. [whileShown] (the once-a-minute
   * check), after a failed load, tries again only every [RETRY_AFTER_ERROR_MS]: offline it would fail every minute,
   * and the network-back retry ([onNetworkBack]) fetches as soon as there is signal.
   */
  fun refreshIfHourPassed(nowMs: Long = clock(), whileShown: Boolean = false) {
    // Saved weeks move on with the clock, signal or not.
    showRows(nowMs)
    if (lastSites != null) _state.update { it.copy(outdatedWall = outdated(lastNowcast, nowMs)) }
    if (_state.value.loading) return
    // No map yet, or no sites to put on it: the very first load failed, and is tried again the same way.
    val wall = _state.value.maldivesWall.takeIf { lastSites != null }
    val due = if (wall == null) _state.value.error != null else isEarlierHour(wall, nowMs)
    if (!due) return
    if (whileShown && _state.value.error != null && abs(nowMs - lastHourTry) < RETRY_AFTER_ERROR_MS) return
    lastHourTry = nowMs
    refresh()
  }

  /** When [refreshIfHourPassed] last fetched, for its back-off after a failed load. */
  private var lastHourTry = 0L

  private var networkBack: Job? = null

  /**
   * The phone reaches the internet again: refresh what failed to load last (the map, or only the week the picker wants), so the offline copy gives way. A first try
   * can still fail (the network up a moment before its names resolve), so a failed one is tried again a little later.
   */
  fun onNetworkBack() {
    networkBack?.cancel()
    networkBack =
      viewModelScope.launch {
        for (wait in NETWORK_BACK_TRIES_MS) {
          delay(wait)
          val s = _state.value
          val weekMissing = weekWanted && (s.weekOffline || s.time.failed)
          if (s.error == null && !weekMissing) return@launch
          if (s.loading) continue
          if (s.error != null) load() else loadWeek()
        }
      }
  }

  fun refresh() {
    viewModelScope.launch { load() }
  }

  private suspend fun load() {
    _state.update { it.copy(loading = true) }
    // The week is read again after the map, so what shows of it is already waiting for a newer one.
    if (weekWanted) showRows()
    val (sites, nowcast) =
      coroutineScope {
        val sitesJob = async { runCatching { repository.sites() } }
        val nowcastJob = async { runCatching { repository.nowcast() } }
        sitesJob.await() to nowcastJob.await()
      }
    sites.getOrNull()?.let { lastSites = it.value }
    nowcast.getOrNull()?.let { lastNowcast = it.value }
    if (sites.getOrNull()?.fromCache == false || nowcast.getOrNull()?.fromCache == false) mapLoads += 1
    _state.update { current -> next(current, sites, nowcast) }
    // Signal: a good moment to bring saved atolls up to date.
    if (nowcast.getOrNull()?.fromCache == false) offline?.refreshStale()
    // A new hour, a site just added or signal back: the picked hour's arrows are read again too.
    if (weekWanted) {
      weekAgain = true
      loadWeek()
    }
  }

  private fun next(
    current: MapUiState,
    sites: Result<Loaded<ApiSites>>,
    nowcast: Result<Loaded<ApiNowcast>>,
  ): MapUiState {
    val loadedSites = sites.getOrNull()
    val loadedNowcast = nowcast.getOrNull()
    val failure =
      sites.exceptionOrNull()
        ?: nowcast.exceptionOrNull()
        ?: loadedNowcast?.offlineError
        ?: loadedSites?.offlineError
    val withRows = if (loadedSites != null) withRows(current, loadedSites.value, loadedNowcast?.value ?: lastNowcast) else current
    return withRows.copy(
      maldivesWall = loadedNowcast?.value?.maldivesWall ?: current.maldivesWall,
      outdatedWall = if (loadedNowcast != null) outdated(loadedNowcast.value, clock()) else current.outdatedWall,
      savedAt = loadedNowcast?.savedAt ?: current.savedAt,
      loading = false,
      error = failure?.let { (it as? ApiException)?.message ?: "Could not load the forecast." },
      fromCache = loadedNowcast?.fromCache ?: true,
    )
  }

  companion object {
    /** The minute check's wait between tries while the map's last load failed (offline at sea). */
    const val RETRY_AFTER_ERROR_MS = 10 * 60_000L

    /** Tries after the network comes back: at once, then twice more while the load keeps failing. */
    private val NETWORK_BACK_TRIES_MS = listOf(0L, 4_000L, 15_000L)

    /** The nowcast's wall time when it is for an earlier Maldives hour than [nowMs]; null when it is current. */
    fun outdated(nowcast: ApiNowcast?, nowMs: Long = AppClock.now()): String? {
      val wall = nowcast?.maldivesWall ?: return null
      return if (isEarlierHour(wall, nowMs)) wall else null
    }

    /**
     * Whether the map fetched at [wall] is for an earlier hour than the clock's. The map is for the hour nearest
     * [wall] (the server's nearestForecastHour), so one fetched at 20:59 is the 21:00 map and still current at 21:00;
     * one fetched at 20:12 is the 20:00 map and runs out at 21:00.
     */
    private fun isEarlierHour(wall: String, nowMs: Long): Boolean {
      val shown = MaldivesTime.nearestHourOf(wall) ?: wall
      return shown.take(13) < MaldivesTime.nowHour(nowMs).take(13)
    }

    /**
     * Strongest first, as the web list sorts, then by name. A nowcast for an earlier hour gives every row no glance,
     * so an offline copy never draws last hour's water as now's. With no current nowcast (none, or one for an earlier
     * hour), a site takes this hour from a week on this phone ([onPhone]).
     */
    fun rows(
      sites: ApiSites,
      nowcast: ApiNowcast?,
      saved: Map<String, ApiForecast> = emptyMap(),
      nowMs: Long = AppClock.now(),
      week: MapWeek? = null,
    ): List<SiteRow> {
      val hourNow = MaldivesTime.nearestHour(nowMs)
      val at = WallHours.of(hourNow)
      val current = nowcast?.takeIf { outdated(it, nowMs) == null }
      val byId = current?.nowcasts?.associateBy { it.siteId }.orEmpty()
      return sites.sites
        .map { site ->
          val n = byId[site.id]
          val g = glance(n?.hour)
          // The saved week only stands in when the server's map is missing or for an earlier hour: a current map that
          // leaves a site out (no data for it this hour) is the server's word.
          if (g != null || current != null) return@map SiteRow(site, g, stale = n?.stale == true)
          onPhone(site, week, saved[site.id], hourNow, at).let { it.copy(fromSaved = it.glance != null) }
        }
        .sortedWith(STRONGEST_FIRST)
    }

    /** [rows] for a picked wall [hour], from the time picker's [week] and the saved atolls' own ([onPhone]). */
    fun rowsAt(sites: ApiSites, week: MapWeek?, saved: Map<String, ApiForecast>, hour: String): List<SiteRow> {
      val at = WallHours.of(hour)
      return sites.sites
        .map { site ->
          onPhone(site, week, saved[site.id], hour, at)
        }
        .sortedWith(STRONGEST_FIRST)
    }

    /**
     * The site at the wall [hour] ([at] in [WallHours]) from the newer of the picker's [week] and its atoll's saved
     * [own] that reach it: the two are fetched at different times, and either can be days older.
     */
    private fun onPhone(site: ApiSite, week: MapWeek?, own: ApiForecast?, hour: String, at: Int?): SiteRow {
      val inWeek = week?.covers(site.id, at) == true
      val ownHour = own?.takeIf { !it.unavailable }?.hours?.firstOrNull { it.time.take(13) == hour.take(13) }
      val ownNewer = ownHour != null && (!inWeek || (own.fetchedAt ?: 0) > (week?.fetchedAt(site.id) ?: 0))
      if (week != null && inWeek && !ownNewer) return SiteRow(site, week.glance(site.id, at), stale = week.stale(site.id), fromWeek = true)
      val g = glance(ownHour)
      return SiteRow(site, g, stale = g != null && own?.stale == true, fromSaved = g != null)
    }

    private val STRONGEST_FIRST = compareBy<SiteRow> { glanceRank(it.glance) }.thenBy { it.site.name.lowercase() }
  }
}
