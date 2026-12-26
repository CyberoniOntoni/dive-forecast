package app.fiftybar.divecurrent.ui.map

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.fiftybar.divecurrent.domain.MapTime
import app.fiftybar.divecurrent.ui.theme.CurrentTheme
import kotlin.math.roundToInt

/**
 * The hour the map and the list show, as one row along the bottom edge: a tap opens a button per day and a slider for
 * the hour above it, so the row stays under the thumb. The web's is components/MapTimePicker.tsx.
 *
 * @param nowLabel what the row says while it shows now.
 * @param overList the list, not the map, is behind the row.
 * @param note what is still missing at the picked hour (other sites, a newer week, the flow); null when nothing is.
 */
@Composable
fun TimePicker(
  time: MapTime,
  nowLabel: String,
  note: String?,
  reducedMotion: Boolean,
  overList: Boolean,
  onOpen: (Boolean) -> Unit,
  onPick: (String?) -> Unit,
  onRetry: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val colors = CurrentTheme.colors
  val shape = RoundedCornerShape(26.dp)
  val label = time.shown?.let(time::label) ?: nowLabel
  Column(
    // Solid once open or over the list: badges or site names showing through would make it hard to read in sun.
    modifier.clip(shape).background(if (time.open || overList) colors.deep else colors.glass).border(1.dp, if (time.shown != null) colors.edge else colors.line, shape)
      // Its empty parts take touches too: a tap there must not open the site or pan the map behind.
      .pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent() } }
  ) {
    AnimatedVisibility(
      visible = time.open,
      enter = if (reducedMotion) EnterTransition.None else expandVertically(expandFrom = Alignment.Bottom) + fadeIn(),
      exit = if (reducedMotion) ExitTransition.None else shrinkVertically(shrinkTowards = Alignment.Bottom) + fadeOut(),
    ) {
      Column(Modifier.padding(start = 12.dp, end = 12.dp, top = 10.dp)) {
        if (time.length > 0) {
          DayButtons(time, onPick)
          HourSlider(time, onPick)
        }
        if (time.failed) WeekFailed(if (time.partial) "The other sites did not load." else "The other hours did not load.", onRetry)
        else if (time.length == 0 || (time.partial && time.updating)) WeekLoading(if (time.partial) "Loading the other sites…" else "Loading the week…")
      }
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
      Row(
        Modifier.weight(1f)
          .heightIn(min = 52.dp)
          .clickable(role = Role.Button, onClickLabel = if (time.open) "Close the time picker" else "Change the time") { onOpen(!time.open) }
          .semantics { stateDescription = if (time.open) "Open" else "Closed" }
          .padding(start = 16.dp, end = 14.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Icon(ClockIcon, contentDescription = null, tint = if (time.shown != null) colors.incoming else colors.mist, modifier = Modifier.size(20.dp))
        Column(Modifier.weight(1f)) {
          Text(label, style = MaterialTheme.typography.titleSmall, color = colors.foam, maxLines = 1, overflow = TextOverflow.Ellipsis)
          // The row for now names the place's time itself; a picked hour has it below, where a note on what is missing goes meanwhile.
          (note ?: "Maldives time".takeIf { time.shown != null })?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = colors.mist, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
        if (time.shown == null) Text(if (time.open) "Close" else "Change time", style = MaterialTheme.typography.labelLarge, color = colors.mist, maxLines = 1)
        Icon(if (time.open) DownIcon else UpIcon, contentDescription = null, tint = colors.mist, modifier = Modifier.size(18.dp))
      }
      if (time.shown != null) {
        TextButton(onClick = { onPick(null) }, modifier = Modifier.heightIn(min = 52.dp)) { Text("Back to now", color = colors.incoming, maxLines = 1) }
      }
    }
  }
}

@Composable
private fun WeekFailed(words: String, onRetry: () -> Unit) {
  Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 6.dp), verticalAlignment = Alignment.CenterVertically) {
    Text(words, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite })
    TextButton(onClick = onRetry) { Text("Try again", color = CurrentTheme.colors.incoming) }
  }
}

@Composable
private fun WeekLoading(words: String) {
  Row(
    Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 6.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    CircularProgressIndicator(color = CurrentTheme.colors.foam, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
    Text(words, style = MaterialTheme.typography.bodyMedium)
  }
}

/** The site page's day chips, sharing the width so a whole week shows without a scroll. */
@Composable
private fun DayButtons(time: MapTime, onPick: (String) -> Unit) {
  val colors = CurrentTheme.colors
  Row(Modifier.fillMaxWidth().selectableGroup()) {
    for (day in 0 until time.days) {
      val on = day == time.day
      Column(
        Modifier.weight(1f)
          .heightIn(min = 48.dp)
          .clip(RoundedCornerShape(12.dp))
          .background(if (on) colors.foam else Color.Transparent)
          .selectable(selected = on, role = Role.Tab) { onPick(time.onDay(day)) }
          .padding(vertical = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
      ) {
        Text(time.dayName(day), style = MaterialTheme.typography.labelMedium, color = if (on) colors.ink else colors.mist, maxLines = 1)
        Text(time.dayOfMonth(day), style = MaterialTheme.typography.labelSmall, color = if (on) colors.ink.copy(alpha = 0.6f) else colors.dim, maxLines = 1)
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HourSlider(time: MapTime, onPick: (String) -> Unit) {
  val colors = CurrentTheme.colors
  val span = time.span
  val last = (span.last - span.first).coerceAtLeast(0)
  // The thumb goes with the finger; the hour it is on is what the map shows.
  var dragged by remember(time.today, time.day) { mutableStateOf<Float?>(null) }
  Column(Modifier.padding(horizontal = 4.dp)) {
    Slider(
      value = dragged ?: (time.selected - span.first).toFloat(),
      onValueChange = {
        dragged = it
        onPick(time.hourAt(span.first + it.roundToInt()))
      },
      onValueChangeFinished = { dragged = null },
      valueRange = 0f..last.coerceAtLeast(1).toFloat(),
      steps = (last - 1).coerceAtLeast(0),
      enabled = last > 0,
      thumb = { Box(Modifier.size(THUMB).clip(CircleShape).background(colors.incoming).border(3.dp, colors.deep, CircleShape)) },
      track = { Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(colors.edge)) },
      modifier =
        Modifier.semantics {
          contentDescription = "Map hour"
          stateDescription = time.label(time.hourAt(time.selected))
        },
    )
    // Each hour's label sits under the thumb's spot for it: the thumb's middle runs half its width in from each end.
    BoxWithConstraints(Modifier.fillMaxWidth().padding(bottom = 2.dp).clearAndSetSemantics {}) {
      val run = maxWidth - THUMB
      for (hour in listOf(0, 6, 12, 18).filter { it <= last }) {
        Text(
          "%02d:00".format(java.util.Locale.ROOT, hour),
          style = MaterialTheme.typography.labelSmall,
          color = colors.dim,
          textAlign = if (hour == 0) TextAlign.Start else TextAlign.Center,
          maxLines = 1,
          softWrap = false,
          modifier = Modifier.width(LABEL).offset(x = if (hour == 0) 0.dp else THUMB / 2 + run * (hour / last.coerceAtLeast(1).toFloat()) - LABEL / 2),
        )
      }
    }
  }
}

private val THUMB = 26.dp
private val LABEL = 48.dp

private fun lines(name: String, block: androidx.compose.ui.graphics.vector.PathBuilder.() -> Unit): ImageVector =
  ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f)
    .path(stroke = SolidColor(Color.White), strokeLineWidth = 2f, strokeLineCap = StrokeCap.Round, pathBuilder = block)
    .build()

private val ClockIcon: ImageVector by lazy {
  lines("clock") {
    moveTo(21f, 12f)
    arcToRelative(9f, 9f, 0f, true, true, -18f, 0f)
    arcToRelative(9f, 9f, 0f, true, true, 18f, 0f)
    close()
    moveTo(12f, 7f)
    lineTo(12f, 12f)
    lineTo(15f, 14f)
  }
}

private val UpIcon: ImageVector by lazy {
  lines("up") {
    moveTo(6f, 15f)
    lineTo(12f, 9f)
    lineTo(18f, 15f)
  }
}

private val DownIcon: ImageVector by lazy {
  lines("down") {
    moveTo(6f, 9f)
    lineTo(12f, 15f)
    lineTo(18f, 9f)
  }
}
