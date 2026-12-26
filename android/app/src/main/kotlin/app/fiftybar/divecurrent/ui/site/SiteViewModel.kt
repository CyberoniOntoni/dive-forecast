package app.fiftybar.divecurrent.ui.site

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.fiftybar.divecurrent.data.AccountRepository
import app.fiftybar.divecurrent.data.DataRepository
import app.fiftybar.divecurrent.data.SignedOutException
import app.fiftybar.divecurrent.data.Loaded
import app.fiftybar.divecurrent.data.api.ApiException
import app.fiftybar.divecurrent.data.api.ApiForecast
import app.fiftybar.divecurrent.data.api.ApiRecentReport
import app.fiftybar.divecurrent.data.api.ApiReportWays
import app.fiftybar.divecurrent.data.api.ApiSite
import app.fiftybar.divecurrent.data.api.ReportRequest
import app.fiftybar.divecurrent.data.api.Strength
import app.fiftybar.divecurrent.data.session.Session
import app.fiftybar.divecurrent.domain.AppClock
import app.fiftybar.divecurrent.domain.MaldivesTime
import app.fiftybar.divecurrent.domain.ReportTime
import app.fiftybar.divecurrent.domain.retryAfterNetworkBack
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlin.math.abs

data class SiteUiState(
  val site: ApiSite? = null,
  val forecast: ApiForecast? = null,
  /** When the phone received the forecast, Unix ms. */
  val savedAt: Long? = null,
  /** The hour on the slider. Opens on the hour picked on the map, else the current Maldives hour. */
  val selected: Int = 0,
  val loading: Boolean = true,
  val error: String? = null,
  val fromCache: Boolean = false,
  /** The server says the site is gone or hidden. */
  val notFound: Boolean = false,
  /** Divers' newest reports here, newest first; null until loaded. */
  val reports: List<ApiRecentReport>? = null,
  /** When the phone saved the reports it shows, if they are an offline copy: their "2 days ago" is from then. */
  val reportsSavedAt: Long? = null,
  val report: ReportFormState = ReportFormState(),
)

/**
 * A one-tap hour held still: [wall], "YYYY-MM-DDTHH:00", so the clock passing an hour, or a send tried again later in port,
 * never moves the dive. [atMs] was now by the app's clock, [steadyMs] by the one nothing moves.
 */
data class SettledHour(val wall: String, val atMs: Long = AppClock.now(), val steadyMs: Long = AppClock.steady()) {
  /** The hour, moved with the clock if that turned out to be wrong when it was settled (a phone on another time). */
  fun wall(quickHours: Int): String {
    val then = AppClock.now() - (AppClock.steady() - steadyMs)
    return if (abs(then - atMs) < CLOCK_MOVED_MS) wall else ReportTime.hoursAgo(quickHours, then)
  }

  private companion object {
    const val CLOCK_MOVED_MS = 60_000L
  }
}

/**
 * The report form. [quickHours] is one of ReportTime.QUICK_HOURS, or null for a picked [otherWall]. A sent report
 * leaves [savedLine] (what it earned) and keeps the button off until something changes, so one dive is not sent twice.
 */
data class ReportFormState(
  val quickHours: Int? = 0,
  /** The hour [quickHours] was when the diver first touched the form or sent it; null on an untouched form, which keeps to now. */
  val settled: SettledHour? = null,
  /** Sent, without an answer that it was saved: the form waits for another try. */
  val tried: Boolean = false,
  val otherWall: String? = null,
  val direction: String? = null,
  val strength: Strength? = null,
  val sending: Boolean = false,
  val savedLine: String? = null,
  /** Points the saved report earned, for the sheet's "+N"; null or 0 shows none. */
  val savedPoints: Int? = null,
  val error: String? = null,
)

class SiteViewModel(
  private val siteId: String,
  private val repository: DataRepository,
  private val account: AccountRepository,
  /** A plan's dive time to start the report form on, "YYYY-MM-DDTHH:MM". */
  reportAt: String? = null,
  /** The hour picked on the map the page was opened from, "YYYY-MM-DDTHH:00": the page starts on it. */
  openAt: String? = null,
) : ViewModel() {
  private val _state =
    MutableStateFlow(SiteUiState(report = if (reportAt != null) ReportFormState(quickHours = null, otherWall = reportAt) else ReportFormState()))
  val state: StateFlow<SiteUiState> = _state.asStateFlow()
  val session: StateFlow<Session?> = account.sessions.session

  // Declared before init, which starts the first load: an initializer after it would reset what that load set.
  private var networkBack: Job? = null
  private var refreshJob: Job? = null
  /** When the page last asked for the forecast, Unix ms. */
  private var askedAt = 0L
  /** The wall time of an hour the diver picked, here or on the map; null while the page keeps to now. */
  private var picked: String? = openAt

  init {
    viewModelScope.launch {
      repository.cachedSite(siteId)?.let { site -> _state.update { it.copy(site = site) } }
      repository.cachedReports(siteId)?.let { cached ->
        _state.update { it.copy(reports = cached.value.reports, reportsSavedAt = cached.savedAt) }
      }
      repository.cachedForecast(siteId)?.let { cached -> _state.update { show(it, cached) } }
      refresh()
    }
    // An edit to this site's texts went live (a moderator's, SiteTextsScreen): read the site again. Other sites'
    // changes, and a new site, leave this page alone.
    viewModelScope.launch {
      repository.siteVersions.map { it[siteId] ?: 0 }.distinctUntilChanged().drop(1).collect {
        try {
          val loaded = repository.site(siteId)
          _state.update { it.copy(site = loaded.value) }
        } catch (e: CancellationException) {
          throw e
        } catch (_: Exception) {
          // Offline, the repository already answers with the last copy; anything else (an answer it can't read) leaves
          // the page as shown rather than crashing it.
        }
      }
    }
  }

  fun photoUrl(path: String): String = repository.photoUrl(path)

  /** A photo the adder just sent: the site as the server answered, shown at once. */
  fun showSite(site: ApiSite) = _state.update { it.copy(site = site) }

  fun select(index: Int) {
    // Back on now (the Today chip, or scrubbed there) is not an hour of their own.
    val times = _state.value.forecast?.hours?.map { it.time }.orEmpty()
    picked = if (index == MaldivesTime.currentIndex(times)) null else times.getOrNull(index)
    _state.update { it.copy(selected = index.coerceIn(0, (it.forecast?.hours?.lastIndex ?: 0).coerceAtLeast(0))) }
  }

  fun selectNow() {
    picked = null
    _state.update { it.copy(selected = indexToShow(it.forecast)) }
  }

  /** The picked hour while the week holds it, else now. */
  private fun indexToShow(forecast: ApiForecast?): Int {
    val times = forecast?.hours?.map { it.time }.orEmpty()
    return times.indexOf(picked).takeIf { it >= 0 } ?: MaldivesTime.currentIndex(times)
  }

  /**
   * The phone is back online (rememberOnline): while the page shows an offline copy or a failed load, load again, at
   * once and twice more while it keeps failing (retryAfterNetworkBack, as the map). Before, the page kept saying
   * "No connection" until Refresh was tapped.
   */
  fun onNetworkBack() {
    networkBack?.cancel()
    networkBack =
      viewModelScope.launch {
        retryAfterNetworkBack(stillFailing = { _state.value.let { it.error != null && !it.notFound } }) {
          // A load already running (the page's first, or a Refresh tap) is waited for rather than skipped, so a slow
          // one that fails still leaves this try's wait to count from its end.
          (refreshJob?.takeIf { it.isActive } ?: startRefresh()).join()
        }
      }
  }

  fun refresh() {
    startRefresh()
  }

  /**
   * The page is on screen, at once and each minute: the hour shown moves on with now unless the diver picked one, and
   * the forecast is read again once the page has been open (or left behind) for an hour.
   */
  fun keepCurrent(nowMs: Long = System.currentTimeMillis()) {
    _state.update { it.copy(selected = indexToShow(it.forecast)) }
    if (askedAt == 0L || refreshJob?.isActive == true || _state.value.notFound) return
    if (abs(nowMs - askedAt) >= REFRESH_AFTER_MS) startRefresh()
  }

  private fun startRefresh(): Job {
    // One at a time, so an older answer cannot land on a newer one.
    refreshJob?.cancel()
    askedAt = System.currentTimeMillis()
    return viewModelScope.launch {
      _state.update { it.copy(loading = true) }
      // The site and its forecast load side by side; a failed site load keeps whatever copy is showing.
      val siteJob = async { runCatching { repository.site(siteId) } }
      val forecastJob = async { runCatching { repository.forecast(siteId) } }
      val reportsJob = async { runCatching { repository.reports(siteId, account.sessions.current()?.token) } }
      siteJob.await().getOrNull()?.let { loaded -> _state.update { it.copy(site = loaded.value) } }
      reportsJob.await().getOrNull()?.let { loaded ->
        _state.update { it.copy(reports = loaded.value.reports, reportsSavedAt = loaded.savedAt.takeIf { loaded.fromCache }) }
      }
      try {
        val loaded = forecastJob.await().getOrThrow()
        _state.update { show(it, loaded) }
      } catch (e: ApiException) {
        val notFound = e is ApiException.Server && e.code == "not_found"
        _state.update { it.copy(loading = false, error = e.message, notFound = notFound) }
      }
    }.also { refreshJob = it }
  }

  fun reportQuick(hours: Int) = editReport { it.copy(quickHours = hours, settled = SettledHour(ReportTime.hoursAgo(hours))) }

  fun reportOther(wall: String) = editReport { it.copy(quickHours = null, settled = null, otherWall = wall) }

  fun reportDirection(direction: String) = editReport { settled(it).copy(direction = direction) }

  fun reportStrength(strength: Strength) = editReport { settled(it).copy(strength = strength) }

  private fun settled(form: ReportFormState): ReportFormState =
    if (form.quickHours == null || form.settled != null) form else form.copy(settled = SettledHour(ReportTime.hoursAgo(form.quickHours)))

  /** The dive time picked on the form, Maldives wall clock. */
  fun reportTime(form: ReportFormState = _state.value.report): String? =
    form.quickHours?.let { form.settled?.wall(it) ?: ReportTime.hoursAgo(it) } ?: form.otherWall

  /** Sends what is ticked on the form. */
  fun sendReport() {
    val form = _state.value.report
    send(form.direction ?: return, form.strength ?: return)
  }

  /** One tap: the current ran as the forecast said for [time], the hour the button named. */
  fun sendAsForecast(time: String) {
    // A settled hour can have moved since the button was drawn, with a clock just put right: its own forecast then.
    val at = if (_state.value.report.settled != null) reportTime() ?: return else time
    val hour = ReportTime.forecastAt(_state.value.forecast?.hours.orEmpty(), at) ?: return
    send(hour.direction, Strength.of(hour.strength) ?: return, at)
  }

  private fun send(direction: String, strength: Strength, at: String? = null) {
    val form = _state.value.report.let { if (at != null && it.quickHours != null && it.settled == null) it.copy(settled = SettledHour(at)) else settled(it) }
    val time = reportTime(form) ?: return
    // With no forecast yet the form says "Incoming" and "Outgoing" (ReportSheet).
    val heading = _state.value.forecast.let { if (it == null) JsonNull else it.reportWays?.sentHeading }
    if (form.sending) return
    _state.update { it.copy(report = form.copy(direction = direction, strength = strength, sending = true, tried = true, error = null, savedLine = null)) }
    viewModelScope.launch {
      try {
        val saved = account.fileReport(siteId, ReportRequest(time, direction, strength.wire, heading))
        val line = saved.award?.line?.takeIf { it.isNotBlank() } ?: "Report saved."
        // A fresh form; the report joins the list below and the next hours take its pull.
        _state.update { it.copy(report = ReportFormState(savedLine = "Thanks! $line", savedPoints = saved.award?.points)) }
        refresh()
      } catch (_: SignedOutException) {
        _state.update { it.copy(report = it.report.copy(sending = false, error = "Sign in again to report.")) }
      } catch (e: ApiException) {
        // Refused (already saved, too old), it is not waiting to be sent again: its hour goes when the sheet closes.
        val refused = e is ApiException.Server && e.status in 400..499
        _state.update { it.copy(report = it.report.copy(sending = false, tried = !refused, error = e.message)) }
      }
    }
  }

  /** The sheet was closed: a form never sent goes back to following the clock, for the next dive. One sent keeps its hour. */
  fun reportClosed() = _state.update { if (it.report.tried) it else it.copy(report = it.report.copy(settled = null)) }

  /** The diver closed the thanks: the next report starts on a fresh form. */
  fun reportDone() = _state.update { it.copy(report = it.report.copy(savedLine = null, savedPoints = null, error = null)) }

  private fun editReport(change: (ReportFormState) -> ReportFormState) =
    _state.update { it.copy(report = change(it.report).copy(savedLine = null, savedPoints = null, error = null)) }

  private fun show(current: SiteUiState, loaded: Loaded<ApiForecast>): SiteUiState {
    return current.copy(
      forecast = loaded.value,
      savedAt = loaded.savedAt,
      selected = indexToShow(loaded.value),
      loading = false,
      error = loaded.offlineError?.message,
      fromCache = loaded.fromCache,
      notFound = false,
      report = current.report.reworded(current.forecast?.reportWays, loaded.value.reportWays),
    )
  }

  /**
   * The way picked, under the words a new forecast gives the form. "Running N" stays picked when the site's heading, and
   * which way "incoming" is with it, turns round. "Incoming" is not "Running N": between those the pick goes.
   */
  private fun ReportFormState.reworded(before: ApiReportWays?, now: ApiReportWays?): ReportFormState {
    if (direction == null) return this
    if ((before?.inOut ?: true) != (now?.inOut ?: true)) return copy(direction = null)
    val was = before?.headingDeg ?: return this
    val heading = now?.headingDeg ?: return this
    if (abs((was - heading).mod(360.0) - 180) >= 90) return this
    return copy(direction = if (direction == "incoming") "outgoing" else "incoming")
  }

  private companion object {
    const val REFRESH_AFTER_MS = 3_600_000L
  }
}
