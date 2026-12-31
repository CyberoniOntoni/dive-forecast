package app.fiftybar.divecurrent.ui.map

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import app.fiftybar.divecurrent.domain.FlowDraw
import app.fiftybar.divecurrent.domain.MaldivesTime
import app.fiftybar.divecurrent.ui.theme.CurrentTheme

/**
 * The current-flow legend, as the web map's: "Current flow" and the hour drawn, a key to the four speed classes, and
 * the note (zoom in, loading, how far to trust it). Shown in the map key's panel (MapKey.kt), open, as in the web's
 * key; a tap on the title folds it.
 */
@Composable
fun FlowLegend(state: FlowUiState, modifier: Modifier = Modifier) {
  val colors = CurrentTheme.colors
  var folded by rememberSaveable { mutableStateOf(false) }
  val open = !folded
  Column(modifier, verticalArrangement = Arrangement.spacedBy(3.dp)) {
    Row(
      Modifier.heightIn(min = 32.dp)
        .clickable(role = Role.Button) { folded = !folded }
        .semantics { stateDescription = if (open) "Key shown" else "Key folded" },
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text("Current flow", style = MaterialTheme.typography.titleSmall)
      state.time?.let { Text("  ${MaldivesTime.dayLabel(it).substringBefore(' ')} ${MaldivesTime.clock(it)}", style = MaterialTheme.typography.bodySmall) }
      Text(if (open) "  ▾" else "  ▸", style = MaterialTheme.typography.bodySmall)
    }
    if (open) {
      FlowDraw.CLASSES.forEachIndexed { index, item ->
        Row(verticalAlignment = Alignment.CenterVertically) {
          PlanktonSwatch(index)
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

/** Where the motes of a swatch are, dp: as many as its class has water to stir, the first for all. */
private val SPECKS = listOf(34f to 5.5f, 22f to 7.5f, 13f to 4f, 28f to 2.5f, 38f to 8.5f, 17f to 9.5f, 31f to 9.5f, 8f to 7f, 25f to 4.8f)

/** Motes running right with their glow, as the map draws them: more, longer and brighter the faster the water (lib/flow-layer.ts buildLegend). */
@Composable
private fun PlanktonSwatch(index: Int) {
  val item = FlowDraw.CLASSES[index]
  val glow = Color(0xFF000000.toInt() or item.glow)
  val heart = Color(0xFF000000.toInt() or item.heart)
  Canvas(Modifier.size(40.dp, 12.dp)) {
    val middle = Offset(21.dp.toPx(), 6.dp.toPx())
    scale(1f, 1f / 3, middle) {
      val reach = 18.dp.toPx()
      drawCircle(Brush.radialGradient(listOf(glow.copy(alpha = 0.2f + 0.12f * index), glow.copy(alpha = 0f)), middle, reach), reach, middle)
    }
    val long = (3 + 3 * index).dp.toPx()
    for ((x, y) in SPECKS.take(3 + 2 * index)) {
      val head = Offset(x.dp.toPx(), y.dp.toPx())
      val tail = Offset(head.x - long, head.y)
      drawLine(Brush.horizontalGradient(listOf(glow.copy(alpha = 0f), glow), tail.x, head.x), tail, head, 1.dp.toPx())
      drawCircle(Brush.radialGradient(0.5f to heart, 1f to heart.copy(alpha = 0f), center = head, radius = 1.2.dp.toPx()), 1.2.dp.toPx(), head)
    }
  }
}
