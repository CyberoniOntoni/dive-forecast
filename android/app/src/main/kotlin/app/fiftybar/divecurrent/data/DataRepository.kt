package app.fiftybar.divecurrent.data

import app.fiftybar.divecurrent.domain.AtlasIndex
import app.fiftybar.divecurrent.domain.PlaceNamesFile
import app.fiftybar.divecurrent.data.api.ApiBoatRoute
import app.fiftybar.divecurrent.data.api.ApiException
import app.fiftybar.divecurrent.data.api.ApiForecast
import app.fiftybar.divecurrent.data.api.ApiJson
import app.fiftybar.divecurrent.data.api.ApiPlanSites
import app.fiftybar.divecurrent.data.api.ApiNowcast
import app.fiftybar.divecurrent.data.api.ApiNowcastWeek
import app.fiftybar.divecurrent.data.api.ApiPlan
import app.fiftybar.divecurrent.data.api.ApiPlanLegs
import app.fiftybar.divecurrent.data.api.ApiRecentReports
import app.fiftybar.divecurrent.data.api.ApiSite
import app.fiftybar.divecurrent.data.api.ApiFlowField
import app.fiftybar.divecurrent.data.api.ApiFlowShapes
import app.fiftybar.divecurrent.data.api.ApiShelter
import app.fiftybar.divecurrent.data.api.ApiShelterPoint
import app.fiftybar.divecurrent.data.api.ApiShelterShapes
import app.fiftybar.divecurrent.data.api.ApiSites
import app.fiftybar.divecurrent.data.api.DiveCurrentApi
import app.fiftybar.divecurrent.data.api.SiteListAnswer
import app.fiftybar.divecurrent.data.db.CachedBody
import app.fiftybar.divecurrent.data.db.CachedBodyDao
import android.database.sqlite.SQLiteException
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException

/**
 * A body to show, fresh or from the phone's copy.
 *
 * @property savedAt when this phone received it (Unix ms).
 * @property offlineError set when the fetch failed and this is the last copy; its message can be shown.
 */
/** [kept] is false when a fresh body could not be kept (phone storage full): shown now, but no copy for offline use. */
data class Loaded<T>(val value: T, val savedAt: Long, val offlineError: ApiException? = null, val kept: Boolean = true) {
  val fromCache: Boolean
    get() = offlineError != null
}

/**
 * Network first, then the last copy. A fetch that works replaces the copy; one that fails falls back to it, and only
 * a failure with no copy at all reaches the caller as an exception. A 404 is never hidden behind an old copy: the
 * site is gone or hidden.
 */
class DataRepository(
  private val api: DiveCurrentApi,
  private val cache: CachedBodyDao,
  /** The signed-in diver's token, sent with the lists of sites: some hold pins only that diver sees. */
  private val token: () -> String? = { null },
  private val now: () -> Long = System::currentTimeMillis,
) {
  private val _sitesChanged = MutableStateFlow(0)
  private val _siteVersions = MutableStateFlow<Map<String, Int>>(emptyMap())

  /** Counts every change to the sites made on this phone (a site added, a site's texts live), so the map reads the list again. */
  val sitesChanged: StateFlow<Int> = _sitesChanged.asStateFlow()

  /**
   * Counts changes made on this phone per site (its texts went live), so that site's page reads it again. A count per
   * site, not the latest id alone: two changes close together must not hide the first.
   */
  val siteVersions: StateFlow<Map<String, Int>> = _siteVersions.asStateFlow()

  /** [siteId]: the one site that changed; null for a change to the list only, such as a new site. */
  fun markSitesChanged(siteId: String? = null) {
    if (siteId != null) _siteVersions.update { it + (siteId to (it[siteId] ?: 0) + 1) }
    _sitesChanged.update { it + 1 }
  }

  suspend fun sites(): Loaded<ApiSites> = loadList(Keys.SITES, ApiSites.serializer()) { api.sites(it) }

  suspend fun nowcast(): Loaded<ApiNowcast> = loadList(Keys.NOWCAST, ApiNowcast.serializer()) { api.nowcast(it) }

  /** Every site's hours for the map's time picker; the last copy serves offline, for as many of its hours as are left. */
  suspend fun nowcastWeek(): Loaded<ApiNowcastWeek> = loadList(Keys.NOWCAST_WEEK, ApiNowcastWeek.serializer()) { api.nowcastWeek(it) }

  suspend fun cachedNowcastWeek(): Loaded<ApiNowcastWeek>? = cached(Keys.NOWCAST_WEEK, ApiNowcastWeek.serializer(), null)

  suspend fun site(siteId: String): Loaded<ApiSite> = load(Keys.site(siteId), ApiSite.serializer()) { api.site(siteId).second }

  suspend fun forecast(siteId: String): Loaded<ApiForecast> =
    load(Keys.forecast(siteId), ApiForecast.serializer()) { api.forecast(siteId).second }

  /**
   * The site's recent reports. Only the answer to a fetch without a token is kept: the signed-in answer is the diver's
   * own (API.md: it may hold reports only they may see, and is never kept), so it is returned as it is, and when it
   * fails the shared copy stands in.
   */
  suspend fun reports(siteId: String, token: String? = null): Loaded<ApiRecentReports> =
    load(Keys.reports(siteId), ApiRecentReports.serializer(), keep = token == null) { api.reports(siteId, token).second }

  suspend fun cachedReports(siteId: String): Loaded<ApiRecentReports>? =
    cached(Keys.reports(siteId), ApiRecentReports.serializer(), null)

  /**
   * A plan and its legs, kept for offline use like the forecast: a plan is read on the boat, often out of signal. The
   * copy is per plan, whoever is signed in; it holds nothing private but `isOwner`.
   */
  suspend fun plan(id: String, token: String?): Loaded<ApiPlan> {
    // A fetch made with the old sign-in that answers after sign-out must not put its `isOwner` copy back.
    val generation = planGeneration
    return load("plan/$id", ApiPlan.serializer(), store = { body -> keepPlan(body, generation) }) { api.plan(id, token).second }
  }

  /** Bumped (under [planCopies]) each time the plan copies are dropped. */
  @Volatile private var planGeneration = 0
  private val planCopies = Mutex()

  private suspend fun keepPlan(body: CachedBody, generation: Int): Boolean =
    planCopies.withLock { generation == planGeneration && keep(body) }

  /**
   * Signed out (or the account deleted): the plan copies go, since each holds `isOwner` for whoever was signed in, and
   * a deleted account's plans are gone from the server too.
   */
  suspend fun dropPlanCopies() =
    planCopies.withLock {
      planGeneration++
      try {
        cache.deletePrefix("plan/")
      } catch (_: SQLiteException) {
        // Left; the next fetch of each plan replaces it.
      }
    }

  suspend fun cachedPlan(id: String): Loaded<ApiPlan>? = cached("plan/$id", ApiPlan.serializer(), null)

  suspend fun planLegs(id: String, dayIndex: Int): Loaded<ApiPlanLegs> =
    load("plan/$id/legs/$dayIndex", ApiPlanLegs.serializer()) { api.planLegs(id, dayIndex).second }

  /** The plan editor's site list, kept like every other read so the editor opens on the last copy when the server is slow. */
  suspend fun planSites(): Loaded<ApiPlanSites> = loadList(Keys.PLAN_SITES, ApiPlanSites.serializer()) { api.planSites(it) }

  /** A boat route, always from the server: it is about where the boat is now. */
  suspend fun boatRoute(fromLat: Double, fromLon: Double, to: String): ApiBoatRoute = api.boatRoute(fromLat, fromLon, to)

  /** The sheltered-water layer: always from the server, it is about one view and one hour. */
  suspend fun shelter(south: Double, west: Double, north: Double, east: Double, time: String?): ApiShelter =
    api.shelter(south, west, north, east, time)

  /** The current-flow animation's field for one hour: always from the server, it changes every hour. */
  suspend fun flowField(time: String): ApiFlowField = api.flowField(time)

  /**
   * An outline's flow walls (outline, islands, reef tops). They change only when the outlines or the Atlas reef tops
   * are redrawn, so a copy under [FLOW_SHAPES_FRESH_MS] old is used without asking, as the server's own cache keeps
   * them; an older one is fetched again, and stands in when that fails. A fetched body is read once (up to 280 kB).
   */
  suspend fun flowShapes(wayId: String): ApiFlowShapes {
    val key = Keys.flowShapes(wayId)
    cached(key, ApiFlowShapes.serializer(), null)?.takeIf { now() - it.savedAt in 0 until FLOW_SHAPES_FRESH_MS }?.let { return it.value }
    val (shapes, text) =
      try {
        api.flowShapes(wayId)
      } catch (e: ApiException) {
        if (e is ApiException.Server && e.code == "not_found") throw e
        return cached(key, ApiFlowShapes.serializer(), e)?.value ?: throw e
      }
    keep(CachedBody(key, text, now()))
    return shapes
  }

  /** An atoll's outline and islands; the map keeps them in memory once fetched (ShelterViewModel). */
  suspend fun shelterShapes(wayId: String): ApiShelterShapes = api.shelterShapes(wayId)

  /** The map's island and atoll names: kept like the forecast, so they show offline. */
  suspend fun placeNames(): PlaceNamesFile = placeNamesLoaded().value

  /**
   * The names file, saying whether it came from the phone's copy for want of signal, so the map can ask again later. A
   * copy under a day old is used as it is: the file changes only when the names are rebuilt, so opening the map does not
   * fetch it each time.
   */
  suspend fun placeNamesLoaded(): Loaded<PlaceNamesFile> {
    cached(Keys.PLACE_NAMES, PlaceNamesFile.serializer(), null)?.takeIf { now() - it.savedAt in 0 until PLACE_NAMES_FRESH_MS }?.let { return it }
    return load(Keys.PLACE_NAMES, PlaceNamesFile.serializer()) { api.placeNamesText() }
  }

  /** An Atlas overlay's tile list: kept like the forecast, so reef shapes draw offline. */
  suspend fun atlasIndex(folder: String): AtlasIndex =
    load(Keys.atlas(folder, "index.json"), AtlasIndex.serializer()) { api.atlasIndexText(folder) }.value

  /**
   * One Atlas tile's text. Each tile seen is kept (the three overlays are about 30 MB for the whole Maldives, far less
   * for what one diver looks at), so reef shapes once drawn draw again without signal.
   */
  suspend fun atlasTile(folder: String, file: String): String = loadText(Keys.atlas(folder, file)) { api.atlasTile(folder, file) }

  /** Whether the phone holds a copy under each key; for saving an area, so a static tile already kept is not fetched again. */
  suspend fun hasCopy(key: String): Boolean = copyOf(key) != null

  /** Drops the copies under [keys]: an offline area removed. A damaged cache file keeps them rather than crash. */
  suspend fun deleteCopies(keys: Collection<String>) {
    try {
      keys.chunked(CachedBodyDao.MAX_KEYS).forEach { cache.delete(it) }
    } catch (_: SQLiteException) {
      // Left; they only take room.
    }
  }

  /** About how much the copies under [keys] take on the phone, in bytes (their text, one byte a character). */
  suspend fun copySize(keys: Collection<String>): Long =
    try {
      keys.chunked(CachedBodyDao.MAX_KEYS).sumOf { cache.size(it) }
    } catch (_: SQLiteException) {
      0L
    }

  suspend fun shelterPoint(lat: Double, lon: Double, time: String): ApiShelterPoint = api.shelterPoint(lat, lon, time)

  /** The phone's copy only, for showing something while the first fetch runs. */
  suspend fun cachedSites(): Loaded<ApiSites>? = cached(Keys.SITES, ApiSites.serializer(), null)

  suspend fun cachedNowcast(): Loaded<ApiNowcast>? = cached(Keys.NOWCAST, ApiNowcast.serializer(), null)

  /** This site's own copy, else its row in the copy of the whole list. */
  suspend fun cachedSite(siteId: String): ApiSite? =
    cached(Keys.site(siteId), ApiSite.serializer(), null)?.value
      ?: cachedSites()?.value?.sites?.firstOrNull { it.id == siteId }

  suspend fun cachedForecast(siteId: String): Loaded<ApiForecast>? =
    cached(Keys.forecast(siteId), ApiForecast.serializer(), null)

  fun photoUrl(path: String): String = api.absolute(path)

  /** Network first, then the last copy, as [load], for a body kept as plain text. */
  private suspend fun loadText(key: String, fetch: suspend () -> String): String =
    fetchOrCopy(key, fetch) { error -> copyOf(key)?.json ?: throw error }

  /**
   * A list of sites as the diver signed in now sees it. One asked for before a sign-in or sign-out that lands after it is
   * asked for again, and one with pins only this diver sees is kept under a key of its own, so the next diver never gets it.
   */
  private suspend fun <T> loadList(key: String, serializer: KSerializer<T>, fetch: suspend (token: String?) -> SiteListAnswer<T>): Loaded<T> {
    var ownKey: String? = null
    return load(key, serializer, store = { body -> keep(ownKey?.let { body.copy(key = it) } ?: body) }) {
      var asked = token()
      var answer = fetch(asked)
      while (asked != token()) {
        asked = token()
        answer = fetch(asked)
      }
      ownKey = asked?.takeIf { !answer.shared }?.let { ownKey(key, it) }
      answer.text
    }
  }

  private suspend fun <T> load(
    key: String,
    serializer: KSerializer<T>,
    keep: Boolean = true,
    store: suspend (CachedBody) -> Boolean = ::keep,
    fetch: suspend () -> String,
  ): Loaded<T> {
    var savedAt = 0L
    var kept = true
    val text = fetchOrCopy(key, fetch, keep, store, onFresh = { at, ok -> savedAt = at; kept = ok }) { error -> return cached(key, serializer, error) ?: throw error }
    return Loaded(ApiJson.decodeFromString(serializer, text), savedAt, kept = kept)
  }

  /**
   * The one network-first rule: a fetch that works replaces the copy under [key] and is returned; any other failure
   * goes to [onFailure], which falls back to the copy. A 404 (`not_found`) is never hidden behind an old copy. With
   * [keep] false the answer is returned but not kept (one only this diver may see), and the copy is left as it is.
   */
  private suspend inline fun fetchOrCopy(
    key: String,
    noinline fetch: suspend () -> String,
    keep: Boolean = true,
    noinline store: suspend (CachedBody) -> Boolean = ::keep,
    onFresh: (savedAt: Long, kept: Boolean) -> Unit = { _, _ -> },
    onFailure: (ApiException) -> String,
  ): String {
    val text =
      try {
        fetch()
      } catch (e: ApiException) {
        if (e is ApiException.Server && e.code == "not_found") throw e
        return onFailure(e)
      }
    val savedAt = now()
    val kept = !keep || store(CachedBody(key, text, savedAt))
    onFresh(savedAt, kept)
    return text
  }

  /**
   * Keeps a fresh body. A phone with no room left (SQLiteFullException) or a damaged cache file must not turn a
   * fetch that worked into a crash: the body is still shown, only not kept for next time.
   */
  private suspend fun keep(body: CachedBody): Boolean =
    try {
      cache.put(body)
      true
    } catch (_: SQLiteException) {
      // Not kept; the next fetch tries again. An offline save counts it as missed (Loaded.kept).
      false
    }

  /** The copy under [key], or null when there is none or a damaged cache file cannot give it: no copy, not a crash. */
  private suspend fun copyOf(key: String): CachedBody? =
    try {
      cache.get(key)
    } catch (_: SQLiteException) {
      null
    }

  private suspend fun <T> cached(key: String, serializer: KSerializer<T>, error: ApiException?): Loaded<T>? {
    val own = if (key in LIST_KEYS) token()?.let { copyOf(ownKey(key, it)) } else null
    val body = listOfNotNull(own, copyOf(key)).maxByOrNull { it.savedAt } ?: return null
    val value =
      try {
        ApiJson.decodeFromString(serializer, body.json)
      } catch (_: SerializationException) {
        return null
      } catch (_: IllegalArgumentException) {
        return null
      }
    return Loaded(value, body.savedAt, error)
  }

  /** Where a list only the diver with this token may see is kept: by a digest, so the token itself is not. */
  private fun ownKey(key: String, token: String) = "$OWN_PREFIX${UUID.nameUUIDFromBytes(token.toByteArray())}/$key"

  /** Another diver, or none, is signed in: the lists kept for the last one alone go. */
  suspend fun dropOwnLists() {
    try {
      cache.deletePrefix(OWN_PREFIX)
    } catch (_: SQLiteException) {
      // Left; without that sign-in's token nothing reads them.
    }
  }

  /** The phone's copy keys, one per endpoint; an offline area lists the ones it saved. */
  object Keys {
    const val SITES = "sites"

    const val NOWCAST = "nowcast"

    const val NOWCAST_WEEK = "nowcast-week"

    const val PLAN_SITES = "plan-sites"

    fun site(id: String) = "site/$id"

    fun forecast(id: String) = "forecast/$id"

    /** Only answers fetched without a token. Not "reports/": copies kept under that key may hold a signed-in answer. */
    fun reports(id: String) = "reports-public/$id"

    fun atlas(folder: String, file: String) = "atlas/$folder/$file"

    const val PLACE_NAMES = "place-names"

    fun flowShapes(wayId: String) = "flow-shapes/$wayId"
  }

  companion object {
    private const val OWN_PREFIX = "own/"

    /** The lists of sites, the only bodies that may be one diver's own ([loadList]). */
    private val LIST_KEYS = setOf(Keys.SITES, Keys.NOWCAST, Keys.NOWCAST_WEEK, Keys.PLAN_SITES)

    /** As long as the server says the shapes keep (Cache-Control max-age, a day), so a redrawn outline reaches the phone as soon. */
    const val FLOW_SHAPES_FRESH_MS = 24 * 3_600_000L

    /** How long the phone's copy of the place names is used without asking the server. */
    const val PLACE_NAMES_FRESH_MS = 24 * 3_600_000L
  }
}
