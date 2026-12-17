package app.fiftybar.divecurrent.ui.map

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.fiftybar.divecurrent.domain.AtlasOverlay
import app.fiftybar.divecurrent.ui.theme.CurrentTheme

/**
 * The map key, as the web's phone layout (components/map-key.ts): one round "i" button under the top bar, and under it,
 * when opened, the legends of the overlays that are on (the Atlas keys and the current flow) and the map and data
 * credits. The sheltered-water legend stays on the map, as it is also that layer's hour picker.
 */
@Composable
fun MapKeyButton(open: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
  val colors = CurrentTheme.colors
  Box(
    modifier
      .size(44.dp)
      .clip(CircleShape)
      .background(if (open) colors.foam else colors.glass)
      .border(1.dp, colors.line, CircleShape)
      .clickable(role = Role.Button, onClick = onClick)
      .semantics {
        contentDescription = "Map key and credits"
        stateDescription = if (open) "Shown" else "Hidden"
      },
    contentAlignment = Alignment.Center,
  ) {
    InfoGlyph(if (open) colors.ink else colors.foam, 22.dp)
  }
}

/** A centred "i" drawn as a dot and a stem, so it sits in the middle of its button whatever the font. */
@Composable
private fun InfoGlyph(color: Color, size: Dp) {
  Canvas(Modifier.size(size)) {
    val unit = this.size.width / 24f
    drawCircle(color, radius = 1.6f * unit, center = Offset(12f * unit, 7f * unit))
    drawRoundRect(
      color,
      topLeft = Offset(10.75f * unit, 10.5f * unit),
      size = Size(2.5f * unit, 8f * unit),
      cornerRadius = CornerRadius(1.25f * unit),
    )
  }
}

/** The key's panel: each legend that is on, then the credits for what the map shows. */
@Composable
fun MapKeyPanel(
  layers: MapLayers,
  imagery: Boolean,
  atlasZoomedOut: Set<AtlasOverlay>,
  flow: FlowUiState,
  modifier: Modifier = Modifier,
  namesLoaded: Boolean = false,
) {
  val colors = CurrentTheme.colors
  Surface(modifier.widthIn(max = 280.dp), shape = RoundedCornerShape(14.dp), color = colors.glass, contentColor = colors.foam) {
    Column(
      Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()).padding(horizontal = 14.dp, vertical = 10.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      // In the web menu's order.
      for (overlay in MapOverlay.entries.mapNotNull { it.atlas }.filter { it in layers.atlas }) {
        AtlasLegend(overlay, zoomedOut = overlay in atlasZoomedOut)
        HorizontalDivider(color = colors.line)
      }
      if (layers.flow) {
        FlowLegend(flow)
        HorizontalDivider(color = colors.line)
      }
      // The credits are long: folded under their own title until a second tap opens them, again at each opening.
      var creditsOpen by remember { mutableStateOf(false) }
      Row(
        Modifier.fillMaxWidth()
          .heightIn(min = 36.dp)
          .clickable(role = Role.Button) { creditsOpen = !creditsOpen }
          .semantics { stateDescription = if (creditsOpen) "Shown" else "Folded" },
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text("Map and data credits", style = MaterialTheme.typography.titleSmall)
        Text(if (creditsOpen) "  ▾" else "  ▸", style = MaterialTheme.typography.bodySmall)
      }
      if (creditsOpen) {
        Text(layers.credits(imagery, namesLoaded).joinToString(". "), style = MaterialTheme.typography.bodySmall, color = colors.foam.copy(alpha = 0.85f))
      }
    }
  }
}
