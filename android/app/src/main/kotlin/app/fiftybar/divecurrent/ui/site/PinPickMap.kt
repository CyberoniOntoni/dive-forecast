package app.fiftybar.divecurrent.ui.site

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.fiftybar.divecurrent.data.api.ApiLatLon
import app.fiftybar.divecurrent.domain.PinMoveMath
import app.fiftybar.divecurrent.ui.map.BaseMap
import app.fiftybar.divecurrent.ui.map.styleJson
import app.fiftybar.divecurrent.ui.theme.CurrentTheme
import kotlinx.coroutines.flow.first
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.PropertyFactory.circleColor
import org.maplibre.android.style.layers.PropertyFactory.circleRadius
import org.maplibre.android.style.layers.PropertyFactory.circleStrokeColor
import org.maplibre.android.style.layers.PropertyFactory.circleStrokeWidth
import org.maplibre.android.style.layers.PropertyFactory.lineColor
import org.maplibre.android.style.layers.PropertyFactory.lineDasharray
import org.maplibre.android.style.layers.PropertyFactory.lineWidth
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point

private const val NOW = "pin-now"
private const val PICKED = "pin-picked"
private const val LINE = "pin-line"

/** The web picker's colours (components/PinPickerMap.tsx): the pin now a red ring, the new spot a green dot. */
private const val NOW_RED = 0xFFFF6B5E.toInt()
private const val PICKED_GREEN = 0xFF5EE0A0.toInt()

/**
 * A satellite map for "Wrong pin?", as the web's: the pin now as a red ring, and once the diver taps, the new spot as a
 * green dot joined to it by a dashed line. A tap anywhere moves the dot; pinch and drag move the map. It opens on the
 * pin, or framed on both spots when one is picked already ([PinMoveMath.zoomFor]). Each new [answer] from the server
 * frames them again if either is out of view: the spot can then be another one than the diver tapped.
 */
@Composable
fun PinPickMap(pin: ApiLatLon, picked: ApiLatLon?, answer: Any?, onPick: (ApiLatLon) -> Unit, label: String, modifier: Modifier = Modifier) {
  val context = LocalContext.current
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  val colors = CurrentTheme.colors
  val mapView = remember { MapView(context).apply { onCreate(null) } }
  var map by remember { mutableStateOf<MapLibreMap?>(null) }
  var style by remember { mutableStateOf<Style?>(null) }
  val pick by rememberUpdatedState(onPick)
  val density = LocalDensity.current.density
  var size by remember { mutableStateOf(IntSize.Zero) }
  var framed by remember { mutableStateOf(false) }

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
      m.cameraPosition = CameraPosition.Builder().target(LatLng(pin.lat, pin.lon)).zoom(PinMoveMath.CLOSE_ZOOM).build()
      m.uiSettings.isRotateGesturesEnabled = false
      m.uiSettings.isTiltGesturesEnabled = false
      m.uiSettings.isCompassEnabled = false
      m.uiSettings.isLogoEnabled = false
      m.addOnMapClickListener { point ->
        pick(ApiLatLon(point.latitude, point.longitude))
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

  // Both spots in view when the map opens (a move still waiting, or the screen turned) and after each answer.
  LaunchedEffect(map, answer) {
    val m = map ?: return@LaunchedEffect
    // The answer changes the form under the map, and with it the map's height: let that be laid out first.
    repeat(2) { withFrameNanos {} }
    val shown = snapshotFlow { size }.first { it.width > 0 && it.height > 0 }
    val spot = picked ?: pin
    val edge = PinMoveMath.EDGE_DP * density / 2
    val inView =
      listOf(pin, spot).all {
        val at = m.projection.toScreenLocation(LatLng(it.lat, it.lon))
        at.x >= edge && at.x <= shown.width - edge && at.y >= edge && at.y <= shown.height - edge
      }
    if (framed && inView) return@LaunchedEffect
    val zoom = PinMoveMath.zoomFor(pin.lat, pin.lon, spot.lat, spot.lon, shown.width / density.toDouble(), shown.height / density.toDouble())
    val both = CameraUpdateFactory.newLatLngZoom(LatLng((pin.lat + spot.lat) / 2, (pin.lon + spot.lon) / 2), zoom)
    if (framed) m.animateCamera(both) else m.moveCamera(both)
    framed = true
  }

  LaunchedEffect(map) {
    val m = map ?: return@LaunchedEffect
    style = null
    m.setStyle(Style.Builder().fromJson(styleJson(BaseMap.Satellite))) { loaded ->
      val empty = FeatureCollection.fromFeatures(emptyList())
      loaded.addSource(GeoJsonSource(LINE, empty))
      loaded.addSource(GeoJsonSource(NOW, empty))
      loaded.addSource(GeoJsonSource(PICKED, empty))
      val ink = colors.ink.toArgb()
      loaded.addLayer(LineLayer(LINE, LINE).withProperties(lineColor(android.graphics.Color.WHITE), lineWidth(2f), lineDasharray(arrayOf(3f, 3f))))
      loaded.addLayer(
        CircleLayer(NOW, NOW).withProperties(circleRadius(10f), circleColor(0x00000000), circleStrokeColor(NOW_RED), circleStrokeWidth(3.5f))
      )
      loaded.addLayer(
        CircleLayer(PICKED, PICKED).withProperties(circleRadius(10f), circleColor(PICKED_GREEN), circleStrokeColor(ink), circleStrokeWidth(3f))
      )
      style = loaded
    }
  }

  LaunchedEffect(style, pin, picked) {
    val s = style ?: return@LaunchedEffect
    val now = Point.fromLngLat(pin.lon, pin.lat)
    s.getSourceAs<GeoJsonSource>(NOW)?.setGeoJson(Feature.fromGeometry(now))
    val spot = picked?.let { Point.fromLngLat(it.lon, it.lat) }
    s.getSourceAs<GeoJsonSource>(PICKED)?.setGeoJson(FeatureCollection.fromFeatures(listOfNotNull(spot?.let { Feature.fromGeometry(it) })))
    s.getSourceAs<GeoJsonSource>(LINE)
      ?.setGeoJson(FeatureCollection.fromFeatures(listOfNotNull(spot?.let { Feature.fromGeometry(LineString.fromLngLats(listOf(now, it))) })))
  }

  AndroidView(factory = { mapView }, modifier = modifier.onSizeChanged { size = it }.semantics { contentDescription = label })
}
