package app.fiftybar.divecurrent.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import java.util.concurrent.Executors
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.MainCoroutineDispatcher
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain

/**
 * One thread for the view models and the test body, as the app's main thread is for the view models and the screens: an
 * answer is dealt with whole before the test looks, where Dispatchers.Unconfined would go on beside it on the network's
 * thread. [close] ends what the [open]ed view models still do, so nothing fails later in another test's name.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class MainThread : AutoCloseable {
  @Volatile private var thread: Thread? = null
  private val executor = Executors.newSingleThreadExecutor { run -> Thread(run, "test main").also { thread = it } }
  private val models = mutableListOf<ViewModel>()

  private inner class Main(private val eager: Boolean) : MainCoroutineDispatcher() {
    override val immediate: MainCoroutineDispatcher
      get() = if (eager) this else Main(eager = true)

    override fun isDispatchNeeded(context: CoroutineContext) = !eager || Thread.currentThread() !== thread

    override fun dispatch(context: CoroutineContext, block: Runnable) = executor.execute(block)
  }

  init {
    Dispatchers.setMain(Main(eager = false))
  }

  fun <T : ViewModel> open(model: T): T = model.also { models += it }

  fun test(body: suspend CoroutineScope.() -> Unit) = runBlocking(Dispatchers.Main) { body() }

  override fun close() {
    runBlocking { models.forEach { it.viewModelScope.coroutineContext.job.cancelAndJoin() } }
    Dispatchers.resetMain()
    executor.shutdown()
  }
}
