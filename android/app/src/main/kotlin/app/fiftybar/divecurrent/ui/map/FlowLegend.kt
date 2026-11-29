package app.fiftybar.divecurrent.ui.map

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import app.fiftybar.divecurrent.domain.FlowDraw
import app.fiftybar.divecurrent.domain.MaldivesTime
import app.fiftybar.divecurrent.ui.theme.CurrentTheme

/**
 * The current-flow legend, as the web map's: "Current flow" and the hour drawn, a key to the four speed classes, and
 * the note (zoom in, loading, how far to trust it). Folded from the start, as on the web's phone layout: a tap on the
 * title opens it.
 */
@Composable
fun FlowLegend(state: FlowUiState, modifier: Modifier = Modifier) {
  val colors = CurrentTheme.colors
  var open by rememberSaveable { mutableStateOf(false) }
  Surface(modifier, shape = RoundedCornerShape(12.dp), color = colors.glass, contentColor = colors.foam) {
    Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
      Row(
        Modifier.heightIn(min = 32.dp)
          .clickable(role = Role.Button) { open = !open }
          .semantics { stateDescription = if (open) "Key shown" else "Key folded" },
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text("Current flow", style = MaterialTheme.typography.titleSmall)
        state.time?.let { Text("  ${MaldivesTime.dayLabel(it).substringBefore(' ')} ${MaldivesTime.clock(it)}", style = MaterialTheme.typography.bodySmall) }
        Text(if (open) "  ▾" else "  ▸", style = MaterialTheme.typography.bodySmall)
      }
      if (open) {
        for (item in FlowDraw.CLASSES) {
          Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
              Modifier.width(18.dp)
                .height((item.widthDp + 1f).dp)
                // At the trail head's own strength, as the map draws it: slack fainter than mild, so the two pale classes part.
                .background(Color(0xFF000000.toInt() or item.rgb).copy(alpha = (item.alpha + 0.2f).coerceAtMost(1f)), RoundedCornerShape(1.dp))
            )
            Text(item.label, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(start = 8.dp))
          }
        }
        state.note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = colors.foam.copy(alpha = 0.8f)) }
      } else if (state.note != null && state.note != FlowDraw.NOTE) {
        // Folded, it still says why nothing moves.
        Text(state.note, style = MaterialTheme.typography.bodySmall, color = colors.foam.copy(alpha = 0.8f))
      }
    }
  }
}
