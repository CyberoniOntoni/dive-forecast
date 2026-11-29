package app.fiftybar.divecurrent.ui.site

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import app.fiftybar.divecurrent.data.AccountRepository
import app.fiftybar.divecurrent.data.api.ApiDiffPart
import app.fiftybar.divecurrent.data.api.ApiException
import app.fiftybar.divecurrent.data.api.ApiSiteHistory
import app.fiftybar.divecurrent.data.api.ApiSiteRevision
import app.fiftybar.divecurrent.data.api.ApiTextChange
import app.fiftybar.divecurrent.ui.appAccount
import app.fiftybar.divecurrent.ui.theme.CurrentTheme
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class SiteHistoryUiState(val history: ApiSiteHistory? = null, val loading: Boolean = true, val error: String? = null)

class SiteHistoryViewModel(private val siteId: String, private val account: AccountRepository) : ViewModel() {
  private val _state = MutableStateFlow(SiteHistoryUiState())
  val state: StateFlow<SiteHistoryUiState> = _state.asStateFlow()

  init {
    viewModelScope.launch {
      _state.value =
        try {
          SiteHistoryUiState(history = account.siteHistory(siteId), loading = false)
        } catch (e: ApiException) {
          val gone = e is ApiException.Server && e.code == "not_found"
          SiteHistoryUiState(loading = false, error = if (gone) "This site is no longer on the map." else e.message)
        }
    }
  }
}

/**
 * The site's text history, as the web's /sites/<id>/history: every approved edit of About the site and How to dive it
 * still standing, newest first, each with what it changed word by word and who wrote it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SiteHistoryScreen(siteId: String, siteName: String, onBack: () -> Unit) {
  val account = appAccount()
  val viewModel: SiteHistoryViewModel = viewModel(key = "site-history/$siteId") { SiteHistoryViewModel(siteId, account) }
  val state by viewModel.state.collectAsStateWithLifecycle()
  val colors = CurrentTheme.colors

  Scaffold(
    containerColor = colors.ink,
    topBar = {
      TopAppBar(
        title = { Text("History of ${state.history?.siteName?.ifBlank { null } ?: siteName}", maxLines = 1, overflow = TextOverflow.Ellipsis) },
        navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
        colors = TopAppBarDefaults.topAppBarColors(containerColor = colors.ink, titleContentColor = colors.foam),
      )
    },
  ) { padding ->
    Column(
      Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      if (state.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
      state.error?.let { Text(it, color = colors.stop, style = MaterialTheme.typography.bodyMedium) }
      val history = state.history ?: return@Column
      Text(
        "Divers write these texts together; a moderator reads every edit before it shows." + if (history.revisions.isEmpty()) " No edits yet." else "",
        style = MaterialTheme.typography.bodyMedium,
        color = colors.foam.copy(alpha = 0.8f),
      )
      for (revision in history.revisions) RevisionCard(revision)
      if (history.startedWith.isNotEmpty()) {
        Text(
          "Before any edit: ${history.startedWith.joinToString(" and ")} from the site's first entry.",
          style = MaterialTheme.typography.bodySmall,
          color = colors.foam.copy(alpha = 0.7f),
        )
      }
    }
  }
}

@Composable
private fun RevisionCard(revision: ApiSiteRevision) {
  val colors = CurrentTheme.colors
  Card(
    shape = RoundedCornerShape(16.dp),
    colors = CardDefaults.cardColors(containerColor = colors.deep, contentColor = colors.foam),
    border = BorderStroke(1.dp, colors.line),
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Text(
        buildAnnotatedString {
          withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(revision.nickname ?: "A former diver") }
          append(" · ${revisionTime(revision.at)}")
          if (revision.reverted) append(" · taken back by a moderator")
        },
        style = MaterialTheme.typography.bodyMedium,
      )
      Column(Modifier.alpha(if (revision.reverted) 0.6f else 1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (change in revision.changes) ChangeBlock(change)
      }
    }
  }
}

/** One text's change: removed words struck through, added ones underlined, so it reads without colour too. */
@Composable
private fun ChangeBlock(change: ApiTextChange) {
  val colors = CurrentTheme.colors
  Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
    Text(
      (change.label.ifBlank { change.field } + if (change.cleared) " · cleared" else "").uppercase(),
      style = MaterialTheme.typography.labelSmall,
      color = colors.foam.copy(alpha = 0.7f),
    )
    val text = diffText(change.diff, added = colors.incoming, removed = colors.outgoing, faint = colors.foam.copy(alpha = 0.7f))
    Text(
      if (text.isEmpty()) AnnotatedString("(empty)") else text,
      style = MaterialTheme.typography.bodyMedium,
      color = colors.foam.copy(alpha = 0.9f),
      modifier =
        Modifier.fillMaxWidth()
          .background(colors.ink.copy(alpha = 0.6f), RoundedCornerShape(8.dp))
          .padding(10.dp)
          .semantics { contentDescription = diffWords(change.diff) },
    )
  }
}

/** The diff as styled text: added words underlined on a tint of [added], removed ones struck through on [removed]. */
internal fun diffText(parts: List<ApiDiffPart>, added: Color, removed: Color, faint: Color): AnnotatedString = buildAnnotatedString {
  for (part in parts) {
    when (part.kind) {
      "added" -> withStyle(SpanStyle(textDecoration = TextDecoration.Underline, background = added.copy(alpha = 0.2f))) { append(part.text) }
      "removed" -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough, background = removed.copy(alpha = 0.2f), color = faint)) { append(part.text) }
      else -> append(part.text)
    }
  }
}

/** What a screen reader says for a diff: the changes named, as the web's aria labels do. */
internal fun diffWords(parts: List<ApiDiffPart>): String =
  parts.joinToString("") { part ->
    when (part.kind) {
      "added" -> " added: ${part.text.trim()}. "
      "removed" -> " removed: ${part.text.trim()}. "
      else -> part.text
    }
  }.trim()

/** "2026-11-25 04:12 UTC", as the web's history page says it. */
internal fun revisionTime(at: String): String = if (at.length >= 16) "${at.take(16).replace('T', ' ')} UTC" else at
