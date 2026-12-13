package app.fiftybar.divecurrent.ui.components

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler

/**
 * The screen's UriHandler, but one that never crashes: Compose's turns "no app can open this" (a mailto: link on a
 * phone with no mail app) into an IllegalArgumentException. Then a toast says what could not be opened.
 */
@Composable
fun rememberSafeUriHandler(): UriHandler {
  val inner = LocalUriHandler.current
  val context = LocalContext.current
  return remember(inner, context) {
    object : UriHandler {
      override fun openUri(uri: String) {
        try {
          inner.openUri(uri)
        } catch (_: IllegalArgumentException) {
          cannotOpen(context, uri)
        } catch (_: ActivityNotFoundException) {
          cannotOpen(context, uri)
        }
      }
    }
  }
}

/** startActivity that says so instead of crashing when no app takes the intent. */
fun Context.startActivitySafely(intent: Intent) {
  try {
    startActivity(intent)
  } catch (_: ActivityNotFoundException) {
    Toast.makeText(this, "No app on this phone can open that.", Toast.LENGTH_LONG).show()
  }
}

private fun cannotOpen(context: Context, uri: String) {
  val what = uri.removePrefix("mailto:")
  val line = if (uri.startsWith("mailto:")) "No mail app on this phone. Write to $what." else "No app on this phone can open $what."
  Toast.makeText(context, line, Toast.LENGTH_LONG).show()
}
