package app.fiftybar.divecurrent

import androidx.navigation3.runtime.NavKey
import kotlinx.serialization.Serializable

/** The map with every site's current hour. */
@Serializable data object MapKey : NavKey

/** A site's forecast for the week. `reportAt`: a plan's dive time to start the report form on. `openAt`: the hour picked on the map. */
@Serializable data class SiteKey(val siteId: String, val reportAt: String? = null, val openAt: String? = null) : NavKey

/** Email-code sign-in; goes back once signed in. */
@Serializable data object SignInKey : NavKey

/** The signed-in diver's nickname, points and sign-out. */
@Serializable data object AccountKey : NavKey

/** The signed-in diver's plans, and a box to open a shared plan link. */
@Serializable data object PlansKey : NavKey

/** One plan by its share id. */
@Serializable data class PlanKey(val planId: String) : NavKey

/** The plan editor: the diver's own plan, or a new one when `planId` is null. */
@Serializable data class PlanEditKey(val planId: String? = null) : NavKey

/** Pick where to take the boat: a site from the list. */
@Serializable data object NavigatePickKey : NavKey

/**
 * Boat navigation to a site, or to a point picked on the map (`destinationId` "lat,lon", as the web's ?navigate=).
 * The name and position come along, so the screen starts at once.
 */
@Serializable data class NavigateKey(val destinationId: String, val name: String, val lat: Double, val lon: Double) : NavKey

/** "Add a dive site" at a pin long-pressed on the map. */
@Serializable data class AddSiteKey(val lat: Double, val lon: Double) : NavKey

/** "Suggest an edit" for a site's About the site and How to dive it; the name comes along for the title. */
@Serializable data class SiteTextsKey(val siteId: String, val siteName: String) : NavKey

/** "Wrong pin?": put a site's pin where the site really is, for a moderator to check; the name comes along for the title. */
@Serializable data class PinMoveKey(val siteId: String, val siteName: String) : NavKey

/** A site's text history: every approved edit still standing, as the web's /sites/<id>/history. */
@Serializable data class SiteHistoryKey(val siteId: String, val siteName: String) : NavKey

/** The scoreboard: reporters this month and all time, and divers who added sites. */
@Serializable data object ScoreboardKey : NavKey

/** A diver's public page, by nickname (the API never gives a diver id). */
@Serializable data class DiverKey(val nickname: String) : NavKey
