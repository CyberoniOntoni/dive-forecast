package app.fiftybar.divecurrent.domain

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class NetworkBackTest {
  @Test
  fun `tries at most three times while the load keeps failing`() = runTest {
    val tries = mutableListOf<Long>()
    retryAfterNetworkBack(stillFailing = { true }) { tries += currentTime }
    assertEquals(listOf(0L, 4_000L, 19_000L), tries)
  }

  @Test
  fun `stops once a load has worked`() = runTest {
    var failing = true
    var tries = 0
    retryAfterNetworkBack(stillFailing = { failing }) {
      tries++
      if (tries == 2) failing = false
    }
    assertEquals(2, tries)
  }

  @Test
  fun `does nothing when nothing is failing`() = runTest {
    var tries = 0
    retryAfterNetworkBack(stillFailing = { false }) { tries++ }
    assertEquals(0, tries)
  }

  @Test
  fun `each wait counts from the end of a slow try`() = runTest {
    val starts = mutableListOf<Long>()
    retryAfterNetworkBack(stillFailing = { true }) {
      starts += currentTime
      delay(10_000L)
    }
    assertEquals(listOf(0L, 14_000L, 39_000L), starts)
  }
}
