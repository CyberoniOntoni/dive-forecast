package app.fiftybar.divecurrent.data.session

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * The signed-in diver on this phone. Only the nickname is ever shown; the email is not kept. [blocked] (nicknames,
 * lower case) and [addedSiteIds] are the last ones GET /api/v1/me gave, so a site read offline still hides what the
 * diver blocked.
 */
data class Session(
  val token: String,
  val nickname: String,
  val expiresAt: Long,
  val blocked: Set<String> = emptySet(),
  val addedSiteIds: Set<String> = emptySet(),
)

/** Where the session lives between launches. A fake in tests. */
interface SessionStorage {
  fun read(): Session?

  fun write(session: Session?)
}

/**
 * Shared prefs file "session", kept out of cloud backups and device transfers (res/xml/data_extraction_rules.xml,
 * backup_rules.xml), so a restored phone signs in again rather than carrying the token over.
 */
class PrefsSessionStorage(context: Context) : SessionStorage {
  private val prefs = context.getSharedPreferences("session", Context.MODE_PRIVATE)

  override fun read(): Session? {
    val token = prefs.getString("token", null) ?: return null
    val nickname = prefs.getString("nickname", null) ?: return null
    return Session(
      token,
      nickname,
      prefs.getLong("expiresAt", 0L),
      prefs.getStringSet("blocked", null)?.toSet().orEmpty(),
      prefs.getStringSet("addedSiteIds", null)?.toSet().orEmpty(),
    )
  }

  override fun write(session: Session?) {
    prefs
      .edit()
      .apply {
        if (session == null) clear()
        else
          putString("token", session.token)
            .putString("nickname", session.nickname)
            .putLong("expiresAt", session.expiresAt)
            .putStringSet("blocked", session.blocked)
            .putStringSet("addedSiteIds", session.addedSiteIds)
      }
      .apply()
  }
}

/** The session as a flow for the screens; an expired one reads as signed out. */
class SessionStore(private val storage: SessionStorage, private val now: () -> Long = System::currentTimeMillis) {
  private val _session = MutableStateFlow(storage.read()?.takeIf { it.expiresAt > now() })
  val session: StateFlow<Session?> = _session.asStateFlow()

  /** The live session, or null once it has expired. */
  fun current(): Session? {
    val session = _session.value ?: return null
    if (session.expiresAt > now()) return session
    set(null)
    return null
  }

  fun set(session: Session?) {
    storage.write(session)
    _session.value = session
  }

  /** The server has a new nickname for this diver (changed on the web). */
  fun rename(nickname: String) {
    val session = _session.value ?: return
    if (session.nickname != nickname) set(session.copy(nickname = nickname))
  }

  /** What GET /api/v1/me last said: the nickname, whom the diver blocked and the sites they added. */
  fun remember(nickname: String, blocked: Set<String>, addedSiteIds: Set<String>) {
    val session = _session.value ?: return
    val next = session.copy(nickname = nickname, blocked = blocked, addedSiteIds = addedSiteIds)
    if (next != session) set(next)
  }
}
