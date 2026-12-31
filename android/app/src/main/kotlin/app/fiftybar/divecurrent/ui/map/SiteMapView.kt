package app.fiftybar.divecurrent.ui.map

import org.maplibre.android.maps.MapLibreMapOptions
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PointF
import android.graphics.RectF
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import java.util.Locale
import app.fiftybar.divecurrent.BuildConfig
import app.fiftybar.divecurrent.data.api.ApiBounds
import app.fiftybar.divecurrent.data.api.GlanceTone
import app.fiftybar.divecurrent.domain.AtlasOverlay
import app.fiftybar.divecurrent.domain.CoordinateGrid
import app.fiftybar.divecurrent.domain.FlowRaster
import app.fiftybar.divecurrent.domain.PlaceLabel
import app.fiftybar.divecurrent.domain.PlaceNames
import app.fiftybar.divecurrent.ui.theme.CurrentColors
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.geometry.LatLngQuad
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.expressions.Expression.all
import org.maplibre.android.style.expressions.Expression.eq
import org.maplibre.android.style.expressions.Expression.geometryType
import org.maplibre.android.style.expressions.Expression.get
import org.maplibre.android.style.expressions.Expression.has
import org.maplibre.android.style.expressions.Expression.switchCase
import org.maplibre.android.style.expressions.Expression.not
import org.maplibre.android.style.expressions.Expression.literal
import org.maplibre.android.style.expressions.Expression.toColor
import org.maplibre.android.style.expressions.Expression.interpolate
import org.maplibre.android.style.expressions.Expression.linear
import org.maplibre.android.style.expressions.Expression.stop
import org.maplibre.android.style.expressions.Expression.zoom
import org.maplibre.android.style.layers.FillLayer
import org.maplibre.android.style.expressions.Expression.match
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.PropertyFactory.circleColor
import org.maplibre.android.style.layers.PropertyFactory.circleOpacity
import org.maplibre.android.style.layers.PropertyFactory.circlePitchAlignment
import org.maplibre.android.style.layers.PropertyFactory.circleRadius
import org.maplibre.android.style.layers.PropertyFactory.circleStrokeColor
import org.maplibre.android.style.layers.PropertyFactory.circleStrokeOpacity
import org.maplibre.android.style.layers.PropertyFactory.circleStrokeWidth
import org.maplibre.android.style.layers.PropertyFactory.iconOffset
import app.fiftybar.divecurrent.data.api.Strength
import app.fiftybar.divecurrent.ui.site.strengthLevel
import androidx.compose.runtime.withFrameNanos
import kotlin.math.PI
import kotlin.math.cos
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory.fillColor
import org.maplibre.android.style.layers.PropertyFactory.fillOpacity
import org.maplibre.android.style.layers.PropertyFactory.lineColor
import org.maplibre.android.style.layers.PropertyFactory.lineOpacity
import org.maplibre.android.style.layers.PropertyFactory.lineWidth
import org.maplibre.android.style.layers.PropertyFactory.textAllowOverlap
import org.maplibre.android.style.layers.PropertyFactory.textIgnorePlacement
import org.maplibre.android.style.layers.PropertyFactory.iconAllowOverlap
import org.maplibre.android.style.layers.PropertyFactory.iconIgnorePlacement
import org.maplibre.android.style.layers.PropertyFactory.iconPadding
import org.maplibre.android.style.layers.PropertyFactory.iconImage
import org.maplibre.android.style.layers.PropertyFactory.iconOpacity
import org.maplibre.android.style.layers.PropertyFactory.iconRotate
import org.maplibre.android.style.layers.PropertyFactory.iconRotationAlignment
import org.maplibre.android.style.layers.PropertyFactory.iconSize
import org.maplibre.android.style.layers.PropertyFactory.textAnchor
import org.maplibre.android.style.layers.PropertyFactory.textColor
import org.maplibre.android.style.layers.PropertyFactory.textField
import org.maplibre.android.style.layers.PropertyFactory.textFont
import org.maplibre.android.style.layers.PropertyFactory.textHaloColor
import org.maplibre.android.style.layers.PropertyFactory.textHaloWidth
import org.maplibre.android.style.layers.PropertyFactory.textOffset
import org.maplibre.android.style.layers.PropertyFactory.textOptional
import org.maplibre.android.style.layers.PropertyFactory.symbolSortKey
import org.maplibre.android.style.layers.PropertyFactory.textLetterSpacing
import org.maplibre.android.style.layers.PropertyFactory.textMaxWidth
import org.maplibre.android.style.layers.PropertyFactory.textPadding
import org.maplibre.android.style.layers.PropertyFactory.textRadialOffset
import org.maplibre.android.style.layers.PropertyFactory.textVariableAnchor
import org.maplibre.android.style.layers.PropertyFactory.textSize
import org.maplibre.android.style.layers.PropertyFactory.textTransform
import org.maplibre.android.style.layers.PropertyFactory.rasterFadeDuration
import org.maplibre.android.style.layers.PropertyFactory.rasterOpacity
import org.maplibre.android.style.layers.PropertyFactory.rasterResampling
import org.maplibre.android.style.layers.RasterLayer
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.sources.GeoJsonOptions
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.android.style.sources.ImageSource
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point

/** A box for the map to frame; [count] makes picking the same atoll again move it again. */
data class MapFocus(val count: Int, val south: Double, val west: Double, val north: Double, val east: Double, val zoom: Double = 12.0)

private const val SOURCE = "sites"
private const val ARROWS = "site-arrows"
private const val BADGES = "site-badges"
private const val PULSE = "site-pulse"
private const val HIGHLIGHT = "site-highlight"
private const val HIGHLIGHT_SOURCE = "site-highlight-source"
private const val NAMES = "site-names"
private const val CLUSTERS = "site-clusters"
private const val CLUSTER_COUNTS = "site-cluster-counts"

/**
 * Pins that would sit on top of each other merge into a small numbered bubble at every zoom below this one (13.99
 * included); from it every pin shows alone, and a site page flies here (MapScreen's SITE_ZOOM). The web map groups more
 * widely, 48 px below its zoom 11; the owner asked on 26 Nov for most arrows to show once an atoll fills the screen.
 * Without it, close pins overlap and flicker as the arrows move.
 */
internal const val CLUSTER_UNTIL_ZOOM = 14

/**
 * How near pins merge, in dp: a little under a badge's width at atoll zoom (8.5 to 11.5 dp radius), so only pins that
 * clearly overlap merge and an atoll on screen keeps most arrows (24 dp hid most of North Malé's on the phone).
 */
internal const val CLUSTER_RADIUS = 18

/** A bubble's radius in dp: about a badge's, so bubbles and pins take the same room. */
private const val BUBBLE_RADIUS = 12f

/**
 * The site-name font, served by the app's own server from public/map-fonts/ (Open Sans Semibold glyphs), not from
 * MapLibre's demo server. The name is the folder there.
 */
internal const val LABEL_FONT = "open-sans-semibold"

/** The middle of the Maldives, wide enough to show the chain. */
private val START = CameraPosition.Builder().target(LatLng(3.6, 73.3)).zoom(6.4).build()

/**
 * The site map: a raster base (Esri imagery or OpenStreetMap, the same sources as the web map) and an arrow per site
 * pointing the way the water runs this hour, coloured and faded like the web pins; zoomed out, nearby sites merge into
 * numbered bubbles. Tapping an arrow opens the site;
 * a long press offers boat navigation to that point.
 */
@Composable
fun SiteMapView(
  rows: List<SiteRow>,
  layers: MapLayers,
  colors: CurrentColors,
  onOpenSite: (String) -> Unit,
  modifier: Modifier = Modifier,
  /** A long press on the map, with where: to head the boat for that point. */
  onLongPress: (lat: Double, lon: Double) -> Unit = { _, _ -> },
  /** The sheltered-water shading, drawn under the seamarks and pins, at [shelterOpacity]. */
  shelterImages: List<ShelterImage> = emptyList(),
  shelterOpacity: Float = 0.85f,
  /** The map settled on a view. */
  onView: (MapViewBox) -> Unit = {},
  /** A tap away from the pins; true when it was taken. */
  onTap: (lat: Double, lon: Double) -> Boolean = { _, _ -> false },
  /** The Atlas overlays' shapes in view, by overlay (AtlasViewModel); an overlay left out is not drawn. */
  atlas: Map<AtlasOverlay, FeatureCollection> = emptyMap(),
  /** A box to frame, as when an atoll is picked; each new [MapFocus.count] moves the map once. */
  focus: MapFocus? = null,
  /** The island and atoll names to draw (PlaceNames.labels, of the name layers that are on); empty draws none. */
  placeNames: List<PlaceLabel> = emptyList(),
  /** The phone's animations are off: the arrows hold still and very strong sites keep a steady ring. */
  reducedMotion: Boolean = false,
  /** A site to ring in foam, as when the site page sent the diver here to see where it is. */
  highlight: String? = null,
  /** Saved atolls' boxes, where our imagery lies under the satellite base for use without signal. */
  imagery: List<ApiBounds> = emptyList(),
  /** The phone reaches the internet (rememberOnline); without, a saved atoll's imagery shows through the base. */
  online: Boolean = true,
  /** The current-flow rasters to drift the plankton through (FlowViewModel); empty draws no flow. */
  flowRasters: List<FlowRaster> = emptyList(),
  /** Some of them are still being made. */
  flowBuilding: Boolean = false,
  /** The phone's animations are off: the flow is one still picture. */
  flowStill: Boolean = false,
  /** Asked first on every tap, pins included: true takes the tap, as when it only closes the map key. */
  onAnyTap: () -> Boolean = { false },
  /** The diver started to pan or zoom the map. */
  onGestureStart: () -> Unit = {},
) {
  val context = LocalContext.current
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  val openSite by rememberUpdatedState(onOpenSite)
  val longPress by rememberUpdatedState(onLongPress)
  val viewChanged by rememberUpdatedState(onView)
  val tapped by rememberUpdatedState(onTap)
  val anyTap by rememberUpdatedState(onAnyTap)
  val gestureStart by rememberUpdatedState(onGestureStart)
  // The shading's sources and layers on the current style; a new style starts with none.
  val shelterIds = remember { mutableListOf<String>() }
  // A TextureView, not the default SurfaceView: the map now stays alive under other screens (some with maps of their
  // own), and a SurfaceView's window hole and z-order would fight them. It also shows through a site page as it is
  // pulled down.
  val mapView = remember { MapView(context, MapLibreMapOptions.createFromAttributes(context).textureMode(true)).apply { onCreate(null) } }
  var map by remember { mutableStateOf<MapLibreMap?>(null) }
  var style by remember { mutableStateOf<Style?>(null) }
  // Where the map settled, for the coordinate grid.
  var view by remember { mutableStateOf<MapViewBox?>(null) }
  // Where the camera last settled (lat, lon, zoom), kept across a rotation or font-size change, which rebuild the
  // activity: without it the map went back to START while the atoll chip still named the atoll in view.
  var lastCamera by rememberSaveable { mutableStateOf<DoubleArray?>(null) }

  DisposableEffect(lifecycle, mapView) {
    val observer = LifecycleEventObserver { _, event ->
      when (event) {
        Lifecycle.Event.ON_START -> mapView.onStart()
        Lifecycle.Event.ON_RESUME -> mapView.onResume()
        Lifecycle.Event.ON_PAUSE -> mapView.onPause()
        Lifecycle.Event.ON_STOP -> mapView.onStop()
        else -> Unit
      }
    }
    lifecycle.addObserver(observer)
    mapView.getMapAsync { m ->
      m.cameraPosition =
        lastCamera?.takeIf { it.size == 3 }?.let { CameraPosition.Builder().target(LatLng(it[0], it[1])).zoom(it[2]).build() }
          ?: START
      m.uiSettings.isRotateGesturesEnabled = false
      m.uiSettings.isTiltGesturesEnabled = false
      // The credits are in the map key's panel (MapKey.kt), as on the web's phone layout: no logo or (i) on the map.
      m.uiSettings.isLogoEnabled = false
      m.uiSettings.isAttributionEnabled = false
      m.addOnMapClickListener { point ->
        if (anyTap()) return@addOnMapClickListener true
        val screen = m.projection.toScreenLocation(point)
        val density = context.resources.displayMetrics.density
        if (zoomIntoCluster(m, screen, density)) return@addOnMapClickListener true
        val hit = siteAt(m, screen, density)
        if (hit != null) openSite(hit)
        hit != null || tapped(point.latitude, point.longitude)
      }
      m.addOnCameraMoveStartedListener { reason ->
        if (reason == MapLibreMap.OnCameraMoveStartedListener.REASON_API_GESTURE) gestureStart()
      }
      m.addOnCameraIdleListener {
        m.cameraPosition.target?.let { lastCamera = doubleArrayOf(it.latitude, it.longitude, m.cameraPosition.zoom) }
        val box = viewBox(m)
        view = box
        viewChanged(box)
      }
      m.addOnMapLongClickListener { point ->
        // As a tap: with the map key open, a long press only closes it.
        if (anyTap()) return@addOnMapLongClickListener true
        longPress(point.latitude, point.longitude)
        true
      }
      map = m
    }
    onDispose {
      lifecycle.removeObserver(observer)
      mapView.onPause()
      mapView.onStop()
      mapView.onDestroy()
    }
  }

  // Only the raster overlays are in the style itself; the rest are drawn on it, so switching them keeps the style.
  val rasters = layers.overlays.intersect(RASTER_ORDER.toSet())
  LaunchedEffect(map, layers.base, rasters, colors, imagery) {
    val m = map ?: return@LaunchedEffect
    style = null
    val background = String.format(Locale.ROOT, "#%06x", colors.ink.toArgb() and 0xFFFFFF)
    m.setStyle(Style.Builder().fromJson(styleJson(layers.base, rasters, background, imagery))) { loaded ->
      addSiteLayers(context, loaded, colors)
      shelterIds.clear()
      style = loaded
      val box = viewBox(m)
      view = box
      viewChanged(box)
    }
  }

  LaunchedEffect(map, focus) {
    val m = map ?: return@LaunchedEffect
    val f = focus ?: return@LaunchedEffect
    if (f.north - f.south < 1e-3 && f.east - f.west < 1e-3) {
      m.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(f.south, f.west), f.zoom))
    } else {
      val pad = (48 * context.resources.displayMetrics.density).toInt()
      // Clear of the time row along the bottom edge too.
      val timeRow = (64 * context.resources.displayMetrics.density).toInt()
      m.animateCamera(CameraUpdateFactory.newLatLngBounds(LatLngBounds.from(f.north, f.east, f.south, f.west), pad, pad, pad, pad + timeRow))
    }
  }

  LaunchedEffect(style, atlas) {
    val s = style ?: return@LaunchedEffect
    showAtlas(s, atlas, shelterIds)
  }

  LaunchedEffect(style, layers.grid, view) {
    val s = style ?: return@LaunchedEffect
    val box = view
    s.getSourceAs<GeoJsonSource>(GRID)?.setGeoJson(if (layers.grid && box != null) gridFeatures(box) else FeatureCollection.fromFeatures(emptyList()))
  }

  LaunchedEffect(style, rows) {
    val s = style ?: return@LaunchedEffect
    s.getSourceAs<GeoJsonSource>(SOURCE)?.setGeoJson(features(rows))
  }

  LaunchedEffect(style, placeNames) {
    val s = style ?: return@LaunchedEffect
    s.getSourceAs<GeoJsonSource>(PLACE_NAMES)?.setGeoJson(placeFeatures(placeNames))
  }

  // The ring has its own source, outside the clustering, so it still marks the site when the site is inside a bubble.
  LaunchedEffect(style, highlight, rows) {
    val s = style ?: return@LaunchedEffect
    val row = highlight?.let { id -> rows.firstOrNull { it.site.id == id } }
    val ring = listOfNotNull(row?.let { Feature.fromGeometry(Point.fromLngLat(it.site.lon, it.site.lat)) })
    s.getSourceAs<GeoJsonSource>(HIGHLIGHT_SOURCE)?.setGeoJson(FeatureCollection.fromFeatures(ring))
  }

  LaunchedEffect(style, online, imagery, view) {
    val m = map ?: return@LaunchedEffect
    val s = style ?: return@LaunchedEffect
    holdBaseOverSavedImagery(m, s, online, imagery)
  }

  // The badges breathe: each arrow nudges along its own heading, further the stronger the water runs (not at slack),
  // and a very strong site sends out a red ring. One clock for the whole map; the ring is a paint change, the nudge a
  // layout one, so the nudge only moves on every other frame.
  // Nothing to move (every site slack, none very strong, or no pins yet): the clock stays off.
  val moving = rows.any { it.glance?.strength?.let { s -> s != Strength.Slack } == true }
  LaunchedEffect(style, reducedMotion, moving) {
    val s = style ?: return@LaunchedEffect
    val arrows = s.getLayerAs<SymbolLayer>(ARROWS) ?: return@LaunchedEffect
    val pulse = s.getLayerAs<CircleLayer>(PULSE) ?: return@LaunchedEffect
    // Held still (animations off, or nothing moving): arrows back on their pins, any ring steady.
    if (reducedMotion || !moving) {
      arrows.setProperties(iconOffset(arrayOf(0f, 0f)))
      pulse.setProperties(circleRadius(badgeRadius(1.25f)), circleStrokeOpacity(0.6f))
      return@LaunchedEffect
    }
    var frame = 0L
    val start = withFrameNanos { it }
    while (true) {
      withFrameNanos { now ->
        // A new style is on its way (base map switched): these layers are going, leave them be.
        if (!s.isFullyLoaded) return@withFrameNanos
        val t = (now - start) / 1e9f
        val ring = (t % 1.8f) / 1.8f
        pulse.setProperties(circleRadius(badgeRadius(1f + 0.9f * ring)), circleStrokeOpacity(0.7f * (1f - ring)))
        if (frame++ % 2 == 0L) {
          val nudge = 3.5f * (0.5f - 0.5f * cos(t * 2f * PI.toFloat() / 1.6f))
          arrows.setProperties(
            iconOffset(interpolate(linear(), get("nudge"), stop(0, literal(arrayOf(0f, 0f))), stop(1, literal(arrayOf(0f, -nudge)))))
          )
        }
      }
    }
  }

  LaunchedEffect(style, shelterImages, shelterOpacity) {
    val s = style ?: return@LaunchedEffect
    showShelter(s, shelterIds, shelterImages, shelterOpacity)
  }

  // The flow is drawn over the map view (a TextureView, so nothing can sit between its layers), pins included: the glow
  // leaves the pins' own places clear, and names read through it.
  var plainFlow by remember { mutableStateOf(false) }
  Box(modifier) {
    AndroidView(factory = { mapView }, modifier = Modifier.fillMaxSize())
    val m = map
    if (m != null && style != null) {
      if (!plainFlow) PlanktonOverlay(mapView, m, flowRasters, flowBuilding, flowStill, onUnfit = { plainFlow = true })
      else if (flowRasters.isNotEmpty()) FlowOverlay(m, flowRasters, flowStill, Modifier.fillMaxSize())
    }
  }
}

/**
 * Puts the shading on the style afresh: the 500 m fields first, the 125 m ones over them, over the raster overlays and
 * the Atlas shapes and under the grid and the pins, as the web stacks them.
 */
private fun showShelter(style: Style, shown: MutableList<String>, images: List<ShelterImage>, opacity: Float) {
  shown.forEach { id ->
    style.removeLayer("shelter-layer-$id")
    style.removeSource("shelter-source-$id")
  }
  shown.clear()
  val below = drawnUnder(shelterIds = emptyList())
  for (image in images.sortedBy { it.fine }) {
    val corners =
      LatLngQuad(
        LatLng(image.north, image.west),
        LatLng(image.north, image.east),
        LatLng(image.south, image.east),
        LatLng(image.south, image.west),
      )
    style.addSource(ImageSource("shelter-source-${image.id}", corners, image.bitmap))
    style.addLayerBelow(
      RasterLayer("shelter-layer-${image.id}", "shelter-source-${image.id}")
        .withProperties(rasterOpacity(opacity), rasterResampling(Property.RASTER_RESAMPLING_LINEAR), rasterFadeDuration(0f)),
      below,
    )
    shown += image.id
  }
}

/** The raster overlays, bottom to top: only the seamarks. They are in the style itself; everything else is drawn over them. */
private val RASTER_ORDER = listOf(MapOverlay.Seamarks)

/**
 * Where a drawn overlay goes, as the web's overlay pane stacks them over every tile layer: the Atlas shapes, then the
 * sheltered-water shading, then the grid and the pins. Atlas shapes pass the shading on screen, to stay under it.
 */
private fun drawnUnder(shelterIds: List<String>): String = shelterIds.firstOrNull()?.let { "shelter-layer-$it" } ?: GRID_LINES

private fun atlasSource(overlay: AtlasOverlay) = "atlas-source-${overlay.folder}"

private fun atlasLayer(overlay: AtlasOverlay) = "atlas-layer-${overlay.folder}"

/**
 * The Atlas shapes, as the web draws them: fills at 55 % in the Atlas's colours, or the reef outline as a line. They
 * sit over the raster overlays (seamarks included) and under the sheltered-water shading, the grid and the pins; each
 * feature carries its own colour.
 */
private fun showAtlas(style: Style, shown: Map<AtlasOverlay, FeatureCollection>, shelterIds: List<String>) {
  for (overlay in AtlasOverlay.entries) {
    val shapes = shown[overlay]
    val source = style.getSourceAs<GeoJsonSource>(atlasSource(overlay))
    if (shapes == null) {
      style.removeLayer(atlasLayer(overlay))
      style.removeSource(atlasSource(overlay))
      continue
    }
    if (source != null) {
      source.setGeoJson(shapes)
      continue
    }
    style.addSource(GeoJsonSource(atlasSource(overlay), shapes))
    val layer =
      if (overlay.outline) LineLayer(atlasLayer(overlay), atlasSource(overlay)).withProperties(lineColor(toColor(get("color"))), lineWidth(1.5f), lineOpacity(0.9f))
      else FillLayer(atlasLayer(overlay), atlasSource(overlay)).withProperties(fillColor(toColor(get("color"))), fillOpacity(0.55f))
    style.addLayerBelow(layer, drawnUnder(shelterIds))
  }
}

/** The grid's lines across the view, latitude labels on the left edge and longitude ones along the top. */
private fun gridFeatures(box: MapViewBox): FeatureCollection {
  val lines = CoordinateGrid.lines(box.south, box.west, box.north, box.east)
  val features =
    lines.flatMap { line ->
      if (line.axis == CoordinateGrid.Axis.Lat) {
        listOf(
          Feature.fromGeometry(LineString.fromLngLats(listOf(Point.fromLngLat(box.west, line.value), Point.fromLngLat(box.east, line.value)))),
          Feature.fromGeometry(Point.fromLngLat(box.west, line.value)).apply {
            addStringProperty("label", line.label)
            addStringProperty("anchor", Property.TEXT_ANCHOR_BOTTOM_LEFT)
          },
        )
      } else {
        listOf(
          Feature.fromGeometry(LineString.fromLngLats(listOf(Point.fromLngLat(line.value, box.south), Point.fromLngLat(line.value, box.north)))),
          Feature.fromGeometry(Point.fromLngLat(line.value, box.north)).apply {
            addStringProperty("label", line.label)
            addStringProperty("anchor", Property.TEXT_ANCHOR_TOP_LEFT)
          },
        )
      }
    }
  return FeatureCollection.fromFeatures(features)
}

private fun viewBox(map: MapLibreMap): MapViewBox {
  val bounds = map.projection.visibleRegion.latLngBounds
  return MapViewBox(bounds.latitudeSouth, bounds.longitudeWest, bounds.latitudeNorth, bounds.longitudeEast, map.cameraPosition.zoom)
}

/**
 * A tap on a numbered bubble zooms in to where its pins part (the web cluster's default), centred on it. True when the
 * tap was on one.
 */
private fun zoomIntoCluster(map: MapLibreMap, screen: PointF, density: Float): Boolean {
  val slop = 4f * density
  val box = RectF(screen.x - slop, screen.y - slop, screen.x + slop, screen.y + slop)
  val cluster = map.queryRenderedFeatures(box, CLUSTERS).firstOrNull() ?: return false
  val point = cluster.geometry() as? Point ?: return false
  val source = map.style?.getSourceAs<GeoJsonSource>(SOURCE) ?: return false
  // To where this bubble first splits (it may split into smaller bubbles), at least one zoom step in.
  val zoom = source.getClusterExpansionZoom(cluster).toDouble().coerceAtLeast(map.cameraPosition.zoom + 1).coerceAtMost(CLUSTER_UNTIL_ZOOM.toDouble())
  map.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(point.latitude(), point.longitude()), zoom))
  return true
}

/** The site under a tap: on its badge or its arrow, within a finger's width (12 dp each way) of either. */
private fun siteAt(map: MapLibreMap, screen: PointF, density: Float): String? {
  val slop = 12f * density
  val box = RectF(screen.x - slop, screen.y - slop, screen.x + slop, screen.y + slop)
  return map.queryRenderedFeatures(box, ARROWS, BADGES).firstOrNull()?.getStringProperty("id")
}

private fun features(rows: List<SiteRow>): FeatureCollection =
  FeatureCollection.fromFeatures(
    rows.map { row ->
      val g = row.glance
      Feature.fromGeometry(Point.fromLngLat(row.site.lon, row.site.lat)).apply {
        addStringProperty("id", row.site.id)
        addStringProperty("name", row.site.name)
        addStringProperty("icon", g?.tone?.let(::iconName) ?: ICON_NONE)
        addNumberProperty("bearing", g?.arrowBearing ?: 0.0)
        addNumberProperty("opacity", g?.opacity ?: 0.9f)
        addStringProperty("tone", g?.tone?.name?.lowercase() ?: "none")
        // How far the arrow nudges, 0 to 1: the day chart's strength scale, none at slack.
        addNumberProperty("nudge", g?.strength?.takeIf { it != Strength.Slack }?.let(::strengthLevel) ?: 0f)
        // The ring follows the server's glance tone, as the badge's colour does.
        addBooleanProperty("pulse", g?.tone == GlanceTone.Stop)
      }
    }
  )

private const val ICON_NONE = "arrow-none"

private fun iconName(tone: GlanceTone) = "arrow-${tone.name.lowercase()}"

private fun addSiteLayers(context: Context, style: Style, colors: CurrentColors) {
  val density = context.resources.displayMetrics.density
  GlanceTone.entries.forEach { tone -> style.addImage(iconName(tone), arrowBitmap(density, colors.tone(tone).toArgb(), colors.ink.toArgb())) }
  style.addImage(ICON_NONE, dotBitmap(density, colors.foam.toArgb(), colors.ink.toArgb()))
  // The coordinate grid, under the pins: thin white lines and chart-style labels at the view's edges.
  style.addSource(GeoJsonSource(GRID, FeatureCollection.fromFeatures(emptyList())))
  style.addLayer(
    LineLayer(GRID_LINES, GRID)
      .withProperties(lineColor(Color.WHITE), lineOpacity(0.45f), lineWidth(1f))
      .withFilter(eq(geometryType(), literal("LineString")))
  )
  style.addLayer(
    SymbolLayer(GRID_LABELS, GRID)
      .withProperties(
        textField(get("label")),
        textFont(arrayOf(LABEL_FONT)),
        textSize(11f),
        textColor(Color.WHITE),
        textHaloColor(colors.ink.toArgb()),
        textHaloWidth(1.2f),
        textAnchor(get("anchor")),
        textOffset(arrayOf(0.3f, 0f)),
        textAllowOverlap(true),
        textIgnorePlacement(true),
      )
      .withFilter(eq(geometryType(), literal("Point")))
  )
  addPlaceNameLayers(style, colors)
  style.addSource(
    GeoJsonSource(
      SOURCE,
      FeatureCollection.fromFeatures(emptyList()),
      GeoJsonOptions()
        .withCluster(true)
        .withClusterMaxZoom(CLUSTER_UNTIL_ZOOM - 1)
        .withClusterRadius(CLUSTER_RADIUS)
        // A bubble holding a very strong site says so: its ring turns red (the web's bubbles show only the count).
        .withClusterProperty("pulse", literal("any"), get("pulse")),
    )
  )
  // A bubble carries point_count; a lone site does not.
  val lone = not(has("point_count"))
  // A very strong site's ring, under its badge; MapScreen's clock grows and fades it.
  style.addLayer(
    CircleLayer(PULSE, SOURCE)
      .withProperties(
        circleRadius(badgeRadius(1f)),
        circleColor(Color.TRANSPARENT),
        circleStrokeColor(colors.stop.toArgb()),
        circleStrokeWidth(2f),
        circleStrokeOpacity(0f),
        circlePitchAlignment(Property.CIRCLE_PITCH_ALIGNMENT_MAP),
      )
      .withFilter(Expression.all(lone, eq(get("pulse"), literal(true))))
  )
  // Each site a dark disc ringed in its colour, 26 dp inside one atoll, with the arrow on it.
  val tones = GlanceTone.entries.map { stop(it.name.lowercase(), literal(colorHex(colors.tone(it).toArgb()))) }.toTypedArray()
  style.addLayer(
    CircleLayer(BADGES, SOURCE)
      .withProperties(
        circleRadius(badgeRadius(1f)),
        circleColor(colors.ink.toArgb()),
        circleOpacity(0.78f),
        circleStrokeColor(toColor(match(get("tone"), literal(colorHex(colors.foam.toArgb())), *tones))),
        circleStrokeWidth(interpolate(linear(), zoom(), stop(5, 1f), stop(11, 1.6f))),
        circleStrokeOpacity(get("opacity")),
      )
      .withFilter(lone)
  )
  style.addLayer(
    SymbolLayer(ARROWS, SOURCE)
      .withProperties(
        iconImage(get("icon")),
        // Small over the whole chain, where 300 pins share a phone screen; full size inside one atoll.
        iconSize(interpolate(linear(), zoom(), stop(5, 0.45f), stop(8, 0.65f), stop(11, 0.9f), stop(13, 1f))),
        iconRotate(get("bearing")),
        iconOpacity(get("opacity")),
        iconRotationAlignment(Property.ICON_ROTATION_ALIGNMENT_MAP),
        iconAllowOverlap(true),
        iconIgnorePlacement(true),
      )
      .withFilter(lone)
  )
  style.addLayer(
    SymbolLayer(NAMES, SOURCE)
      .withProperties(
        textField(get("name")),
        textFont(arrayOf(LABEL_FONT)),
        textSize(12f),
        textColor(colors.foam.toArgb()),
        textHaloColor(colors.ink.toArgb()),
        textHaloWidth(1.5f),
        textAnchor(Property.TEXT_ANCHOR_TOP),
        textOffset(arrayOf(0f, 1.2f)),
        textOptional(true),
      )
      .withFilter(lone)
      .apply { minZoom = 10.5f }
  )
  // Several sites near each other at this zoom: one glass bubble with how many, as the web's dive-cluster. A tap zooms
  // in (zoomIntoCluster).
  style.addLayer(
    CircleLayer(CLUSTERS, SOURCE)
      .withProperties(
        circleRadius(BUBBLE_RADIUS),
        circleColor(colorHex(colors.glass.toArgb())),
        circleOpacity(colors.glass.alpha),
        circleStrokeColor(
          toColor(switchCase(eq(get("pulse"), literal(true)), literal(colorHex(colors.stop.toArgb())), literal(colorHex(colors.incoming.toArgb()))))
        ),
        circleStrokeWidth(2f),
        circleStrokeOpacity(0.7f),
      )
      .withFilter(has("point_count"))
  )
  style.addLayer(
    SymbolLayer(CLUSTER_COUNTS, SOURCE)
      .withProperties(
        textField(get("point_count_abbreviated")),
        textFont(arrayOf(LABEL_FONT)),
        textSize(12f),
        textColor(colors.foam.toArgb()),
        textAllowOverlap(true),
        textIgnorePlacement(true),
      )
      .withFilter(has("point_count"))
  )
  // Nothing to see: each badge's and bubble's room, from where island names start, so an island's name moves off a pin
  // or a bubble, or is left out, and never sits under one (the web's keepClear). Atoll names, further out, stay in
  // their lagoons under the bubbles, as on the web. Under the site names, so they are placed first and keep their spot
  // just below their own badge: MapLibre places the higher layers first.
  style.addLayerBelow(
    SymbolLayer(PIN_ROOM, SOURCE)
      .withProperties(
        iconImage(ICON_NONE),
        iconOpacity(0f),
        iconAllowOverlap(true),
        iconIgnorePlacement(false),
        iconPadding(PIN_ROOM_PADDING),
      )
      .apply { minZoom = PlaceNames.atollsUntil.toFloat() },
    NAMES,
  )
  // The site the page sent the diver to see: a foam ring round its badge, under the names so it leaves the label
  // readable. Wider than a bubble, so it still shows where the site is when it has merged into one.
  style.addSource(GeoJsonSource(HIGHLIGHT_SOURCE, FeatureCollection.fromFeatures(emptyList())))
  style.addLayerBelow(
    CircleLayer(HIGHLIGHT, HIGHLIGHT_SOURCE)
      .withProperties(
        circleRadius(badgeRadius(HIGHLIGHT_SCALE)),
        circleColor(Color.TRANSPARENT),
        circleStrokeColor(colors.foam.toArgb()),
        circleStrokeWidth(HIGHLIGHT_WIDTH),
        circlePitchAlignment(Property.CIRCLE_PITCH_ALIGNMENT_MAP),
      ),
    NAMES,
  )
}

/** Round the 14 dp dot, the room a badge (26 dp across) or a bubble (24 dp) takes, and a little more. */
private const val PIN_ROOM_PADDING = 8f

/** A badge's radius in dp at each zoom, times [scale]: 13 dp (26 dp across) from zoom 13, smaller over the chain. */
private fun badgeRadius(scale: Float) =
  interpolate(linear(), zoom(), *BADGE_STOPS.map { (at, radius) -> stop(at, radius * scale) }.toTypedArray())

private val BADGE_STOPS = listOf(5f to 6f, 8f to 8.5f, 11f to 11.5f, 13f to 13f)

/** [badgeRadius] worked out at a zoom. */
internal fun badgeRadiusAt(zoom: Float): Float {
  val above = BADGE_STOPS.indexOfFirst { it.first > zoom }
  if (above == 0) return BADGE_STOPS.first().second
  if (above < 0) return BADGE_STOPS.last().second
  val (fromZoom, from) = BADGE_STOPS[above - 1]
  val (toZoom, to) = BADGE_STOPS[above]
  return from + (to - from) * (zoom - fromZoom) / (toZoom - fromZoom)
}

/** How far the ring of a very strong site is kept clear, times its badge: past that it has all but faded. */
private const val PULSE_ROOM = 1.45f

/** The foam ring of the site the diver was sent to see: this many times its badge, and this wide, dp. */
private const val HIGHLIGHT_SCALE = 1.5f
private const val HIGHLIGHT_WIDTH = 3f

/** A site's badge or a bubble of several, as the map draws it now, with the ring round it. */
internal class MapPin(val lat: Double, val lon: Double, val radiusDp: Float)

/** The badges and bubbles in a view of [width] by [height] px, always in the same order. */
internal fun pinsShown(map: MapLibreMap, width: Int, height: Int): List<MapPin> {
  val badge = badgeRadiusAt(map.cameraPosition.zoom.toFloat())
  return map.queryRenderedFeatures(RectF(0f, 0f, width.toFloat(), height.toFloat()), BADGES, CLUSTERS, HIGHLIGHT).mapNotNull { feature ->
    val point = feature.geometry() as? Point ?: return@mapNotNull null
    val radius =
      when {
        feature.hasProperty("point_count") -> BUBBLE_RADIUS + 1
        // Only the badges say whether they pulse: the ring round one site is a bare point.
        !feature.hasProperty("pulse") -> badge * HIGHLIGHT_SCALE + HIGHLIGHT_WIDTH + 1
        feature.getBooleanProperty("pulse") -> badge * PULSE_ROOM + 1
        else -> badge + 1
      }
    MapPin(point.latitude(), point.longitude(), radius)
  }.sortedWith(compareBy({ it.lat }, { it.lon }, { it.radiusDp }))
}

private fun colorHex(argb: Int) = String.format(Locale.ROOT, "#%06x", argb and 0xFFFFFF)

/** An arrow pointing north (the layer rotates it) to sit on a badge, with a dark edge so it reads on any base. */
private fun arrowBitmap(density: Float, fill: Int, edge: Int): Bitmap {
  val size = (18 * density).toInt()
  val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
  val canvas = Canvas(bitmap)
  val s = size.toFloat()
  val path =
    Path().apply {
      moveTo(s * 0.5f, s * 0.06f)
      lineTo(s * 0.86f, s * 0.6f)
      lineTo(s * 0.6f, s * 0.55f)
      lineTo(s * 0.6f, s * 0.94f)
      lineTo(s * 0.4f, s * 0.94f)
      lineTo(s * 0.4f, s * 0.55f)
      lineTo(s * 0.14f, s * 0.6f)
      close()
    }
  canvas.drawPath(path, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = fill; style = Paint.Style.FILL })
  canvas.drawPath(
    path,
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = edge
      style = Paint.Style.STROKE
      strokeWidth = 1.2f * density
      strokeJoin = Paint.Join.ROUND
    },
  )
  return bitmap
}

/** A site with no forecast this hour: a plain dot, no arrow. */
private fun dotBitmap(density: Float, fill: Int, edge: Int): Bitmap {
  val size = (14 * density).toInt()
  val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
  val canvas = Canvas(bitmap)
  val r = size / 2f
  canvas.drawCircle(r, r, r * 0.8f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = edge })
  canvas.drawCircle(r, r, r * 0.55f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = fill })
  return bitmap
}

private const val SEAMARKS = "seamarks"
private const val GRID = "grid"
private const val GRID_LINES = "grid-lines"
private const val GRID_LABELS = "grid-labels"
private const val PLACE_NAMES = "place-names"
private const val PLACE_ATOLLS = "place-names-atolls"
private const val PIN_ROOM = "pin-room"

/**
 * Where a name sits round its point, the first that is clear: on it, else above it, else below it (the web's
 * placeLabels order), PlaceNames.LABEL_SHIFT_EM off the point.
 */
private val NAME_ANCHORS = arrayOf(Property.TEXT_ANCHOR_CENTER, Property.TEXT_ANCHOR_BOTTOM, Property.TEXT_ANCHOR_TOP)

/** A text width no name reaches, in ems: the names carry their own line breaks (PlaceNames.lines), as on the web. */
private const val NO_WRAP = 100f

/**
 * Atoll names: blue capitals, as the web's .dive-place-atoll; island names sand-coloured, as the web's .dive-place-label
 * (the web also sets them in italics, which the map font has none of). Both stay apart from the sites' foam-white names,
 * so a place name is never taken for a site. Plain numbers, not Color.rgb: this file's constants are set up in the JVM
 * unit tests (StyleJsonTest), where Android's Color has no body.
 */
private val ATOLL_NAME_COLOR = 0xFFBFE3F7.toInt()
private val ISLAND_NAME_COLOR = 0xFFEADFC4.toInt()

/**
 * The "Atoll names" and "Island names" layers, over the grid and under the pins (the web draws them under the pins too):
 * atoll names up to the zoom island names start, island names from their own zoom on, one layer per zoom step; which
 * names are given decides which layers show (MapScreen). MapLibre leaves out a name that would touch another; the layers
 * higher up, and the bigger names within one (their rank), are placed first, and the site names, above them all, win
 * over both; so do the pins and bubbles over island names (PIN_ROOM): an island name whose point one covers moves just
 * above or below it where that is clear.
 */
private fun addPlaceNameLayers(style: Style, colors: CurrentColors) {
  style.addSource(GeoJsonSource(PLACE_NAMES, FeatureCollection.fromFeatures(emptyList())))
  for (from in PlaceNames.islandZooms.reversed()) {
    style.addLayer(
      SymbolLayer("place-names-islands-${from.toInt()}", PLACE_NAMES)
        .withProperties(
          textField(get("name")),
          textFont(arrayOf(LABEL_FONT)),
          textSize(12f),
          textColor(ISLAND_NAME_COLOR),
          textHaloColor(colors.ink.toArgb()),
          textHaloWidth(1.4f),
          textLetterSpacing(0.02f),
          textMaxWidth(NO_WRAP),
          textPadding(4f),
          textVariableAnchor(NAME_ANCHORS),
          textRadialOffset(PlaceNames.LABEL_SHIFT_EM),
          symbolSortKey(get("rank")),
        )
        .withFilter(all(eq(get("atoll"), literal(false)), eq(get("minZoom"), literal(from))))
        .apply { minZoom = from.toFloat() }
    )
  }
  style.addLayer(
    SymbolLayer(PLACE_ATOLLS, PLACE_NAMES)
      .withProperties(
        textField(get("name")),
        textFont(arrayOf(LABEL_FONT)),
        textSize(12f),
        textColor(ATOLL_NAME_COLOR),
        textHaloColor(colors.ink.toArgb()),
        textHaloWidth(1.4f),
        textTransform(Property.TEXT_TRANSFORM_UPPERCASE),
        textLetterSpacing(0.12f),
        textMaxWidth(NO_WRAP),
        textPadding(4f),
        textVariableAnchor(NAME_ANCHORS),
        textRadialOffset(PlaceNames.LABEL_SHIFT_EM),
        symbolSortKey(get("rank")),
      )
      .withFilter(eq(get("atoll"), literal(true)))
      .apply { maxZoom = PlaceNames.atollsUntil.toFloat() }
  )
}

private fun placeFeatures(labels: List<PlaceLabel>): FeatureCollection =
  FeatureCollection.fromFeatures(
    labels.map { label ->
      Feature.fromGeometry(Point.fromLngLat(label.lon, label.lat)).apply {
        addStringProperty("name", label.text)
        addBooleanProperty("atoll", label.atoll)
        addNumberProperty("minZoom", label.minZoom)
        addNumberProperty("rank", label.rank)
      }
    }
  )

/** The base map's source and layer id in [styleJson]. */
internal const val BASE = "base"

/** Parent tiles may stand in from any zoom out: MapLibre's own behaviour, for a source not held to its zoom. */
private const val ANY_PARENT = 24

/**
 * Without signal, Esri cannot load the tiles for the zoom shown, and MapLibre stretches a coarser one it kept in their
 * place: blurry, and drawn over our sharper saved imagery under it. So with no signal and a saved atoll in view, the
 * base keeps to tiles of the zoom shown (those the diver has looked at) and the saved imagery fills the rest. With
 * signal, or away from saved atolls, a stretched tile is better than none and stays.
 */
internal fun holdBaseOverSavedImagery(map: MapLibreMap, style: Style, online: Boolean, imagery: List<ApiBounds>) {
  val base = style.getSource(BASE) ?: return
  val v = map.projection.visibleRegion.latLngBounds
  val held = !online && overlapsAny(v.latitudeSouth, v.longitudeWest, v.latitudeNorth, v.longitudeEast, imagery)
  base.maxOverscaleFactorForParentTiles = if (held) 0 else ANY_PARENT
}

/** Whether the box south/west/north/east overlaps any of [boxes]. */
internal fun overlapsAny(south: Double, west: Double, north: Double, east: Double, boxes: List<ApiBounds>): Boolean =
  boxes.any { it.south < north && it.north > south && it.west < east && it.east > west }

/** One raster source and its layer in the style. */
private data class Raster(
  val id: String,
  val tiles: String,
  val attribution: String,
  val maxZoom: Int,
  val opacity: Double = 1.0,
  val minZoom: Int? = null,
  val bounds: ApiBounds? = null,
)

/**
 * The app server's Sentinel-2 tiles (lib/imagery.ts): the one satellite imagery a saved atoll may download. The version
 * in the path is the server's IMAGERY_VERSION.
 */
internal const val SENTINEL2_VERSION = "s2-v1"
internal val SENTINEL2_TILES = "${BuildConfig.API_BASE_URL}/imagery/$SENTINEL2_VERSION/{z}/{x}/{y}.webp"

/**
 * The style the offline download reads (it needs a style URL); its tile URL is [SENTINEL2_TILES]. The version is in the
 * URL: MapLibreOfflineImagery keeps a saved region while the style URL is the same, so a new version downloads anew.
 */
internal val SENTINEL2_STYLE = "${BuildConfig.API_BASE_URL}/map-styles/sentinel2/$SENTINEL2_VERSION.json"
internal const val SENTINEL2_MIN_ZOOM = 8
internal const val SENTINEL2_MAX_ZOOM = 14

private const val OPENSEAMAP = "© <a href=\\\"https://www.openseamap.org/\\\">OpenSeaMap</a> contributors"

/**
 * A raster style: the map's dark [background] (all that shows under base "None"), the base, then the web's raster
 * overlays that are on in [overlays] (the seamarks), from the same servers as the web map. The credits show in the
 * map key (MapKey.kt), from MapLayers.credits. The Atlas overlays, the sheltered-water
 * shading and the grid are drawn on top by SiteMapView.
 */
internal fun styleJson(
  baseMap: BaseMap,
  overlays: Set<MapOverlay> = emptySet(),
  background: String = "#07151d",
  /** Saved atolls' boxes: our Sentinel-2 imagery goes under the satellite base there, for when Esri's cannot load. */
  imagery: List<ApiBounds> = emptyList(),
): String {
  val base =
    when (baseMap) {
      BaseMap.Satellite ->
        Raster(
          BASE,
          "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
          SATELLITE_CREDIT,
          18,
        )
      BaseMap.Street ->
        Raster(
          BASE,
          "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
          "© <a href=\\\"https://www.openstreetmap.org/copyright\\\">OpenStreetMap</a> contributors",
          19,
        )
      BaseMap.None -> null
    }
  // One source per saved atoll, each held to its box, so the imagery is only asked for where the phone has it saved:
  // online, Esri draws over it; offline, Esri's tiles fail and these show. Same URL as the saved download
  // (lib/imagery.ts imageryStyle), so MapLibre finds the saved tiles.
  val underlay =
    if (baseMap != BaseMap.Satellite) emptyList()
    else
      imagery.mapIndexed { i, box ->
        Raster("sentinel2-$i", SENTINEL2_TILES, SENTINEL2_CREDIT, SENTINEL2_MAX_ZOOM, minZoom = SENTINEL2_MIN_ZOOM, bounds = box)
      }
  val rasters =
    underlay + listOfNotNull(base) +
      RASTER_ORDER.filter { it in overlays }.map { overlay ->
        when (overlay) {
          MapOverlay.Seamarks -> Raster(SEAMARKS, "https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png", OPENSEAMAP, 18)
          else -> error("${overlay.key} is not a raster overlay")
        }
      }
  val sources =
    rasters.joinToString(",\n") {
      val extra =
        (it.minZoom?.let { z -> """, "minzoom": $z""" } ?: "") +
          (it.bounds?.let { b -> """, "bounds": [${b.west}, ${b.south}, ${b.east}, ${b.north}]""" } ?: "")
      """"${it.id}": { "type": "raster", "tiles": ["${it.tiles}"], "tileSize": 256, "maxzoom": ${it.maxZoom}$extra, "attribution": "${it.attribution}" }"""
    }
  val layers =
    listOf("""{ "id": "background", "type": "background", "paint": { "background-color": "$background" } }""") +
      rasters.map {
        val paint = if (it.opacity < 1.0) """, "paint": { "raster-opacity": ${it.opacity} }""" else ""
        """{ "id": "${it.id}", "type": "raster", "source": "${it.id}"$paint }"""
      }
  return """
    {
      "version": 8,
      "glyphs": "${BuildConfig.API_BASE_URL}/map-fonts/{fontstack}/{range}.pbf",
      "sources": { $sources },
      "layers": [${layers.joinToString(", ")}]
    }
  """
    .trimIndent()
}
