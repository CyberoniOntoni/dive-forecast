package app.fiftybar.divecurrent.ui.site

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.fiftybar.divecurrent.BuildConfig
import app.fiftybar.divecurrent.ui.appAccount
import app.fiftybar.divecurrent.ui.appRepository
import app.fiftybar.divecurrent.ui.components.rememberSafeUriHandler
import app.fiftybar.divecurrent.ui.theme.CurrentTheme

/**
 * "Wrong pin?", as the web's card (components/PinMoveCard.tsx): the satellite map fills the screen above a short form.
 * Tap where the site really is, say how you know, and send it to the moderators; the diver who added the pin moves it
 * at once. Signed out, it offers sign-in.
 */
@Composable
fun PinMoveScreen(siteId: String, siteName: String, onBack: () -> Unit, onSignIn: () -> Unit) {
  val repository = appRepository()
  val account = appAccount()
  val viewModel: PinMoveViewModel = viewModel(key = "pin-move/$siteId") { PinMoveViewModel(siteId, repository, account) }
  val state by viewModel.state.collectAsStateWithLifecycle()
  val session by viewModel.session.collectAsStateWithLifecycle()
  val colors = CurrentTheme.colors
  val uri = rememberSafeUriHandler()
  var confirmLeave by remember { mutableStateOf(false) }
  val leave: () -> Unit = { if (state.dirty) confirmLeave = true else onBack() }
  BackHandler(enabled = state.busy || state.dirty) { if (!state.busy) confirmLeave = true }
  val form = state.form
  val waiting = form?.mine?.takeIf { it.status == "pending" }

  Column(Modifier.fillMaxSize().background(colors.ink)) {
    Row(
      Modifier.fillMaxWidth().statusBarsPadding().padding(start = 12.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
      RoundButton(onClick = { if (!state.busy) leave() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back to the site") }
      Column(Modifier.weight(1f)) {
        Text("Wrong pin?", style = MaterialTheme.typography.titleLarge, maxLines = 1, modifier = Modifier.semantics { heading() })
        Text(siteName, style = MaterialTheme.typography.bodyMedium, color = colors.mist, maxLines = 1, overflow = TextOverflow.Ellipsis)
      }
    }

    // Signed out, loading, or an account that may not ask: a card in place of the map and form.
    val blocked: (@Composable () -> Unit)? =
      when {
        session == null -> {
          {
            SurfaceCard {
              Text("Sign in to move a pin", style = MaterialTheme.typography.titleSmall)
              Text("It takes your email and a code we send you.", style = MaterialTheme.typography.bodyMedium, color = colors.mist)
              Button(onClick = onSignIn, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text("Sign in") }
            }
          }
        }
        form == null -> {
          {
            if (state.loading) Text("Loading…", style = MaterialTheme.typography.bodyMedium, color = colors.mist)
            state.error?.let {
              Text(it, color = colors.stop, style = MaterialTheme.typography.bodyMedium)
              OutlinedButton(onClick = viewModel::load, modifier = Modifier.heightIn(min = 48.dp)) { Text("Try again") }
            }
          }
        }
        form.needsTerms -> {
          {
            SurfaceCard {
              Text("Agree to the content rules", style = MaterialTheme.typography.titleSmall)
              Text(
                "Before you move a pin: no nudity, hate, harassment or spam. Posts that break the rules are removed and their divers banned.",
                style = MaterialTheme.typography.bodyMedium,
              )
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = viewModel::acceptTerms, enabled = !state.busy, modifier = Modifier.heightIn(min = 48.dp)) { Text("I agree") }
                TextButton(onClick = { uri.openUri("${BuildConfig.WEB_URL}/terms") }, modifier = Modifier.heightIn(min = 48.dp)) { Text("Read the rules") }
              }
            }
            state.error?.let { Text(it, color = colors.stop, style = MaterialTheme.typography.bodyMedium) }
          }
        }
        !form.canAsk -> {
          {
            SurfaceCard {
              Text("This account can't move pins", style = MaterialTheme.typography.titleSmall, color = colors.stop)
              Text("Write to support@50bar.app if you think that's a mistake.", style = MaterialTheme.typography.bodyMedium, color = colors.mist)
            }
          }
        }
        else -> null
      }
    if (blocked != null || form == null) {
      Column(Modifier.padding(16.dp).navigationBarsPadding(), verticalArrangement = Arrangement.spacedBy(12.dp)) { blocked?.invoke() }
      return@Column
    }

    PinPickMap(
      pin = form.pin,
      picked = state.picked,
      answer = form,
      onPick = viewModel::pick,
      label = "Satellite map of $siteName. Tap where the site really is.",
      modifier = Modifier.fillMaxWidth().weight(1f),
    )

    Column(
      Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(16.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      val status =
        when {
          state.done != null -> state.done
          waiting != null -> "Your request is waiting for a moderator. Tap the map to change it, or withdraw it."
          form.mine?.status == "approved" && form.mine.waitingForCatalog -> "A moderator approved your last move. The pin moves with the next catalog update."
          form.mine?.status == "rejected" -> "A moderator didn't take your last move" + (form.mine.rejectReason?.let { ": $it" } ?: ".")
          else -> null
        }
      status?.let {
        Text(it, style = MaterialTheme.typography.bodyMedium, color = colors.incoming, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
      }
      Text(
        state.summary?.let {
          if (state.approvedSpot) "The pin will move $it, to the green dot. The red ring is where it is now." else "New spot $it of the pin now (red ring)."
        }
          ?: "Tap the map where the site really is. The red ring is where the pin is now.",
        style = MaterialTheme.typography.bodyMedium,
        color = colors.mist,
      )
      if (!form.own && !form.moderator) {
        OutlinedTextField(
          value = state.note,
          onValueChange = viewModel::note,
          enabled = !state.busy,
          placeholder = { Text("How do you know? Dived it, GPS from the boat… (optional)", color = colors.dim) },
          keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
          singleLine = true,
          shape = RoundedCornerShape(14.dp),
          colors =
            OutlinedTextFieldDefaults.colors(
              focusedBorderColor = colors.incoming,
              unfocusedBorderColor = colors.line,
              cursorColor = colors.incoming,
            ),
          modifier = Modifier.fillMaxWidth(),
        )
      }
      (state.error ?: state.refusal)?.let {
        Text(it, color = colors.stop, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Assertive })
      }
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        if (waiting != null) {
          OutlinedButton(onClick = viewModel::withdraw, enabled = !state.busy, modifier = Modifier.heightIn(min = 48.dp)) { Text("Withdraw") }
        }
        Button(
          onClick = viewModel::send,
          enabled = !state.busy && state.picked != null && state.refusal == null && state.dirty,
          shape = RoundedCornerShape(18.dp),
          colors =
            ButtonDefaults.buttonColors(
              containerColor = colors.incoming,
              contentColor = colors.ink,
              disabledContainerColor = colors.deep,
              disabledContentColor = colors.dim,
            ),
          modifier = Modifier.weight(1f).height(52.dp),
        ) {
          Text(
            when {
              state.busy -> "Sending…"
              form.own || form.moderator -> "Move the pin"
              waiting != null -> "Update my request"
              else -> "Send to moderators"
            },
            style = MaterialTheme.typography.titleMedium,
          )
        }
      }
      Text(
        when {
          form.own -> "You added this pin, so it moves at once."
          form.moderator -> if (form.catalog) "You're a moderator: approved at once; a catalog pin moves with the next catalog update." else "You're a moderator: the pin moves at once."
          else -> "A moderator checks every move against the satellite image before the pin moves."
        },
        style = MaterialTheme.typography.bodySmall,
        color = colors.dim,
      )
    }
  }

  if (confirmLeave) {
    AlertDialog(
      onDismissRequest = { confirmLeave = false },
      title = { Text("Leave without sending?") },
      text = { Text("The spot you picked will be lost.") },
      confirmButton = {
        TextButton(
          onClick = {
            confirmLeave = false
            onBack()
          },
        ) { Text("Leave") }
      },
      dismissButton = { TextButton(onClick = { confirmLeave = false }) { Text("Keep it") } },
    )
  }
}
