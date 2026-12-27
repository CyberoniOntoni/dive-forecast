package app.fiftybar.divecurrent.ui.plan

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.fiftybar.divecurrent.data.AccountRepository
import app.fiftybar.divecurrent.data.DataRepository
import app.fiftybar.divecurrent.data.SignedOutException
import app.fiftybar.divecurrent.data.api.ApiException
import app.fiftybar.divecurrent.data.api.ApiPickerSite
import app.fiftybar.divecurrent.data.api.ApiPlanLimits
import app.fiftybar.divecurrent.domain.DraftStop
import app.fiftybar.divecurrent.domain.MaldivesTime
import app.fiftybar.divecurrent.domain.PlanDraft
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.util.UUID

data class PlanEditUiState(
  /** Null until the saved plan (or the site list for a new one) has loaded. */
  val draft: PlanDraft? = null,
  /** The draft as loaded, to tell whether leaving would lose changes. */
  val original: PlanDraft? = null,
  val sites: List<ApiPickerSite> = emptyList(),
  val limits: ApiPlanLimits = ApiPlanLimits(),
  /** How many plans the diver keeps, for a new plan's limit; null when unknown (the server checks anyway). */
  val planCount: Int? = null,
  /** Maldives date today, "YYYY-MM-DD". */
  val today: String = MaldivesTime.nowWall().take(10),
  val loading: Boolean = true,
  /** Could not load the plan or the sites: nothing to edit. */
  val loadError: String? = null,
  val saving: Boolean = false,
  /** Why the last save or delete did not go through. */
  val error: String? = null,
  /** The token stopped working: sign in again, then save. */
  val signedOut: Boolean = false,
  /** Saved: the plan's id, for the plan page. */
  val savedId: String? = null,
  val deleted: Boolean = false,
) {
  val dirty: Boolean
    get() = draft != null && draft != original

  fun site(id: String): ApiPickerSite? = sites.firstOrNull { it.id == id }
}

/** Makes a new plan ([planId] null) or changes the diver's own, with the web editor's checks before it sends. */
class PlanEditViewModel(
  private val planId: String?,
  private val repository: DataRepository,
  private val account: AccountRepository,
) : ViewModel() {
  private val _state = MutableStateFlow(PlanEditUiState())
  val state: StateFlow<PlanEditUiState> = _state.asStateFlow()

  /** The new plan's own key: Save tapped again after an answer lost on the way is the same plan. */
  private val sentKey = if (planId == null) UUID.randomUUID().toString() else null
  private var sentBefore = false

  init {
    load()
  }

  fun load() {
    _state.update { it.copy(loading = true, loadError = null) }
    viewModelScope.launch {
      try {
        val picker = repository.planSites().value
        val today = picker.today.ifBlank { _state.value.today }
        var count: Int? = null
        val (draft, limits) =
          if (planId == null) {
            val mine = runCatching { account.myPlans() }.getOrNull()
            count = mine?.plans?.size
            val limits = mine?.limits ?: ApiPlanLimits()
            PlanDraft.new(today, limits) to limits
          } else {
            val plan = account.editablePlan(planId)
            PlanDraft.from(plan) to plan.limits
          }
        _state.update {
          it.copy(
            draft = draft,
            original = draft,
            sites = picker.sites,
            limits = limits,
            planCount = count,
            today = today,
            loading = false,
          )
        }
      } catch (_: SignedOutException) {
        _state.update { it.copy(loading = false, loadError = "Sign in again to change this plan.", signedOut = true) }
      } catch (e: ApiException) {
        _state.update { it.copy(loading = false, loadError = e.message ?: "Could not load the plan.") }
      }
    }
  }

  fun edit(change: (PlanDraft) -> PlanDraft) =
    _state.update { state -> state.draft?.let { state.copy(draft = change(it), error = null) } ?: state }

  fun changeStop(dayKey: Long, stopKey: Long, change: (DraftStop) -> DraftStop) = edit { it.changeStop(dayKey, stopKey, change) }

  fun save() {
    val state = _state.value
    val draft = state.draft ?: return
    if (state.saving) return
    // A site the plan already held can be off this diver's list and still be planned; the server knows.
    val known = state.sites.mapTo(mutableSetOf()) { it.id }
    state.original?.days?.forEach { day -> day.stops.mapTo(known) { it.siteId } }
    draft.problem(state.limits) { it.isNotBlank() && it in known }?.let { problem ->
      _state.update { it.copy(error = problem) }
      return
    }
    _state.update { it.copy(saving = true, error = null) }
    viewModelScope.launch {
      try {
        // Not once it has been sent: that send may have been saved, and be the plan that filled the list.
        if (planId == null && !sentBefore) {
          // The plan count from opening the editor, or asked again now if that failed; the server checks anyway.
          val count = state.planCount ?: runCatching { account.myPlans()?.plans?.size }.getOrNull()
          val listFullProblem = count?.let { PlanDraft.listFull(it, state.limits) }
          if (listFullProblem != null) {
            _state.update { it.copy(saving = false, error = listFullProblem, planCount = count) }
            return@launch
          }
        }
        sentBefore = true
        // A site off the list keeps the way wanted there: only a channel had one to pick.
        val id = account.savePlan(planId, draft.body { state.site(it)?.channel ?: true }.copy(key = sentKey))
        _state.update { it.copy(saving = false, savedId = id, original = draft) }
      } catch (_: SignedOutException) {
        _state.update { it.copy(saving = false, signedOut = true, error = "Sign in again, then save. Your changes stay here.") }
      } catch (e: ApiException) {
        _state.update { it.copy(saving = false, error = e.message ?: "Could not save the plan.") }
      }
    }
  }

  fun delete() {
    val id = planId ?: return
    if (_state.value.saving) return
    _state.update { it.copy(saving = true, error = null) }
    viewModelScope.launch {
      try {
        account.deletePlan(id)
        _state.update { it.copy(saving = false, deleted = true) }
      } catch (_: SignedOutException) {
        _state.update { it.copy(saving = false, signedOut = true, error = "Sign in again to delete this plan.") }
      } catch (e: ApiException) {
        _state.update { it.copy(saving = false, error = e.message ?: "Could not delete the plan.") }
      }
    }
  }

  /** Back from the sign-in screen: the token is new, so the error about it goes. */
  fun signedInAgain() {
    if (!_state.value.signedOut) return
    _state.update { it.copy(signedOut = false, error = null) }
    if (_state.value.draft == null) load()
  }
}
