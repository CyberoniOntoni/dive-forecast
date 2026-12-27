package app.fiftybar.divecurrent

import android.app.Application
import android.provider.Settings
import app.fiftybar.divecurrent.domain.AppClock
import app.fiftybar.divecurrent.data.AccountRepository
import app.fiftybar.divecurrent.data.DataRepository
import app.fiftybar.divecurrent.data.api.DiveCurrentApi
import app.fiftybar.divecurrent.data.db.CacheDatabase
import app.fiftybar.divecurrent.data.session.PrefsSessionStorage
import app.fiftybar.divecurrent.data.session.SessionStore
import app.fiftybar.divecurrent.data.MapLibreOfflineImagery
import app.fiftybar.divecurrent.data.OfflineAreas
import app.fiftybar.divecurrent.ui.map.SENTINEL2_MAX_ZOOM
import app.fiftybar.divecurrent.ui.map.SENTINEL2_MIN_ZOOM
import app.fiftybar.divecurrent.ui.map.SENTINEL2_STYLE
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import org.maplibre.android.MapLibre
import org.maplibre.android.offline.OfflineManager

/** Holds the app's repositories. No DI framework: there is one of each and nothing to swap at run time. */
class DiveCurrentApp : Application() {
  lateinit var repository: DataRepository
    private set

  lateinit var account: AccountRepository
    private set

  lateinit var offline: OfflineAreas
    private set

  /** Work that outlives a screen: saving an atoll goes on when the diver leaves the map. */
  private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

  override fun onCreate() {
    super.onCreate()
    MapLibre.getInstance(this)
    // Map tiles a diver has looked at stay on the phone for the boat, up to this much; the oldest go first. Esri's and
    // OpenStreetMap's terms allow keeping what was viewed, not downloading an area ahead of time.
    OfflineManager.getInstance(this).setMaximumAmbientCacheSize(MAP_CACHE_BYTES, null)
    keepClock()
    val api = DiveCurrentApi(BuildConfig.API_BASE_URL, onServerTime = AppClock::serverSaid)
    val sessions = SessionStore(PrefsSessionStorage(this))
    repository = DataRepository(api, CacheDatabase.create(this).bodies(), token = { sessions.current()?.token })
    account = AccountRepository(api, sessions)
    // A region's zooms are the map's: its 256 px tiles are a zoom deeper, so the region starts a zoom early to take in
    // the server's coarsest tiles (zoom 8), drawn when the map is out at about 7 to see a whole atoll.
    val imagery = MapLibreOfflineImagery(this, SENTINEL2_STYLE, SENTINEL2_MIN_ZOOM - 1.0, SENTINEL2_MAX_ZOOM.toDouble())
    offline = OfflineAreas(repository, File(filesDir, "offline-areas.json"), appScope, imagery)
    offline.refreshStale()
    // Signed out, signed out everywhere, or the account deleted: the phone's plan copies were that diver's.
    appScope.launch { account.signedOutByDiver.collect { repository.dropPlanCopies() } }
    // Another diver, or none: the map reads the sites again, as that one sees them.
    appScope.launch { sessions.session.map { it?.token }.distinctUntilChanged().drop(1).collect { repository.dropOwnLists(); repository.markSitesChanged() } }
  }

  /** The server's time as [AppClock] learned it, for the next start in the same boot of the phone. */
  private fun keepClock() {
    val prefs = getSharedPreferences("clock", MODE_PRIVATE)
    val boot = Settings.Global.getInt(contentResolver, Settings.Global.BOOT_COUNT, -1)
    if (boot < 0) return
    if (prefs.getInt("boot", -1) == boot && prefs.contains("ahead")) AppClock.restore(prefs.getLong("ahead", 0))
    AppClock.keep = { ahead ->
      prefs.edit().putInt("boot", boot).apply { if (ahead == null) remove("ahead") else putLong("ahead", ahead) }.apply()
    }
  }

  private companion object {
    const val MAP_CACHE_BYTES = 512L * 1024 * 1024
  }
}
