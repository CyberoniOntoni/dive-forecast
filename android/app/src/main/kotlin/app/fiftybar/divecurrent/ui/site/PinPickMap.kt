package app.fiftybar.divecurrent.ui.site

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.fiftybar.divecurrent.data.api.ApiLatLon
import app.fiftybar.divecurrent.domain.PinMoveMath
import app.fiftybar.divecurrent.ui.map.BaseMap
import app.fiftybar.divecurrent.ui.map.styleJson
import app.fiftybar.divecurrent.ui.theme.CurrentTheme
import org.maplibre.android.camera.CameraPosition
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
 * pin, or framed on both spots when one is picked already ([PinMoveMath.zoomFor]).
 */
@Composable
fun PinPickMap(pin: ApiLatLon, picked: ApiLatLon?, onPick: (ApiLatLon) -> Unit, label: String, modifier: Modifier = Modifier) {
  val context = LocalContext.current
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  val colors = CurrentTheme.colors
  val mapView = remember { MapView(context).apply { onCreate(null) } }
  var map by remember { mutableStateOf<MapLibreMap?>(null) }
  var style by remember { mutableStateOf<Style?>(null) }
  val pick by rememberUpdatedState(onPick)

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
      // With a spot already picked (a move still waiting, or the screen turned) both show, however far apart.
      val spot = picked ?: pin
      m.cameraPosition =
        CameraPosition.Builder()
          .target(LatLng((pin.lat + spot.lat) / 2, (pin.lon + spot.lon) / 2))
          .zoom(PinMoveMath.zoomFor(PinMoveMath.metres(pin.lat, pin.lon, spot.lat, spot.lon)))
          .build()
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

  AndroidView(factory = { mapView }, modifier = modifier.semantics { contentDescription = label })
}
