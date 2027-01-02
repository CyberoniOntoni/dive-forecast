package app.fiftybar.divecurrent.ui.site

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.fiftybar.divecurrent.data.AccountRepository
import app.fiftybar.divecurrent.data.DataRepository
import app.fiftybar.divecurrent.data.SignedOutException
import app.fiftybar.divecurrent.data.api.ApiException
import app.fiftybar.divecurrent.data.api.ApiLatLon
import app.fiftybar.divecurrent.data.api.ApiMyPinMove
import app.fiftybar.divecurrent.data.api.ApiPinMove
import app.fiftybar.divecurrent.data.api.PinMoveBody
import app.fiftybar.divecurrent.data.session.Session
import app.fiftybar.divecurrent.domain.PinMoveMath
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class PinMoveUiState(
  val loading: Boolean = false,
  /** The form as the server last answered it; null until loaded. */
  val form: ApiPinMove? = null,
  /** The spot the diver tapped; starts at their standing move's ([standing]). */
  val picked: ApiLatLon? = null,
  val note: String = "",
  val busy: Boolean = false,
  val error: String? = null,
  /** What the last send or withdraw did. */
  val done: String? = null,
) {
  /** Why Send is held for the spot picked (the same spot, or too far), as the server would say it; null otherwise. */
  val refusal: String?
    get() {
      val f = form ?: return null
      val p = picked ?: return null
      return PinMoveMath.refusal(f.pin.lat, f.pin.lon, p.lat, p.lon, f.limits.minMetres, f.limits.maxKm)
    }

  /** "New spot 330 m north-east of the pin now." */
  val summary: String?
    get() {
      val f = form ?: return null
      val p = picked ?: return null
      return PinMoveMath.summary(f.pin.lat, f.pin.lon, p.lat, p.lon)
    }

  /**
   * The diver's move still to happen: waiting for a moderator, or approved on a catalog site whose pin moves with the
   * next catalog update. Its spot stays on the map, or a move just sent would look undone.
   */
  val standing: ApiMyPinMove?
    get() = form?.mine?.takeIf { it.status == "pending" || (it.status == "approved" && it.waitingForCatalog) }

  /** The spot on the map is the approved move's own: where the pin will go, not a new pick. */
  val approvedSpot: Boolean
    get() = standing?.let { it.status == "approved" && it.to == picked } ?: false

  /** Something picked or typed that differs from the standing move (or there is none): leaving would lose it. */
  val dirty: Boolean
    get() {
      val move = standing
      // Only a waiting request's note can be changed; an approved move takes a new spot, as a new request.
      return picked != null && (move == null || picked != move.to || (move.status == "pending" && note != move.note.orEmpty()))
    }

  /**
   * The state with the form as the server just answered it, the standing move's spot on the map. With [keepTyped] (the
   * form only read again, as after signing in again), a spot or note not sent yet stays.
   */
  fun showing(form: ApiPinMove, done: String?, keepTyped: Boolean = false): PinMoveUiState {
    val next = copy(loading = false, busy = false, form = form, error = null, done = done)
    val move = next.standing
    if (keepTyped && (dirty || (standing == null && note.isNotBlank()))) return next.copy(picked = picked ?: move?.to)
    return next.copy(picked = move?.to, note = move?.takeIf { it.status == "pending" }?.note.orEmpty())
  }
}

/**
 * The web's "Wrong pin?" card (components/PinMoveCard.tsx): tap the map where the site really is, add how you know,
 * and a moderator checks both spots before the pin moves. The diver who added the pin moves it at once, and a
 * moderator's own move is approved at once. API.md § Pin moves.
 */
class PinMoveViewModel(
  private val siteId: String,
  private val repository: DataRepository,
  private val account: AccountRepository,
) : ViewModel() {
  private val _state = MutableStateFlow(PinMoveUiState())
  val state: StateFlow<PinMoveUiState> = _state.asStateFlow()
  val session: StateFlow<Session?> = account.sessions.session

  init {
    load()
    // Signed in or out on the sign-in screen: read the form again for whoever is signed in now.
    viewModelScope.launch { session.distinctUntilChangedBy { it?.token }.drop(1).collect { if (it != null) load() } }
  }

  fun load() {
    if (account.sessions.current() == null || _state.value.loading) return
    _state.update { it.copy(loading = true, error = null) }
    viewModelScope.launch {
      try {
        show(account.pinMove(siteId), done = null, keepTyped = true)
      } catch (_: SignedOutException) {
        _state.update { it.copy(loading = false) }
      } catch (e: ApiException) {
        _state.update { it.copy(loading = false, error = e.message) }
      }
    }
  }

  fun pick(spot: ApiLatLon) {
    if (_state.value.busy) return
    // Six decimals is ~0.1 m, as the server keeps it.
    val rounded = ApiLatLon(Math.round(spot.lat * 1e6) / 1e6, Math.round(spot.lon * 1e6) / 1e6)
    _state.update { it.copy(picked = rounded, error = null, done = null) }
  }

  fun note(text: String) {
    if (_state.value.busy) return
    _state.update { it.copy(note = text.take((it.form?.limits?.note ?: 300) * 2), error = null, done = null) }
  }

  fun send() {
    val s = _state.value
    val spot = s.picked
    if (s.busy || spot == null) return
    s.refusal?.let { why ->
      _state.update { it.copy(error = why) }
      return
    }
    val note = s.note.trim()
    if (note.length > (s.form?.limits?.note ?: 300)) {
      _state.update { it.copy(error = "Keep the note to ${s.form?.limits?.note ?: 300} characters.") }
      return
    }
    act {
      val saved = account.askPinMove(siteId, PinMoveBody(spot.lat, spot.lon, note.ifEmpty { null }))
      // The adder's own pin, or a moderator's move of a pin added in the app: the site page and map read the site again.
      if (saved.moved) repository.markSitesChanged(siteId)
      show(
        saved,
        done =
          when {
            saved.mine?.status != "approved" ->
              // Points are for a diver's first approved fix of a site.
              if (s.form?.mine?.status == "approved") "Thanks. A moderator will look at it; if it checks out, the pin moves."
              else "Thanks. A moderator will look at it; if it checks out, the pin moves and you earn points."
            saved.moved -> "Saved. The pin is in its new place."
            else -> "Saved. The pin moves with the next catalog update."
          },
      )
    }
  }

  fun withdraw() {
    val id = _state.value.form?.mine?.takeIf { it.status == "pending" }?.id ?: return
    act { show(account.withdrawPinMove(siteId, id), done = "Your request was withdrawn.") }
  }

  fun acceptTerms() =
    act {
      account.acceptTerms()
      show(account.pinMove(siteId), done = null, keepTyped = true)
    }

  private fun show(form: ApiPinMove, done: String?, keepTyped: Boolean = false) {
    _state.update { it.showing(form, done, keepTyped) }
  }

  private fun act(block: suspend () -> Unit) {
    if (_state.value.busy) return
    _state.update { it.copy(busy = true, error = null, done = null) }
    viewModelScope.launch {
      try {
        block()
      } catch (_: SignedOutException) {
        _state.update { it.copy(error = "Sign in again to send it. Your spot is kept.") }
      } catch (e: ApiException) {
        _state.update { it.copy(error = e.message) }
      } finally {
        _state.update { it.copy(busy = false) }
      }
    }
  }
}
