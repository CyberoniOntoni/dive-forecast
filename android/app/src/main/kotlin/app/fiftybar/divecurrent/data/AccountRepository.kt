package app.fiftybar.divecurrent.data

import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import app.fiftybar.divecurrent.data.api.AddSiteBody
import app.fiftybar.divecurrent.data.api.ApiBlocked
import app.fiftybar.divecurrent.data.api.ApiCodeSent
import app.fiftybar.divecurrent.data.api.ApiDiver
import app.fiftybar.divecurrent.data.api.ApiEditablePlan
import app.fiftybar.divecurrent.data.api.ApiSiteHistory
import app.fiftybar.divecurrent.data.api.PlanBody
import app.fiftybar.divecurrent.data.api.ApiException
import app.fiftybar.divecurrent.data.api.ApiMe
import app.fiftybar.divecurrent.data.api.ApiPlanSummaries
import app.fiftybar.divecurrent.data.api.ApiReportSaved
import app.fiftybar.divecurrent.data.api.ApiReviews
import app.fiftybar.divecurrent.data.api.ApiScoreboard
import app.fiftybar.divecurrent.data.api.ApiSite
import app.fiftybar.divecurrent.data.api.ApiSiteTexts
import app.fiftybar.divecurrent.data.api.SiteTextsBody
import app.fiftybar.divecurrent.data.api.ApiPinMove
import app.fiftybar.divecurrent.data.api.PinMoveBody
import app.fiftybar.divecurrent.data.api.DiveCurrentApi
import app.fiftybar.divecurrent.data.api.FlagBody
import app.fiftybar.divecurrent.data.api.ReportRequest
import app.fiftybar.divecurrent.data.session.Session
import app.fiftybar.divecurrent.data.session.SessionStore

/** Thrown for a write that needs a diver when none is signed in (or the token stopped working). */
class SignedOutException : Exception("Sign in first.")

/**
 * Sign-in and the diver's own writes (API.md § Sign-in and writes). A 401 from the server means the token no longer
 * works, expired or ended by "Sign out everywhere", so the phone forgets it and the screens show signed out.
 */
class AccountRepository(private val api: DiveCurrentApi, val sessions: SessionStore) {
  suspend fun requestCode(email: String): ApiCodeSent = api.requestCode(email.trim())

  /** Signs in with the emailed code; a new diver also gives a nickname. */
  suspend fun signIn(email: String, code: String, nickname: String?, acceptTerms: Boolean = true): Session {
    val token = api.token(email.trim(), code.filter(Char::isDigit), nickname?.trim()?.takeIf { it.isNotEmpty() }, acceptTerms)
    val session = Session(token.token, token.nickname, token.expiresAt)
    sessions.set(session)
    return session
  }

  /** The diver's nickname and points; null when signed out. */
  suspend fun me(): ApiMe? {
    val session = sessions.current() ?: return null
    val me = authed { api.me(session.token) }
    // Signed out or in as someone else meanwhile: this answer is not theirs.
    if (sessions.current()?.token == session.token) sessions.remember(me.nickname, me.blocked.map { it.lowercase() }.toSet(), me.addedSiteIds.toSet())
    return me
  }

  /** The diver's own plans; null when signed out. */
  suspend fun myPlans(): ApiPlanSummaries? {
    val session = sessions.current() ?: return null
    return authed { api.myPlans(session.token) }
  }

  /** The diver's own plan for the editor. */
  suspend fun editablePlan(id: String): ApiEditablePlan {
    val session = sessions.current() ?: throw SignedOutException()
    return authed { api.editablePlan(session.token, id) }
  }

  /** Saves a new plan (`id` null) or the diver's own; answers with the plan's id. */
  suspend fun savePlan(id: String?, plan: PlanBody): String {
    val session = sessions.current() ?: throw SignedOutException()
    return authed { if (id == null) api.createPlan(session.token, plan).id else api.updatePlan(session.token, id, plan).id }
  }

  suspend fun deletePlan(id: String) {
    val session = sessions.current() ?: throw SignedOutException()
    authed { api.deletePlan(session.token, id) }
  }

  suspend fun fileReport(siteId: String, report: ReportRequest): ApiReportSaved {
    val session = sessions.current() ?: throw SignedOutException()
    return authed { api.fileReport(session.token, siteId, report) }
  }

  /**
   * The site's ratings and reviews, with the diver's own when signed in. A token that stopped working is forgotten and
   * the card is read signed out, so it still shows.
   */
  suspend fun reviews(siteId: String): ApiReviews = withTokenIfAny { api.reviews(siteId, it) }

  /** The site's text history; with the token, as the signed-in diver sees it (blocks, a moderator's taken-back ones). */
  suspend fun siteHistory(siteId: String): ApiSiteHistory = withTokenIfAny { api.siteHistory(siteId, it) }

  /** A scoreboard, with the diver's own row marked when signed in. */
  suspend fun scoreboard(board: String): ApiScoreboard = withTokenIfAny { api.scoreboard(board, it) }

  /** A diver's public page by nickname. */
  suspend fun diver(nickname: String): ApiDiver = withTokenIfAny { api.diver(nickname, it) }

  /** Saves About me; answers it as the server cleaned it. */
  suspend fun saveAbout(about: String): String = signedIn { api.saveAbout(it, about) }.about

  /** Renames the diver; the token keeps working, and the app's name for them changes at once. */
  suspend fun saveNickname(nickname: String): String {
    val saved = signedIn { api.saveNickname(it, nickname) }.nickname
    sessions.rename(saved)
    return saved
  }

  /**
   * A public read that marks the diver's own row: with the token when signed in, else without. A token that stopped
   * working is forgotten and the read is made signed out, so it still shows.
   */
  private suspend fun <T> withTokenIfAny(call: suspend (token: String?) -> T): T {
    val session = sessions.current() ?: return call(null)
    return try {
      authed { call(session.token) }
    } catch (_: SignedOutException) {
      call(null)
    }
  }

  suspend fun rate(siteId: String, score: Int): ApiReviews = signedIn { api.rate(it, siteId, score) }

  suspend fun removeRating(siteId: String): ApiReviews = signedIn { api.removeRating(it, siteId) }

  suspend fun saveReview(siteId: String, text: String): ApiReviews = signedIn { api.saveReview(it, siteId, text) }

  suspend fun addReviewPhoto(siteId: String, jpeg: ByteArray): ApiReviews = signedIn { api.addReviewPhoto(it, siteId, jpeg) }

  suspend fun removeReviewPhoto(siteId: String, photoId: String): ApiReviews = signedIn { api.removeReviewPhoto(it, siteId, photoId) }

  /** The edit form for a site's texts, with the diver's own edit (API.md § Site texts). */
  suspend fun siteTexts(siteId: String): ApiSiteTexts = signedIn { api.siteTexts(it, siteId) }

  suspend fun proposeSiteTexts(siteId: String, body: SiteTextsBody): ApiSiteTexts = signedIn { api.proposeSiteTexts(it, siteId, body) }

  suspend fun withdrawSiteEdit(siteId: String, editId: String): ApiSiteTexts = signedIn { api.withdrawSiteEdit(it, siteId, editId) }

  suspend fun pinMove(siteId: String): ApiPinMove = signedIn { api.pinMove(it, siteId) }

  suspend fun askPinMove(siteId: String, body: PinMoveBody): ApiPinMove = signedIn { api.askPinMove(it, siteId, body) }

  suspend fun withdrawPinMove(siteId: String, moveId: String): ApiPinMove = signedIn { api.withdrawPinMove(it, siteId, moveId) }

  /** Adds a site at a pin; the map and lists read it again. */
  suspend fun addSite(site: AddSiteBody): ApiSite = signedIn { api.addSite(it, site) }.site

  /** One photo for a site the diver added; answers with the site as it is now. */
  suspend fun addSitePhoto(siteId: String, jpeg: ByteArray): ApiSite = signedIn { api.addSitePhoto(it, siteId, jpeg) }.site

  /** Whether the signed-in diver added this site, so they may add its photos. False signed out or offline. */
  suspend fun addedSite(siteId: String): Boolean = siteViewer(siteId).first

  /**
   * For a site page: whether the signed-in diver added the site, and the nicknames (lower case) of divers they blocked,
   * whose notes and photos are hidden. False and empty signed out. When GET /api/v1/me fails (offline, a server error)
   * the last answer kept with the session stands in, so a site read from the phone's copy still hides a blocked adder.
   */
  suspend fun siteViewer(siteId: String): Pair<Boolean, Set<String>> {
    try {
      me()
    } catch (_: ApiException) {
      // The session keeps what the last answer said.
    } catch (_: SignedOutException) {
      return false to emptySet()
    }
    val session = sessions.current() ?: return false to emptySet()
    return (siteId in session.addedSiteIds) to session.blocked
  }

  private suspend fun <T> signedIn(call: suspend (token: String) -> T): T {
    val session = sessions.current() ?: throw SignedOutException()
    return authed { call(session.token) }
  }

  /**
   * The diver signed out (here or everywhere) or deleted the account: what their sign-in made private on the phone
   * (the plan copies' `isOwner`) goes. Not a token that expired or a 401: a guide whose sign-in lapses at sea keeps
   * the plans saved for the boat.
   */
  val signedOutByDiver: SharedFlow<Unit>
    get() = _signedOutByDiver
  private val _signedOutByDiver = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

  private fun endSession() {
    sessions.set(null)
    _signedOutByDiver.tryEmit(Unit)
  }

  /** Forgets the token on this phone only. */
  fun signOut() = endSession()

  /** Ends every session of the diver, the web's included, then forgets the token here. */
  suspend fun signOutEverywhere() {
    val session = sessions.current() ?: return
    try {
      api.signOutEverywhere(session.token)
    } catch (e: ApiException.Server) {
      if (!e.signedOut) throw e
    }
    endSession()
  }

  /** Reports content to the moderators (FlagBody: a review is its site and author, a site or a plan its id, a diver a nickname). */
  suspend fun report(body: FlagBody) = signedIn { api.flag(it, body) }

  /** Blocks or unblocks a diver: their reviews and photos are no longer shown to this one. */
  /** Blocks or unblocks a diver; the session's block list follows at once, so a site read offline agrees. */
  suspend fun block(nickname: String, blocked: Boolean): ApiBlocked {
    val answer = signedIn { api.block(it, nickname, blocked) }
    sessions.current()?.let { session ->
      val key = nickname.lowercase()
      sessions.remember(session.nickname, if (blocked) session.blocked + key else session.blocked - key, session.addedSiteIds)
    }
    return answer
  }

  /** Agrees to the content rules (/terms). */
  suspend fun acceptTerms() = signedIn { api.acceptTerms(it) }

  /** Deletes the account and its data on the server, then forgets the token here. Already gone reads as done. */
  suspend fun deleteAccount() {
    val session = sessions.current() ?: return
    try {
      api.deleteAccount(session.token)
    } catch (e: ApiException.Server) {
      if (!e.signedOut) throw e
    }
    endSession()
  }

  /**
   * A 401 forgets the token the call was made with, never a newer one: a request from before a sign-out and a new
   * sign-in that answers late must not sign the new diver out.
   */
  private suspend fun <T> authed(call: suspend () -> T): T {
    val token = sessions.current()?.token
    return try {
      call()
    } catch (e: ApiException.Server) {
      if (e.signedOut) {
        if (token != null && sessions.current()?.token == token) sessions.set(null)
        throw SignedOutException()
      }
      throw e
    }
  }
}
