"""Open-boundary and surface forcing, hourly, Maldives wall clock (the app's own clock).

* Tide at every 1/12-degree point along all four edges from the app's own gauge-fitted harmonic tide
  (data/tide-constants.json: Male, Gan and Hanimaadhoo gauges, carried across the chain by the ocean model's tidal
  shape), the same tide the forecast uses. The feed's tide runs 30 to 40 minutes early, so it isn't used for timing.
* On top of it, the slow part of the ocean model's sea level (its 25-hour mean: the slope the monsoon drift leaves
  across the chain), and the slow part of the ocean current at the same points (its 25-hour mean: the drift without
  the feed's own tidal current, which runs on the feed's early tide clock), from Open-Meteo's marine API
  (Meteo-France SMOC, the feed the app reads). It is a surface current, so it may overstate the depth-mean drift. The boundary lets that current in and out (Flather), so the drift past and through the
  atoll is in the model, not only the tide.
* Wind at 10 m on a coarse grid over the domain (Open-Meteo forecast API). Optional: when it can't be fetched the
  run goes on without wind and says so in the results.
Everything is cached under cache/ so a rerun of the same window costs no calls.
"""
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import datetime as dt

import numpy as np

from .tide import Table

CELL = 1 / 12
MARINE = "https://marine-api.open-meteo.com/v1/marine"
WEATHER = "https://api.open-meteo.com/v1/forecast"
# The forecast API reaches back only about three months; older days come from its archive of past forecasts.
WEATHER_PAST = "https://historical-forecast-api.open-meteo.com/v1/forecast"
WEATHER_BACK_DAYS = 80
TZ = "Indian/Maldives"


def _get(url, path):
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    for attempt in range(5):
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                body = json.load(r)
            break
        except (urllib.error.URLError, OSError, ValueError):
            if attempt == 4:
                raise
            time.sleep(2 ** (attempt + 1))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(body, f)
    return body


def running_mean(a, half=12):
    """25-hour running mean along time (axis 0) of hourly rows, the ends padded with their edge values."""
    pad = np.pad(a, ((half, half), (0, 0)), mode="edge")
    return np.stack([pad[k:k + 2 * half + 1].mean(0) for k in range(a.shape[0])])


def centres(a, b):
    return [round((k + 0.5) * CELL, 4) for k in range(math.floor(a / CELL - 0.5), math.ceil(b / CELL - 0.5) + 1)]


def marine_point(lat, lon, start, end, cache):
    q = urllib.parse.urlencode({"latitude": f"{lat:.4f}", "longitude": f"{lon:.4f}",
                                "hourly": "sea_level_height_msl,ocean_current_velocity,ocean_current_direction",
                                "cell_selection": "sea", "timezone": TZ, "start_date": start, "end_date": end})
    b = _get(f"{MARINE}?{q}", os.path.join(cache, "marine", f"{start}_{end}_{lat:.4f}_{lon:.4f}.json"))["hourly"]
    eta = np.array([np.nan if x is None else x for x in b["sea_level_height_msl"]], float)
    sp = np.array([x or 0 for x in b["ocean_current_velocity"]], float) / 3.6  # km/h to m/s
    to = np.radians([x or 0 for x in b["ocean_current_direction"]])  # direction the water flows toward
    return b["time"], eta, sp * np.sin(to), sp * np.cos(to)


def wind_points(domain, start, end, cache, n=3):
    """10 m wind on an n x n lattice over the domain. Returns (lats, lons, u[t,i,j], v[t,i,j]) or None."""
    lats = np.linspace(domain["south"], domain["north"], n); lons = np.linspace(domain["west"], domain["east"], n)
    q = urllib.parse.urlencode({"latitude": ",".join(f"{la:.3f}" for la in lats for _ in lons),
                                "longitude": ",".join(f"{lo:.3f}" for _ in lats for lo in lons),
                                "hourly": "wind_speed_10m,wind_direction_10m", "wind_speed_unit": "ms",
                                "timezone": TZ, "start_date": start, "end_date": end})
    try:
        import datetime as _dt
        old = _dt.date.fromisoformat(start[:10]) < _dt.date.today() - _dt.timedelta(days=WEATHER_BACK_DAYS)
        body = _get(f"{WEATHER_PAST if old else WEATHER}?{q}", os.path.join(cache, "wind", f"{start}_{end}_{domain['south']:.3f}_{domain['west']:.3f}_{n}.json"))
    except Exception as e:  # blocked network, quota: run without wind
        print(f"  wind not available ({type(e).__name__}); running without wind", file=sys.stderr)
        return None
    body = body if isinstance(body, list) else [body]
    sp = np.array([b["hourly"]["wind_speed_10m"] for b in body], float).T.reshape(-1, n, n)
    frm = np.radians(np.array([b["hourly"]["wind_direction_10m"] for b in body], float).T.reshape(-1, n, n))
    return lats, lons, -sp * np.sin(frm), -sp * np.cos(frm)  # wind blows from frm, so it pushes toward frm + 180


def build(domain, start, end, cache, wind=True):
    lats = centres(domain["south"], domain["north"]); lons = centres(domain["west"], domain["east"])
    # The ocean-model cell just inside each edge (cell_selection=sea moves it off land if needed).
    w_lon, e_lon = lons[0] + CELL, lons[-1] - CELL
    s_lat, n_lat = lats[0] + CELL, lats[-1] - CELL
    pts = ([("w", la, w_lon) for la in lats] + [("e", la, e_lon) for la in lats]
           + [("s", s_lat, lo) for lo in lons] + [("n", n_lat, lo) for lo in lons])
    got = {}
    for k, (edge, la, lo) in enumerate(pts):
        got.setdefault(edge, []).append(marine_point(la, lo, start, end, cache))
        if k % 20 == 0:
            print(f"  ocean edge points {k + 1}/{len(pts)}", file=sys.stderr, flush=True)
    times = got["w"][0][0]
    # Wall clock (Maldives, UTC+5) to UTC for the tide.
    utc = [dt.datetime.fromisoformat(t).replace(tzinfo=dt.timezone.utc) - dt.timedelta(hours=5) for t in times]
    table = Table()
    coords = {"w": [(la, w_lon) for la in lats], "e": [(la, e_lon) for la in lats],
              "s": [(s_lat, lo) for lo in lons], "n": [(n_lat, lo) for lo in lons]}
    out = {"times": times, "lats": lats, "lons": lons, "edges": {}}
    for edge, ps in got.items():
        eta = np.array([p[1] for p in ps]).T  # [t, point]
        bad = np.isnan(eta).all(0)
        if bad.all():
            raise SystemExit(f"no sea level on the {edge} edge")
        if bad.any():  # a land-locked cell: take the edge mean there
            eta[:, bad] = np.nanmean(eta[:, ~bad], axis=1)[:, None]
        eta = np.where(np.isnan(eta), np.nanmean(eta, axis=1, keepdims=True), eta)
        # Keep only the ocean model's slow level (25-hour running mean); the tide itself comes from the gauge fit.
        slow = running_mean(eta)
        tide = np.array([table.tide(la, lo, utc) for la, lo in coords[edge]]).T
        eta = slow + tide
        # The feed's current is the total surface current: ocean drift plus its own tidal current (on the feed's tide
        # clock, 30 to 40 minutes early) plus wave drift. Keep only its 25-hour mean, the drift, as the boundary
        # current; the tidal current then comes from the model's own response to the gauge tide at the edges.
        out["edges"][edge] = {"eta": eta, "u": running_mean(np.array([p[2] for p in ps]).T),
                              "v": running_mean(np.array([p[3] for p in ps]).T)}
    out["wind"] = wind_points(domain, start, end, cache) if wind else None
    e = out["edges"]
    allu = np.concatenate([e[k]["u"] for k in e], 1); allv = np.concatenate([e[k]["v"] for k in e], 1)
    out["summary"] = {
        "hours": len(times), "from": times[0], "to": times[-1], "edgePoints": len(pts), "tide": "gauge-fitted harmonic tide (data/tide-constants.json)",
        "tideRangeM": [round(float(e["e"]["eta"].mean(1).min()), 2), round(float(e["e"]["eta"].mean(1).max()), 2)],
        "oceanCurrent": "SMOC surface current, 25-hour mean (drift only)", "oceanCurrentMeanMs": round(float(np.hypot(allu, allv).mean()), 2),
        "oceanCurrentTowardDeg": round(math.degrees(math.atan2(allu.mean(), allv.mean())) % 360),
        "wind": "Open-Meteo 10 m wind" if out["wind"] is not None else "none (not available)"}
    return out
