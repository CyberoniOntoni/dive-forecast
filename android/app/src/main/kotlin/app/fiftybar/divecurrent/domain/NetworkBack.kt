package app.fiftybar.divecurrent.domain

import kotlinx.coroutines.delay

/** Tries after the network comes back: at once, then twice more while the load keeps failing (as the map's). */
val NETWORK_BACK_TRIES_MS: List<Long> = listOf(0L, 4_000L, 15_000L)

/**
 * After the phone comes back online: while [stillFailing], wait each of [waitsMs] in turn and [load] again. [load]
 * suspends until the try has finished, so each wait counts from the last try's end, not its start (a slow try that
 * hits a connect timeout does not swallow the next one).
 */
suspend fun retryAfterNetworkBack(
  stillFailing: () -> Boolean,
  waitsMs: List<Long> = NETWORK_BACK_TRIES_MS,
  load: suspend () -> Unit,
) {
  for (wait in waitsMs) {
    delay(wait)
    if (!stillFailing()) return
    load()
  }
}
