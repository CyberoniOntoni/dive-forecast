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
import app.fiftybar.divecurrent.data.api.ApiSite
import app.fiftybar.divecurrent.data.api.ReportRequest
import app.fiftybar.divecurrent.data.api.Strength
import app.fiftybar.divecurrent.data.session.Session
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
import kotlin.math.abs

data class SiteUiState(
  val site: ApiSite? = null,
  val forecast: ApiForecast? = null,
  /** When the phone received the forecast, Unix ms. */
  val savedAt: Long? = null,
  /** The hour on the slider. Opens on the current Maldives hour. */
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
 * The report form. [quickHours] is one of ReportTime.QUICK_HOURS, or null for a picked [otherWall]. A sent report
 * leaves [savedLine] (what it earned) and keeps the button off until something changes, so one dive is not sent twice.
 */
data class ReportFormState(
  val quickHours: Int? = 0,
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
  /** The diver scrubbed to an hour of their own; until then the page keeps to now. */
  private var hourPicked = false

  init {
    viewModelScope.launch {
      repository.cachedSite(siteId)?.let { site -> _state.update { it.copy(site = site) } }
      repository.cachedReports(siteId)?.let { cached ->
        _state.update { it.copy(reports = cached.value.reports, reportsSavedAt = cached.savedAt) }
      }
      repository.cachedForecast(siteId)?.let { cached -> _state.update { show(it, cached, keepSelection = false) } }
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
    hourPicked = index != MaldivesTime.currentIndex(_state.value.forecast?.hours?.map { it.time }.orEmpty())
    _state.update { it.copy(selected = index.coerceIn(0, (it.forecast?.hours?.lastIndex ?: 0).coerceAtLeast(0))) }
  }

  fun selectNow() {
    hourPicked = false
    _state.update { s -> s.copy(selected = MaldivesTime.currentIndex(s.forecast?.hours?.map { it.time }.orEmpty())) }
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
    if (!hourPicked) selectNow()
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
        _state.update { show(it, loaded, keepSelection = hourPicked) }
      } catch (e: ApiException) {
        val notFound = e is ApiException.Server && e.code == "not_found"
        _state.update { it.copy(loading = false, error = e.message, notFound = notFound) }
      }
    }.also { refreshJob = it }
  }

  fun reportQuick(hours: Int) = editReport { it.copy(quickHours = hours) }

  fun reportOther(wall: String) = editReport { it.copy(quickHours = null, otherWall = wall) }

  fun reportDirection(direction: String) = editReport { it.copy(direction = direction) }

  fun reportStrength(strength: Strength) = editReport { it.copy(strength = strength) }

  /** The dive time picked on the form, Maldives wall clock. */
  fun reportTime(form: ReportFormState = _state.value.report, nowMs: Long = System.currentTimeMillis()): String? =
    form.quickHours?.let { ReportTime.hoursAgo(it, nowMs) } ?: form.otherWall

  /** Sends what is ticked on the form. */
  fun sendReport() {
    val form = _state.value.report
    send(form.direction ?: return, form.strength ?: return)
  }

  /** One tap: the current ran as the forecast said for the picked hour. */
  fun sendAsForecast() {
    val time = reportTime() ?: return
    val hour = ReportTime.forecastAt(_state.value.forecast?.hours.orEmpty(), time) ?: return
    send(hour.direction, Strength.of(hour.strength) ?: return)
  }

  private fun send(direction: String, strength: Strength) {
    val form = _state.value.report
    val time = reportTime(form) ?: return
    if (form.sending) return
    _state.update { it.copy(report = form.copy(direction = direction, strength = strength, sending = true, error = null, savedLine = null)) }
    viewModelScope.launch {
      try {
        val saved = account.fileReport(siteId, ReportRequest(time, direction, strength.wire))
        val line = saved.award?.line?.takeIf { it.isNotBlank() } ?: "Report saved."
        // A fresh form; the report joins the list below and the next hours take its pull.
        _state.update { it.copy(report = ReportFormState(savedLine = "Thanks! $line", savedPoints = saved.award?.points)) }
        refresh()
      } catch (_: SignedOutException) {
        _state.update { it.copy(report = it.report.copy(sending = false, error = "Sign in again to report.")) }
      } catch (e: ApiException) {
        _state.update { it.copy(report = it.report.copy(sending = false, error = e.message)) }
      }
    }
  }

  /** The diver closed the thanks: the next report starts on a fresh form. */
  fun reportDone() = _state.update { it.copy(report = it.report.copy(savedLine = null, savedPoints = null, error = null)) }

  private fun editReport(change: (ReportFormState) -> ReportFormState) =
    _state.update { it.copy(report = change(it.report).copy(savedLine = null, savedPoints = null, error = null)) }

  private fun show(current: SiteUiState, loaded: Loaded<ApiForecast>, keepSelection: Boolean): SiteUiState {
    val hours = loaded.value.hours
    val selected =
      if (keepSelection && current.forecast != null) {
        // Stay on the same wall time if it is still in the week, else go to now.
        val time = current.forecast.hours.getOrNull(current.selected)?.time
        hours.indexOfFirst { it.time == time }.takeIf { it >= 0 } ?: MaldivesTime.currentIndex(hours.map { it.time })
      } else MaldivesTime.currentIndex(hours.map { it.time })
    return current.copy(
      forecast = loaded.value,
      savedAt = loaded.savedAt,
      selected = selected,
      loading = false,
      error = loaded.offlineError?.message,
      fromCache = loaded.fromCache,
      notFound = false,
    )
  }

  private companion object {
    const val REFRESH_AFTER_MS = 3_600_000L
  }
}
