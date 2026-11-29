package app.fiftybar.divecurrent.ui.map

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.fiftybar.divecurrent.data.DataRepository
import app.fiftybar.divecurrent.data.api.ApiException
import app.fiftybar.divecurrent.data.api.ApiFlowBox
import app.fiftybar.divecurrent.data.api.ApiFlowField
import app.fiftybar.divecurrent.domain.FlowDraw
import app.fiftybar.divecurrent.domain.FlowField
import app.fiftybar.divecurrent.domain.FlowRaster
import app.fiftybar.divecurrent.domain.FlowShapes
import app.fiftybar.divecurrent.domain.FlowVector
import app.fiftybar.divecurrent.domain.FlowView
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
)

/**
 * The "Current flow" layer, as the web map's (lib/flow-layer.ts): one hour's flow from GET /api/v1/flow, at the pins'
 * hour and with each pin's arrow, built into a raster per atoll near the view (domain/FlowField.kt, off the main
 * thread) plus one for the open sea. A field with atolls left out is asked for again a while later, as they join.
 */
class FlowViewModel(private val repository: DataRepository) : ViewModel() {
  private val _state = MutableStateFlow(FlowUiState())
  val state: StateFlow<FlowUiState> = _state.asStateFlow()

  private var on = false
  private var view: MapViewBox? = null
  private var time: String? = null
  private var arrows: Map<String, FlowVector> = emptyMap()
  private var field: ApiFlowField? = null
  private var load: Job? = null
  /** The wait before the next try after a failed or partial load; while it runs, a map move does not ask again. */
  private var retry: Job? = null
  private var build: Job? = null
  /**
   * The [built] map the running [build] fills, kept only to compare by identity: a new field or new arrows replace
   * [built], which tells a build for the old one to give way to a new build.
   */
  private var buildingInto: HashMap<String, FlowRaster>? = null
  /** Rasters built for the current field and arrows, by way id. */
  private var built = HashMap<String, FlowRaster>()
  private var sea: FlowRaster? = null
  private var seaBuilt = false
  private val shapes = HashMap<String, FlowShapes>()
  /** Outline boxes from the shapes, for an atoll the field sends no box for. */
  private val shapeBoxes = HashMap<String, ApiFlowBox>()
  /** Outlines whose shapes failed to load last time they were asked for: the legend says so while one is near. */
  private val shapesFailed = HashSet<String>()
  /**
   * Way ids whose outline failed to load during this pass of the build, so the pass moves on instead of asking again.
   * Cleared when a build starts and when the map settles on a new view: a build still busy with another atoll then
   * asks for them again ("Move the map to try again"), while the same view never asks twice.
   */
  private val failedThisPass = HashSet<String>()
  private var retries = 0

  fun setOn(value: Boolean) {
    if (on == value) return
    on = value
    if (!value) {
      load?.cancel()
      retry?.cancel()
      build?.cancel()
      // The rasters are large: a layer switched off lets them go; the outlines stay for when it comes back.
      field = null
      built = HashMap()
      sea = null
      seaBuilt = false
      _state.value = FlowUiState()
    } else refresh()
  }

  /** The pins' hour and their arrows; null while the map has no current hour (offline with an old copy). */
  fun setHour(nextTime: String?, nextArrows: Map<String, FlowVector>) {
    val changedTime = nextTime != time
    val changedArrows = nextArrows != arrows
    time = nextTime
    arrows = nextArrows
    if (changedTime) {
      load?.cancel()
      retry?.cancel()
      field = null
      retries = 0
      // The last hour's particles stop now, as the web's do: a slow or failed load must not leave them drifting
      // under this hour's legend.
      _state.value = FlowUiState()
    }
    if (changedTime || changedArrows) {
      build?.cancel()
      built = HashMap()
      if (changedTime) {
        sea = null
        seaBuilt = false
      }
      refresh()
    }
  }

  /** The map settled on a new view. */
  fun onView(next: MapViewBox) {
    if (next != view) failedThisPass.clear()
    view = next
    refresh()
  }

  private fun refresh() {
    if (!on) return
    val box = view ?: return
    val hour = time
    if (hour == null) {
      _state.value = FlowUiState(note = "The flow shows the current hour: it needs signal.")
      return
    }
    if (box.zoom < FlowDraw.MIN_ZOOM) {
      build?.cancel()
      _state.update { it.copy(rasters = emptyList(), note = "Zoom in on an atoll to see it.") }
      return
    }
    val current = field
    if (current == null || current.time != hour) {
      // After a failed load the next try waits its turn (retryLater), however often the map moves meanwhile.
      if (retry?.isActive != true) loadField(hour)
      return
    }
    buildVisible(current)
  }

  private fun loadField(hour: String) {
    if (load?.isActive == true) return
    _state.update { it.copy(note = "Loading the flow…") }
    load =
      viewModelScope.launch {
        val next =
          try {
            repository.flowField(hour)
          } catch (_: ApiException) {
            null
          }
        if (time != hour) return@launch
        if (next == null) {
          _state.update { it.copy(note = "The flow is unavailable right now.") }
          retryLater(hour)
          return@launch
        }
        // A reload that brings the same field keeps what was built for it.
        if (next != field) {
          field = next
          built = HashMap()
          sea = null
          seaBuilt = false
        }
        if (next.atolls.isEmpty() || next.missing > 0) retryLater(hour) else retries = 0
        refresh()
      }
  }

  /** Atolls left out (their series not cached yet) or a failed load: ask again, less often each time, up to 5 min. */
  private fun retryLater(hour: String) {
    val wait = minOf(RETRY_MS shl minOf(retries, 5), MAX_RETRY_MS)
    retries += 1
    retry?.cancel()
    retry = viewModelScope.launch {
      delay(wait)
      if (!on || time != hour || load?.isActive == true) return@launch
      loadField(hour)
    }
  }

  private fun boxOf(wayId: String, box: ApiFlowBox?): ApiFlowBox? = box ?: shapeBoxes[wayId]

  private fun flowViewOf(box: MapViewBox) = FlowView(box.south, box.west, box.north, box.east)

  /**
   * Builds the rasters of the atolls near the view that are not built yet, one at a time, each shown as it is ready.
   * A build under way is not dropped when the map moves (the raster's work cannot be stopped half way, so it would
   * only start again): it carries on with the atolls near the newest view.
   */
  private fun buildVisible(current: ApiFlowField) {
    view?.let { publish(current, flowViewOf(it)) }
    // One under way for this field and these arrows carries on; one for a field or arrows since replaced gives way.
    if (build?.isActive == true && buildingInto === built) return
    build?.cancel()
    val into = built
    buildingInto = into
    val forArrows = arrows
    build =
      viewModelScope.launch {
        if (!seaBuilt) {
          // The outline boxes are read here, on the main thread that writes them, not inside the background build.
          val outlines = current.atolls.mapNotNull { boxOf(it.wayId, it.box) }
          val next = withContext(Dispatchers.Default) { buildSea(current, outlines) }
          if (built !== into || field !== current) return@launch
          sea = next
          seaBuilt = true
          view?.let { publish(current, flowViewOf(it)) }
        }
        // A new pass: outlines that failed before are asked for again.
        failedThisPass.clear()
        while (true) {
          val box = view ?: return@launch
          if (box.zoom < FlowDraw.MIN_ZOOM) return@launch
          val flowView = flowViewOf(box)
          val atoll =
            current.atolls.firstOrNull { atoll ->
              atoll.wayId !in into && atoll.wayId !in failedThisPass && (boxOf(atoll.wayId, atoll.box)?.let { FlowDraw.near(it, flowView) } ?: true)
            } ?: return@launch
          val shape = shapesFor(atoll.wayId)
          if (shape == null) {
            failedThisPass += atoll.wayId
            publish(current, flowViewOf(view ?: box))
            continue
          }
          // The outline's own box, known once its shapes are in: a far atoll waits for the map to come near.
          val outlineBox = boxOf(atoll.wayId, atoll.box)
          if (outlineBox != null && !FlowDraw.near(outlineBox, flowViewOf(view ?: box))) continue
          val raster =
            withContext(Dispatchers.Default) { FlowField.buildFlowRaster(atoll, shape, FlowField.gatesOf(atoll, forArrows), current.atolls.flatMap { it.ocean }) }
          if (built !== into || field !== current) return@launch
          into[atoll.wayId] = raster
          val latest = view?.let { flowViewOf(it) } ?: flowView
          forgetFar(latest)
          publish(current, latest)
        }
      }
  }

  /** The open sea, blended from every atoll's ring points, with the islands out there and each outline's box as land. */
  private fun buildSea(current: ApiFlowField, outlines: List<ApiFlowBox>): FlowRaster? {
    return FlowField.buildSeaRaster(current.atolls.flatMap { it.ocean }, current.land + outlines)
  }

  /**
   * Keeps memory in check: past [KEEP_RASTERS] built atolls, those far from the view go (they build again on return).
   * Every atoll near the view stays, so a wide view keeps more (all 22 at the layer's lowest zoom, up to about 1.6 MB each).
   */
  private fun forgetFar(flowView: FlowView) {
    if (built.size <= KEEP_RASTERS) return
    val far = built.values.filter { !nearView(it, flowView) }
    far.take(built.size - KEEP_RASTERS).forEach { built.remove(it.wayId) }
  }

  private fun nearView(raster: FlowRaster, flowView: FlowView) = FlowDraw.near(ApiFlowBox(raster.south, raster.north, raster.west, raster.east), flowView)

  private fun publish(current: ApiFlowField, flowView: FlowView) {
    val near = current.atolls.mapNotNull { built[it.wayId] }.filter { nearView(it, flowView) }
    val rasters = near + listOfNotNull(sea)
    val failed = current.atolls.any { it.wayId in shapesFailed && it.wayId !in built && (boxOf(it.wayId, it.box)?.let { box -> FlowDraw.near(box, flowView) } ?: true) }
    val note =
      when {
        current.atolls.isEmpty() -> "The flow for this hour is still loading. Move the map in a moment."
        failed -> "An atoll here could not load, so only the open sea moves around it. Move the map to try again."
        else -> FlowDraw.NOTE
      }
    _state.value = FlowUiState(rasters = rasters, time = current.time, note = note)
  }

  private suspend fun shapesFor(wayId: String): FlowShapes? {
    shapes[wayId]?.let { return it }
    val answer =
      try {
        repository.flowShapes(wayId)
      } catch (_: ApiException) {
        // Not kept: this atoll is skipped now and asked for again on the next view.
        shapesFailed += wayId
        return null
      }
    shapesFailed -= wayId
    val converted = withContext(Dispatchers.Default) { FlowShapes.of(answer) }
    shapes[wayId] = converted
    if (answer.outline.isNotEmpty()) {
      shapeBoxes[wayId] =
        ApiFlowBox(answer.outline.minOf { it[0] }, answer.outline.maxOf { it[0] }, answer.outline.minOf { it[1] }, answer.outline.maxOf { it[1] })
    }
    return converted
  }

  companion object {
    private const val RETRY_MS = 15_000L
    private const val MAX_RETRY_MS = 5 * 60_000L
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
