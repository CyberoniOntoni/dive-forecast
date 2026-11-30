package app.fiftybar.divecurrent.ui.components

import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext

/**
 * True when the phone's "Remove animations" (animator duration scale 0) is on. Decorative motion (flow streaks, bars
 * growing, the arrow's spring) then stops or jumps straight to its end; nothing the app says depends on motion.
 * Follows the setting while the app is open, as the web follows prefers-reduced-motion.
 */
@Composable
fun rememberReducedMotion(): Boolean {
  val context = LocalContext.current
  val resolver = context.contentResolver
  fun read() = Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
  var reduced by remember(context) { mutableStateOf(read()) }
  DisposableEffect(resolver) {
    val observer =
      object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) {
          reduced = read()
        }
      }
    resolver.registerContentObserver(Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, observer)
    onDispose { resolver.unregisterContentObserver(observer) }
  }
  return reduced
}
