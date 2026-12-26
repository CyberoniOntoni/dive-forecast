package app.fiftybar.divecurrent.domain

import android.os.SystemClock
import kotlin.math.abs

/**
 * Now, for anything held against the forecast's hours. The phone's clock, until the server has told a phone set to the
 * wrong time what time it is (some resorts keep an hour of their own, and a phone set to it by hand is an hour off
 * everywhere); from then on the server's time, carried on by a clock that changing the phone's time does not move.
 */
object AppClock {
  /** The server's clock and the phone's may differ this much and still be right, ms. */
  private const val CLOSE_ENOUGH_MS = 2 * 60_000L

  private const val KEEP_AGAIN_MS = 30_000L

  /** What to add to [steady] to get the server's time; null while the phone's own clock is right. */
  @Volatile private var serverAhead: Long? = null

  internal var phone: () -> Long = System::currentTimeMillis
  internal var steady: () -> Long = SystemClock::elapsedRealtime

  /** Told what to keep for the app's next start, null for nothing: [restore] takes it back. */
  internal var keep: (Long?) -> Unit = {}

  /**
   * What an earlier start of the app learned, so a phone on the wrong time that opens the app without signal is still on
   * the right hour. Only within one boot of the phone: [steady] starts again with the next.
   */
  @Synchronized
  fun restore(ahead: Long?) {
    if (serverAhead == null) serverAhead = ahead
  }

  fun now(): Long = serverAhead?.let { it + steady() } ?: phone()

  /** The server's time in an answer that has just come in. */
  @Synchronized
  fun serverSaid(serverMs: Long) {
    val before = serverAhead
    val ahead = if (abs(serverMs - phone()) <= CLOSE_ENOUGH_MS) null else serverMs - steady()
    serverAhead = ahead
    // Not for the second or two each answer differs by.
    if (ahead == null || before == null || abs(ahead - before) > KEEP_AGAIN_MS) if (ahead != before) keep(ahead)
  }
}
