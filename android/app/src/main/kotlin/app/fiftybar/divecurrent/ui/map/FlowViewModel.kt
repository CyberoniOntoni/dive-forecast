package app.fiftybar.divecurrent.ui.map

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.fiftybar.divecurrent.data.DataRepository
import app.fiftybar.divecurrent.data.api.ApiException
import app.fiftybar.divecurrent.data.api.ApiFlowAtoll
import app.fiftybar.divecurrent.data.api.ApiFlowBox
import app.fiftybar.divecurrent.data.api.ApiFlowField
import app.fiftybar.divecurrent.data.api.ApiFlowOcean
import app.fiftybar.divecurrent.data.api.ApiFlowShapes
import app.fiftybar.divecurrent.domain.FlowBeside
import app.fiftybar.divecurrent.domain.FlowChannel
import app.fiftybar.divecurrent.domain.FlowDraw
import app.fiftybar.divecurrent.domain.FlowField
import app.fiftybar.divecurrent.domain.FlowRaster
import app.fiftybar.divecurrent.domain.FlowShapes
import app.fiftybar.divecurrent.domain.FlowVector
import app.fiftybar.divecurrent.domain.FlowView
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class FlowUiState(
  /** The rasters the particles drift through: each atoll near the view, then the open sea between them. */
  val rasters: List<FlowRaster> = emptyList(),
  /** The Maldives wall hour drawn. */
  val time: String? = null,
  /** The legend's line: zoom in, loading, unavailable, or how far to trust it. */
  val note: String? = null,
  /** [time] has no flow yet: it is on its way ([FlowWait.Loading]) or did not come. Null once it is drawn or not wanted. */
  val wait: FlowWait? = null,
  /** Some of the rasters near the view are still being made: a new view waits a moment for them. */
  val building: Boolean = false,
)

enum class FlowWait {
  Loading,
  Unavailable,
}

/** Where the flow comes from: [DataRepository], or a fake in the tests. */
interface FlowSource {
  suspend fun flowField(time: String): ApiFlowField

  suspend fun flowShapes(wayId: String): ApiFlowShapes
}

/**
 * The "Current flow" layer, as the web map's (lib/flow-layer.ts): one hour's flow from GET /api/v1/flow, at the pins'
 * hour and with each pin's arrow, built into a raster per atoll near the view (domain/FlowField.kt, off the main
 * thread) plus one for the open sea.
 *
 * Nothing is loaded or built while the map is out of sight ([setVisible]: the app in the background, the list or
 * another screen over the map). A field with atolls left out, or a failed load, is asked for again a few times, less
 * often each time, then only when the map moves, as the web's; a complete field is asked for again on a move after
 * [RELOAD_MS], as the server's may have been refreshed.
 */
class FlowViewModel(
  private val source: FlowSource,
  private val buildDispatcher: CoroutineDispatcher = Dispatchers.Default,
  private val clock: () -> Long = { System.nanoTime() / 1_000_000 },
) : ViewModel() {
  private val _state = MutableStateFlow(FlowUiState())
  val state: StateFlow<FlowUiState> = _state.asStateFlow()

  /** One atoll's raster and what it was built from, so a new field or new arrows keep it when its own part is the same. */
  private class Built(val raster: FlowRaster, val atoll: ApiFlowAtoll, val gates: List<FlowChannel>, val beside: FlowBeside)

  private var on = false
  private var visible = true
  private var view: MapViewBox? = null
  private var time: String? = null
  private var arrows: Map<String, FlowVector> = emptyMap()
  private var field: ApiFlowField? = null
  /** Every atoll's ring points in [field]: the open sea's current, and each raster's sea round its outline. */
  private var ocean: List<ApiFlowOcean> = emptyList()
  /** When the last load for this hour came back or failed ([clock]); 0 before the first. */
  private var askedAt = 0L
  /**
   * The hours whose loads are on the way, those since left included: a request cannot be called back, and the server
   * makes a new hour to the end, so they count towards [MAX_LOADS] and an hour come back to waits for its own.
   */
  private val onTheWay = HashSet<String>()
  /** Runs while a picked hour settles: a slider on the move passes many hours, and only the one it stops on is asked for. */
  private var settle: Job? = null
  /** The wait before the next try after a failed or partial load; while it runs, a map move does not ask again. */
  private var retry: Job? = null
  /** Tries made on a timer since the last complete field; past [AUTO_RETRIES] only a map move asks again. */
  private var retries = 0
  /**
   * The one build under way. It reads the field, arrows and view afresh for each atoll, so it is never stopped for a
   * new one (a raster's work cannot be stopped half way, so it would only run twice): a raster whose inputs changed
   * while it was built is not kept, and the next pass builds it again.
   */
  private var build: Job? = null
  /** Rasters built for the current field and arrows, by way id. */
  private val built = HashMap<String, Built>()
  private var sea: FlowRaster? = null
  /** The field [sea] was built for, compared by identity. */
  private var seaFor: ApiFlowField? = null
  private val shapes = HashMap<String, FlowShapes>()
  /** Outline boxes from the shapes, for an atoll the field sends no box for. */
  private val shapeBoxes = HashMap<String, ApiFlowBox>()
  /** Outlines whose shapes failed to load last time they were asked for: the legend says so while one is near. */
  private val shapesFailed = HashSet<String>()
  /**
   * Way ids whose outline failed to load during this pass of the build, so the pass moves on instead of asking again.
   * Cleared when a pass starts and when the map settles on a new view.
   */
  private val failedThisPass = HashSet<String>()

  fun setOn(value: Boolean) {
    if (on == value) return
    on = value
    if (!value) {
      stopWork()
      // The rasters are large: a layer switched off lets them go; the outlines stay for when it comes back.
      field = null
      ocean = emptyList()
      askedAt = 0L
      retries = 0
      built.clear()
      sea = null
      seaFor = null
      _state.value = FlowUiState()
    } else refresh()
  }

  /**
   * Whether the map can be seen: false with the app in the background or the list or another screen over the map.
   * Out of sight nothing is fetched or built; what was built stays for when the map shows again.
   */
  fun setVisible(value: Boolean) {
    if (visible == value) return
    visible = value
    // A raster under way is left to finish and is kept (its work cannot be stopped half way); the build stops before
    // the next atoll, so a quick look at the list builds nothing twice.
    if (!value) stopWork(stopBuild = false) else refresh()
  }

  private fun stopWork(stopBuild: Boolean = true) {
    retry?.cancel()
    // A raster being built finishes even so; the next build waits for it.
    if (stopBuild) build?.cancel()
  }

  /** The pins' hour and their arrows; null while the map has no current hour (offline with an old copy). */
  fun setHour(nextTime: String?, nextArrows: Map<String, FlowVector>) {
    val previous = time
    val changedTime = nextTime != previous
    val changedArrows = nextArrows != arrows
    time = nextTime
    arrows = nextArrows
    if (changedTime) {
      val passing = previous != null && nextTime != null
      settle?.cancel()
      settle = if (passing) viewModelScope.launch { delay(SETTLE_MS); settle = null; refresh() } else null
      retry?.cancel()
      field = null
      ocean = emptyList()
      askedAt = 0L
      retries = 0
      built.clear()
      sea = null
      seaFor = null
      // The last hour's particles stop now, as the web's do: a slow or failed load must not leave them drifting
      // under this hour's legend.
      _state.value = FlowUiState()
    } else if (changedArrows) {
      field?.let { keepUnchanged(it) }
    }
    if (changedTime || changedArrows) refresh()
  }

  /** The map settled on a new view. */
  fun onView(next: MapViewBox) {
    if (next != view) failedThisPass.clear()
    view = next
    refresh()
  }

  /**
   * After a move, a new hour or arrows, or the map coming back into sight; [afterLoad] after a load came back, which
   * asks for nothing more itself (the retry timer, if any, already does), so a field that stays partial past
   * [AUTO_RETRIES] is not asked for again on its own.
   */
  private fun refresh(afterLoad: Boolean = false) {
    if (!on || !visible) return
    val box = view ?: return
    val hour = time
    if (hour == null) {
      _state.value = FlowUiState(note = "The flow shows the current hour: it needs signal.")
      return
    }
    if (box.zoom < FlowDraw.MIN_ZOOM) {
      _state.update { it.copy(rasters = emptyList(), note = "Zoom in on an atoll to see it.", wait = null) }
      return
    }
    val current = field
    if (current == null && (settle != null || busy(hour))) {
      sayLoading(hour)
      return
    }
    val idle = !afterLoad && !busy(hour) && retry?.isActive != true
    val since = clock() - askedAt
    if (current == null || current.time != hour) {
      // After a failed load the next try waits its turn, however often the map moves meanwhile; a turn cut short by
      // the map going out of sight is taken up again for the time it had left.
      if (idle) askSoon(hour, since)
      return
    }
    if (idle) {
      if (partial(current)) askSoon(hour, since) else if (since >= RELOAD_MS) loadField(hour)
    }
    buildVisible()
  }

  private fun partial(current: ApiFlowField) = current.atolls.isEmpty() || current.missing > 0

  /** Loads now if the last try for [hour] was [since] ms ago or more than [RETRY_MS], else once the rest has passed. */
  private fun askSoon(hour: String, since: Long) {
    if (askedAt == 0L || since >= RETRY_MS) {
      loadField(hour)
      return
    }
    retry?.cancel()
    retry =
      viewModelScope.launch {
        delay(RETRY_MS - since)
        if (!on || !visible || time != hour) return@launch
        loadField(hour)
      }
  }

  private fun busy(hour: String) = hour in onTheWay || onTheWay.size >= MAX_LOADS

  private fun sayLoading(hour: String) = _state.update { it.copy(time = hour, note = "Loading the flow…", wait = FlowWait.Loading) }

  private fun loadField(hour: String) {
    if (busy(hour)) return
    if (field == null) sayLoading(hour)
    onTheWay += hour
    viewModelScope.launch {
      var limited = false
      val next =
        try {
          // Decoded off the main thread: the field is about 180 kB of JSON, an outline's shapes up to 280 kB.
          withContext(buildDispatcher) { source.flowField(hour) }
        } catch (e: ApiException) {
          limited = e is ApiException.Server && e.code == "too_many"
          null
        } finally {
          onTheWay -= hour
        }
      if (!on) return@launch
      if (time != hour) {
        // The hour the slider stopped on may have waited for this one's place; a flow already drawn is left alone.
        if (field == null) refresh()
        return@launch
      }
      askedAt = clock()
      if (next == null) {
        // A field already drawn stays, and a complete one is not asked for on a timer (the next move after
        // RELOAD_MS tries again); without one the legend says why nothing moves.
        val drawn = field
        if (drawn == null) {
          val note = if (limited) "Many new hours were opened at once. The flow comes back by itself in a moment." else "The flow is unavailable right now."
          _state.update { it.copy(time = hour, note = note, wait = if (limited) FlowWait.Loading else FlowWait.Unavailable) }
        }
        if (drawn == null || partial(drawn)) retryLater(hour)
        return@launch
      }
      // A reload that brings the same field keeps what was built for it; a changed one keeps each atoll whose own
      // part is the same.
      if (next != field) {
        field = next
        ocean = next.atolls.flatMap { it.ocean }
        keepUnchanged(next)
      }
      if (partial(next)) retryLater(hour) else retries = 0
      refresh(afterLoad = true)
    }
  }

  /** Atolls left out (their series not cached yet) or a failed load: ask again, less often each time, a few times. */
  private fun retryLater(hour: String) {
    if (retries >= AUTO_RETRIES) return
    val wait = minOf(RETRY_MS shl retries, MAX_RETRY_MS)
    retries += 1
    retry?.cancel()
    retry =
      viewModelScope.launch {
        delay(wait)
        if (!on || !visible || time != hour) return@launch
        loadField(hour)
      }
  }

  /** Drops the rasters a new [next] field or new arrows change; the open sea is built again for a new field. */
  private fun keepUnchanged(next: ApiFlowField) {
    val atolls = next.atolls.associateBy { it.wayId }
    built.entries.removeAll { (wayId, entry) -> atolls[wayId]?.let { !stillCurrent(entry, it) } ?: true }
  }

  /** Whether [entry] is what [atoll] builds now: the same atoll, the same gates under the arrows now, the same sea round it. */
  private fun stillCurrent(entry: Built, atoll: ApiFlowAtoll): Boolean =
    entry.atoll == atoll &&
      entry.gates == FlowField.gatesOf(atoll, arrows) &&
      entry.beside == besideOf(atoll.wayId) &&
      entry.raster.seaPoints == FlowField.oceanFor(entry.raster, ocean) &&
      entry.raster.walls == FlowField.wallsFor(entry.raster, FlowField.wallsOf(field?.atolls.orEmpty(), arrows))

  /** The ocean's current now, and the openings of the atolls beside [wayId]'s outline (its shapes are in once it is built). */
  private fun besideOf(wayId: String): FlowBeside =
    FlowField.besideOf(field?.atolls.orEmpty(), wayId, shapes[wayId]?.neighbours.orEmpty(), arrows, field?.sea)

  private fun boxOf(wayId: String, box: ApiFlowBox?): ApiFlowBox? = box ?: shapeBoxes[wayId]

  private fun flowViewOf(box: MapViewBox) = FlowView(box.south, box.west, box.north, box.east)

  /**
   * Builds the rasters of the atolls near the view that are not built yet, nearest the middle first, one at a time,
   * each shown as it is ready. A build under way carries on with the newest field, arrows and view.
   */
  private fun buildVisible() {
    view?.let { publish(flowViewOf(it)) }
    if (build?.isActive == true) return
    // A build stopped while out of sight may still be finishing a raster: this one waits, so no atoll is built twice at once.
    val previous = build
    build =
      viewModelScope.launch {
        previous?.join()
        failedThisPass.clear()
        buildPass()
      }
  }

  private suspend fun buildPass() {
    while (on && visible) {
      val current = field ?: return
      val box = view ?: return
      if (box.zoom < FlowDraw.MIN_ZOOM) return
      if (seaFor !== current) {
        // The outline boxes are read here, on the main thread that writes them, not inside the background build.
        val outlines = current.atolls.mapNotNull { boxOf(it.wayId, it.box) }
        val next = withContext(buildDispatcher) { FlowField.buildSeaRaster(current.atolls.flatMap { it.ocean }, current.land + outlines, current.sea) }
        if (field !== current) continue
        sea = next
        seaFor = current
        view?.let { publish(flowViewOf(it)) }
        continue
      }
      val atoll = nextAtoll(current, flowViewOf(box)) ?: return
      val shape = shapesFor(atoll.wayId)
      // Out of sight while the shapes came: kept for later, nothing built now.
      if (!on || !visible) return
      if (shape == null) {
        failedThisPass += atoll.wayId
        view?.let { publish(flowViewOf(it)) }
        continue
      }
      // The outline's own box, known once its shapes are in: a far atoll waits for the map to come near.
      val outlineBox = boxOf(atoll.wayId, atoll.box)
      if (outlineBox != null && !FlowDraw.near(outlineBox, flowViewOf(view ?: box))) continue
      val gates = FlowField.gatesOf(atoll, arrows)
      val around = ocean
      val walls = FlowField.wallsOf(current.atolls, arrows)
      val beside = FlowField.besideOf(current.atolls, atoll.wayId, shape.neighbours, arrows, current.sea)
      val raster = withContext(buildDispatcher) { FlowField.buildFlowRaster(atoll, shape, gates, around, walls, beside) }
      val entry = Built(raster, atoll, gates, beside)
      // Kept only if nothing it was built from changed meanwhile; otherwise the loop builds it again.
      val now = field?.atolls?.firstOrNull { it.wayId == atoll.wayId } ?: continue
      if (!stillCurrent(entry, now)) continue
      built[atoll.wayId] = entry
      val latest = flowViewOf(view ?: box)
      forgetFar(latest)
      publish(latest)
    }
  }

  /** The unbuilt atoll near [flowView] nearest its middle, or null when every near one is built (or failed this pass). */
  private fun nextAtoll(current: ApiFlowField, flowView: FlowView): ApiFlowAtoll? {
    val midLat = (flowView.south + flowView.north) / 2
    val midLon = (flowView.west + flowView.east) / 2
    return current.atolls
      .filter { atoll -> atoll.wayId !in built && atoll.wayId !in failedThisPass && (boxOf(atoll.wayId, atoll.box)?.let { FlowDraw.near(it, flowView) } ?: true) }
      .minByOrNull { atoll ->
        val box = boxOf(atoll.wayId, atoll.box) ?: return@minByOrNull 0.0
        val dLat = (box.south + box.north) / 2 - midLat
        val dLon = (box.west + box.east) / 2 - midLon
        dLat * dLat + dLon * dLon
      }
  }

  /**
   * Keeps memory in check: past [KEEP_RASTERS] built atolls, those far from the view go (they build again on return).
   * Every atoll near the view stays, so a wide view keeps more (all 22 at the layer's lowest zoom, up to about 1.6 MB each).
   */
  private fun forgetFar(flowView: FlowView) {
    if (built.size <= KEEP_RASTERS) return
    val far = built.values.filter { !nearView(it.raster, flowView) }
    far.take(built.size - KEEP_RASTERS).forEach { built.remove(it.raster.wayId) }
  }

  private fun nearView(raster: FlowRaster, flowView: FlowView) = FlowDraw.near(ApiFlowBox(raster.south, raster.north, raster.west, raster.east), flowView)

  private fun publish(flowView: FlowView) {
    val current = field ?: return
    val near = current.atolls.mapNotNull { built[it.wayId]?.raster }.filter { nearView(it, flowView) }
    val rasters = near + listOfNotNull(sea.takeIf { seaFor === current })
    val failed = current.atolls.any { it.wayId in shapesFailed && it.wayId !in built && (boxOf(it.wayId, it.box)?.let { box -> FlowDraw.near(box, flowView) } ?: true) }
    val note =
      when {
        current.atolls.isEmpty() -> "The flow for this hour is still loading. Move the map in a moment."
        failed -> "An atoll here could not load, so only the open sea moves around it. Move the map to try again."
        else -> FlowDraw.NOTE
      }
    val building = seaFor !== current || nextAtoll(current, flowView) != null
    _state.value = FlowUiState(rasters = rasters, time = current.time, note = note, building = building)
  }

  private suspend fun shapesFor(wayId: String): FlowShapes? {
    shapes[wayId]?.let { return it }
    val answer =
      try {
        withContext(buildDispatcher) { source.flowShapes(wayId) }
      } catch (_: ApiException) {
        // Not kept: this atoll is skipped now and asked for again on the next view.
        shapesFailed += wayId
        return null
      }
    shapesFailed -= wayId
    val converted = withContext(buildDispatcher) { FlowShapes.of(answer) }
    shapes[wayId] = converted
    if (answer.outline.isNotEmpty()) {
      shapeBoxes[wayId] =
        ApiFlowBox(answer.outline.minOf { it[0] }, answer.outline.maxOf { it[0] }, answer.outline.minOf { it[1] }, answer.outline.maxOf { it[1] })
    }
    return converted
  }

  internal companion object {
    const val RETRY_MS = 15_000L
    /** As the web map: how long a picked hour stays put before its flow is asked for, and the loads at once. */
    const val SETTLE_MS = 350L
    const val MAX_LOADS = 2
    private const val MAX_RETRY_MS = 5 * 60_000L
    /** Tries on a timer after a failed or partial load (15 s, 30 s, 1, 2, 4 and 5 min); after them only a move asks. */
    const val AUTO_RETRIES = 6
    /** A complete field is asked for again on a move this long after (lib/flow-layer.ts RELOAD_MS). */
    const val RELOAD_MS = 5 * 60_000L
    /** Built atolls kept past those near the view: an atoll's raster is up to about 1.6 MB. */
    private const val KEEP_RASTERS = 6
  }
}

/**
 * The pins' arrows as the flow reads them (components/SiteMap.tsx flowArrows): each site with a forecast this hour, at
 * its arrow's heading and its band's speed. A site whose hour comes from a saved week is left out: the flow is the
 * server's current hour.
 */
fun flowArrowsOf(rows: List<SiteRow>): Map<String, FlowVector> =
  rows
    .mapNotNull { row ->
      val glance = row.glance?.takeIf { !row.fromSaved } ?: return@mapNotNull null
      val knots = FlowDraw.KNOTS[glance.strength] ?: return@mapNotNull null
      row.site.id to FlowVector(row.site.lat, row.site.lon, glance.arrowBearing, knots)
    }
    .toMap()
