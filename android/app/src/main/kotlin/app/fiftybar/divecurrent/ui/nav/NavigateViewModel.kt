package app.fiftybar.divecurrent.ui.nav

import android.os.SystemClock
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.fiftybar.divecurrent.data.DataRepository
import app.fiftybar.divecurrent.data.api.ApiBoatRoute
import app.fiftybar.divecurrent.data.api.ApiException
import app.fiftybar.divecurrent.domain.BoatNav
import app.fiftybar.divecurrent.domain.Fix
import app.fiftybar.divecurrent.domain.NavReadouts
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

sealed interface GpsStatus {
  data object Waiting : GpsStatus

  data object Ok : GpsStatus

  data class Error(val message: String) : GpsStatus
}

/** Where fixes come from, and how long one may go before the readouts count as lost ([lostAfterMs]). */
enum class FixSource(val lostAfterMs: Long) {
  Gps(NavReadouts.GPS_LOST_MS),
  Network(NavReadouts.NETWORK_LOST_MS),
  Approximate(NavReadouts.APPROXIMATE_LOST_MS),
}

data class NavState(
  val fixes: List<Fix> = emptyList(),
  val gps: GpsStatus = GpsStatus.Waiting,
  val route: ApiBoatRoute? = null,
  /** The last request for a route failed, or the destination is unknown; any earlier route stays. */
  val routeFailed: Boolean = false,
  /** Why, in the server's words when it gave some. */
  val routeError: String? = null,
  /** Bumped to ask the map to frame the boat and the route. */
  val frame: Int = 0,
  /** When the phone took the last fix, on [NavigateViewModel]'s clock (elapsed realtime); null before the first. */
  val lastFixAt: Long? = null,
  /** How the phone locates the boat now: GPS, or the network (GPS off, or only approximate location allowed). */
  val source: FixSource = FixSource.Gps,
)

/**
 * Follows the boat to one destination: keeps the latest GPS fixes, asks the server for a route on the first fix and
 * again when the boat has left it (at most every 20 s, a failed request too), as the web panel does.
 */
class NavigateViewModel(
  private val destinationId: String,
  private val repository: DataRepository,
  /** Elapsed realtime: steady while the phone's wall clock is set, and what the screen ages the last fix by. */
  private val now: () -> Long = SystemClock::elapsedRealtime,
) : ViewModel() {
  /**
   * When the phone last started looking for a fix (following began, or a provider came back), on the same clock, for
   * the first-fix timeout: time on the permission prompt or with location off does not count.
   */
  var startedAt: Long = now()
    private set

  private val _state = MutableStateFlow(NavState())
  val state: StateFlow<NavState> = _state.asStateFlow()
  private var busy = false
  private var lastAskMs: Long? = null
  private var asked = false

  /**
   * [takenAt] is when the phone took the fix, on the same clock (Location.elapsedRealtimeNanos): a last-known fix
   * handed over at start is aged from then, not from now, so it never reads as fresher than it is.
   */
  fun onFix(fix: Fix, takenAt: Long = now()) {
    _state.update { it.copy(fixes = BoatNav.keepFixes(it.fixes, fix), gps = GpsStatus.Ok, lastFixAt = minOf(takenAt, now())) }
    maybeRoute(fix)
  }

  /** A provider is on again: an earlier "location is off" no longer holds; fixes are on their way from [source]. */
  fun onGpsSearching(source: FixSource = FixSource.Gps) {
    if (_state.value.fixes.isEmpty()) startedAt = now()
    _state.update { it.copy(source = source) }
    _state.update { if (it.gps is GpsStatus.Error) it.copy(gps = if (it.fixes.isEmpty()) GpsStatus.Waiting else GpsStatus.Ok) else it }
  }

  fun onGpsError(message: String) {
    _state.update { it.copy(gps = GpsStatus.Error(message)) }
  }

  fun frame() {
    _state.update { it.copy(frame = it.frame + 1) }
  }

  private fun maybeRoute(fix: Fix) {
    val nowMs = now()
    if (!NavReadouts.shouldReroute(fix.point, _state.value.route, lastAskMs, busy, nowMs)) return
    busy = true
    lastAskMs = nowMs
    val first = !asked
    asked = true
    val hadRoute = _state.value.route != null
    viewModelScope.launch {
      try {
        val route = repository.boatRoute(fix.lat, fix.lon, destinationId)
        _state.update { it.copy(route = route, routeFailed = false, routeError = null) }
      } catch (e: ApiException) {
        _state.update { it.copy(routeFailed = true, routeError = e.message) }
      } finally {
        busy = false
        // The first answer, route or not, frames the boat and where it is heading, and so does the first route. Not each
        // failed try in between: the map is the skipper's to zoom.
        if (first || (!hadRoute && _state.value.route != null)) frame()
      }
    }
  }
}
