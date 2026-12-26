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

/**
 * One pin and list row: the site and how the hour shown reads, now or a picked one. [fromSaved] is set when the hour comes from the
 * atoll's saved week (no current map from the server), not from the nowcast.
 */
data class SiteRow(val site: ApiSite, val glance: Glance?, val stale: Boolean, val fromSaved: Boolean = false)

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
  /** How many rows draw this hour from a saved atoll's week, because the server's map for it is missing or old. */
  val savedRows: Int = 0,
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
            outdatedWall = outdated(nowcast?.value),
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

  private fun withRows(current: MapUiState, sites: ApiSites, nowcast: ApiNowcast?, nowMs: Long = System.currentTimeMillis()): MapUiState {
    val timed = withTime(current, nowMs)
    val rows = timed.time.shown?.let { rowsAt(sites, usableWeek(timed.time.today), saved, it) } ?: rows(sites, nowcast, saved, nowMs)
    return timed.copy(rows = rows, savedRows = rows.count { it.fromSaved })
  }

  /** The week while it still has hours from today on; an older copy gives way to the saved atolls' weeks. */
  private fun usableWeek(today: String): MapWeek? = week?.takeIf { it.length(today) > 0 }

  private fun withTime(current: MapUiState, nowMs: Long): MapUiState {
    val today = MaldivesTime.nowWall(nowMs).take(10)
    val length = usableWeek(today)?.length(today) ?: MapWeek.savedLength(saved.values, today)
    val time = MapTime.at(nowMs, picked, length, pickerOpen, asked = pickerOpen && weekLoad?.isActive != true)
    // An hour that no longer means anything (passed, or past the week's end) is let go, not brought back later.
    picked = time.shown
    return current.copy(time = time)
  }

  private fun showRows(nowMs: Long = System.currentTimeMillis()) {
    val sites = lastSites
    _state.update { if (sites == null) withTime(it, nowMs) else withRows(it, sites, lastNowcast, nowMs) }
  }

  /** Shows a picked hour, "YYYY-MM-DDTHH:00", on the map and the list; null (or the hour that is now) goes back to now. */
  fun pickHour(hour: String?) {
    if (hour == picked) return
    picked = hour
    showRows()
  }

  /** The week is asked for when the picker is first opened: most visits only look at now. */
  fun openPicker(open: Boolean) {
    pickerOpen = open
    if (open && (week == null || _state.value.weekOffline || _state.value.time.length == 0)) loadWeek()
    showRows()
  }

  fun retryWeek() {
    loadWeek()
    showRows()
  }

  /** One at a time: a site added while a load is on the way is asked for after it. */
  private fun loadWeek() {
    val previous = weekLoad
    weekLoad =
      viewModelScope.launch {
        previous?.join()
        // The phone's copy meanwhile: on a boat's signal the answer can take half a minute.
        if (week == null) withContext(decodeOn) { repository.cachedNowcastWeek()?.let(::readWeek) }?.let(::keepWeek)
        val loaded =
          try {
            withContext(decodeOn) { readWeek(repository.nowcastWeek()) }
          } catch (_: ApiException) {
            null
          }
        if (weekLoad === coroutineContext[Job]) weekLoad = null
        if (loaded != null) keepWeek(loaded) else showRows()
      }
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
  fun refreshIfHourPassed(nowMs: Long = System.currentTimeMillis(), whileShown: Boolean = false) {
    // Saved weeks move on with the clock, signal or not.
    showRows(nowMs)
    if (lastSites != null) _state.update { it.copy(outdatedWall = outdated(lastNowcast, nowMs)) }
    val wall = _state.value.maldivesWall ?: return
    if (_state.value.loading || !isEarlierHour(wall, nowMs)) return
    if (whileShown && _state.value.error != null && nowMs - lastHourTry < RETRY_AFTER_ERROR_MS) return
    lastHourTry = nowMs
    refresh()
  }

  /** When [refreshIfHourPassed] last fetched, for its back-off after a failed load. */
  private var lastHourTry = 0L

  private var networkBack: Job? = null

  /**
   * The phone reaches the internet again: refresh if the last load failed, so the offline copy gives way. A first try
   * can still fail (the network up a moment before its names resolve), so a failed one is tried again a little later.
   */
  fun onNetworkBack() {
    networkBack?.cancel()
    networkBack =
      viewModelScope.launch {
        for (wait in NETWORK_BACK_TRIES_MS) {
          delay(wait)
          val s = _state.value
          if (s.error == null && !s.weekOffline && !s.time.failed) return@launch
          if (!s.loading) load()
        }
      }
  }

  fun refresh() {
    viewModelScope.launch { load() }
  }

  private suspend fun load() {
    _state.update { it.copy(loading = true) }
    val (sites, nowcast) =
      coroutineScope {
        val sitesJob = async { runCatching { repository.sites() } }
        val nowcastJob = async { runCatching { repository.nowcast() } }
        sitesJob.await() to nowcastJob.await()
      }
    sites.getOrNull()?.let { lastSites = it.value }
    nowcast.getOrNull()?.let { lastNowcast = it.value }
    _state.update { current -> next(current, sites, nowcast) }
    // Signal: a good moment to bring saved atolls up to date.
    if (nowcast.getOrNull()?.fromCache == false) offline?.refreshStale()
    // A new hour, a site just added or signal back: the picked hour's arrows are read again too.
    if (pickerOpen || picked != null) loadWeek()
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
      outdatedWall = if (loadedNowcast != null) outdated(loadedNowcast.value) else current.outdatedWall,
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
    fun outdated(nowcast: ApiNowcast?, nowMs: Long = System.currentTimeMillis()): String? {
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
     * hour), a site takes this hour from its atoll's saved week in [saved], if the atoll was saved.
     */
    fun rows(
      sites: ApiSites,
      nowcast: ApiNowcast?,
      saved: Map<String, ApiForecast> = emptyMap(),
      nowMs: Long = System.currentTimeMillis(),
    ): List<SiteRow> {
      val current = nowcast?.takeIf { outdated(it, nowMs) == null }
      val byId = current?.nowcasts?.associateBy { it.siteId }.orEmpty()
      return sites.sites
        .map { site ->
          val n = byId[site.id]
          val g = glance(n?.hour)
          // The saved week only stands in when the server's map is missing or for an earlier hour: a current map that
          // leaves a site out (no data for it this hour) is the server's word.
          if (g != null || current != null) return@map SiteRow(site, g, stale = n?.stale == true)
          val week = saved[site.id]
          val fromWeek = glance(OfflineArea.hourNow(week, nowMs))
          if (fromWeek != null) SiteRow(site, fromWeek, stale = week?.stale == true, fromSaved = true)
          else SiteRow(site, null, stale = n?.stale == true)
        }
        .sortedWith(STRONGEST_FIRST)
    }

    /**
     * [rows] for a picked wall [hour], from every site's [week]. Without one (never loaded, or all past) a saved atoll's
     * own week stands in; a week that leaves a site or an hour out is the server's word.
     */
    fun rowsAt(sites: ApiSites, week: MapWeek?, saved: Map<String, ApiForecast>, hour: String): List<SiteRow> {
      val at = WallHours.of(hour)
      return sites.sites
        .map { site ->
          if (week != null) return@map SiteRow(site, week.glance(site.id, at), stale = week.stale(site.id))
          val own = saved[site.id]?.takeIf { !it.unavailable }
          val g = glance(own?.hours?.firstOrNull { it.time.take(13) == hour.take(13) })
          SiteRow(site, g, stale = g != null && own?.stale == true, fromSaved = g != null)
        }
        .sortedWith(STRONGEST_FIRST)
    }

    private val STRONGEST_FIRST = compareBy<SiteRow> { glanceRank(it.glance) }.thenBy { it.site.name.lowercase() }
  }
}
