"""Builds benchmark fixture variants from a Copernicus SMOC download (experiment only).

Usage: python make_fixtures.py <smoc.nc> <fixtures dir> <out root>
Writes <out root>/cop-total, cop-drift (uo + Stokes, no tide) and cop-ocean (uo alone), each a copy of the fixtures
with only ocean_current_* replaced, and prints how Copernicus compares with the fixtures (Open-Meteo's copy).
"""
import json, os, sys, copy
import numpy as np
import xarray as xr

nc, fixdir, outroot = sys.argv[1:4]
ds = xr.open_dataset(nc)
for name in ("depth", "elevation"):
    if name in ds.dims:
        ds = ds.isel({name: 0})
print("time", str(ds.time.values[0]), "to", str(ds.time.values[-1]), "grid", ds.latitude.size, "x", ds.longitude.size)

# The SMOC cell Open-Meteo used for each fixture (its response's own latitude and longitude, read Dec 18).
CELL = {
    "3.4458_73.8091": (3.4583, 73.7917), "3.5933_73.5256": (3.625, 73.5417), "3.5950_73.5308": (3.625, 73.5417),
    "3.6000_73.5235": (3.625, 73.5417), "3.6155_73.4824": (3.625, 73.4583), "3.8806_73.4757": (3.875, 73.5417),
    "3.9005_73.5042": (3.875, 73.5417), "4.0614_73.5746": (4.0417, 73.5417), "4.2094_73.5447": (4.2083, 73.625),
    "4.2397_73.0153": (4.2083, 73.0417), "4.2856_73.0185": (4.2917, 73.0417), "4.3153_73.0453": (4.2917, 73.0417),
    "5.5846_73.4711": (5.625, 73.4583),
}

def uv(spd, deg):
    r = np.radians(deg)
    return spd * np.sin(r), spd * np.cos(r)

def to_spd_dir(u, v):
    return float(np.hypot(u, v)), float(np.degrees(np.arctan2(u, v)) % 360)

def read_fixture(d):
    if "hours" in d:
        h = d["hours"]
        t = [x["time"] for x in h]
        s = np.array([np.nan if x["currentVelocityMs"] is None else x["currentVelocityMs"] for x in h], float)
        g = np.array([np.nan if x["currentDirectionDeg"] is None else x["currentDirectionDeg"] for x in h], float)
    else:
        H = d["body"]["hourly"]
        t = H["time"]
        s = np.array([np.nan if x is None else x for x in H["ocean_current_velocity"]], float) / 3.6
        g = np.array([np.nan if x is None else x for x in H["ocean_current_direction"]], float)
    return t, *uv(s, g)

def write_fixture(d, series):
    d = copy.deepcopy(d)
    if "hours" in d:
        for h, (u, v) in zip(d["hours"], series):
            if h["currentVelocityMs"] is None or not np.isfinite(u):
                continue
            h["currentVelocityMs"], h["currentDirectionDeg"] = to_spd_dir(u, v)
    else:
        H = d["body"]["hourly"]
        for i, (u, v) in enumerate(series):
            if H["ocean_current_velocity"][i] is None or not np.isfinite(u):
                continue
            s, g = to_spd_dir(u, v)
            H["ocean_current_velocity"][i] = round(s * 3.6, 3)
            H["ocean_current_direction"][i] = round(g, 1)
    return d

def mean25(x):
    out = np.full_like(x, np.nan)
    out[12:-12] = np.convolve(x, np.ones(25) / 25, "valid")
    return out

variants = {"cop-total": ("utotal", "vtotal"), "cop-drift": None, "cop-ocean": ("uo", "vo")}
for v in variants:
    os.makedirs(os.path.join(outroot, v), exist_ok=True)

best_lags = []
for fname in sorted(os.listdir(fixdir)):
    key = fname[:-5]
    d = json.load(open(os.path.join(fixdir, fname)))
    times, fu, fv = read_fixture(d)
    lat, lon = CELL[key]
    # Fixture times are Maldives wall clock (UTC+5).
    utc = np.array(times, dtype="datetime64[m]") - np.timedelta64(5, "h")
    # Open-Meteo names a cell half a grid step off Copernicus's centres, so take the neighbouring SMOC cell whose total
    # current matches the fixture best: the one Open-Meteo served.
    step = 1 / 12
    candidates = []
    for dlat in (-2 * step, -step, 0, step, 2 * step):
        for dlon in (-2 * step, -step, 0, step, 2 * step):
            c = ds.sel(latitude=lat + dlat, longitude=lon + dlon, method="nearest")
            x = utc.astype("datetime64[ns]")
            du = c["utotal"].interp(time=x).values - fu
            dv = c["vtotal"].interp(time=x).values - fv
            err = float(np.sqrt(np.nanmean(du ** 2 + dv ** 2)))
            if np.isfinite(err):
                candidates.append((err, float(c.latitude), float(c.longitude)))
    _, clat, clon = min(candidates)
    cell = ds.sel(latitude=clat, longitude=clon)

    def at(var, lag_h=0):
        series = cell[var]
        x = (utc + np.timedelta64(lag_h * 60, "m")).astype("datetime64[ns]")
        return series.interp(time=x).values.astype(float)

    rms = {}
    for lag in (-2, -1, 0, 1, 2):
        du, dv = at("utotal", lag) - fu, at("vtotal", lag) - fv
        rms[lag] = float(np.sqrt(np.nanmean(du ** 2 + dv ** 2)))
    lag = min(rms, key=rms.get)
    best_lags.append(lag)
    tu, tv = at("utide", lag), at("vtide", lag)
    leak = np.hypot(mean25(tu), mean25(tv))
    total = np.hypot(mean25(fu), mean25(fv))
    print(
        f"{key} cell {float(cell.latitude):.4f},{float(cell.longitude):.4f}: rms vs fixture by lag "
        + " ".join(f"{k:+d}h {v:.3f}" for k, v in rms.items())
        + f" | tide speed p95 {np.nanpercentile(np.hypot(tu, tv), 95):.2f}"
        + f" | tide left in 25 h mean median {np.nanmedian(leak):.3f} max {np.nanmax(leak):.3f}"
        + f" | 25 h drift median {np.nanmedian(total):.3f} m/s"
    )
    for v, names in variants.items():
        if names is None:
            su, sv = at("uo", lag) + at("vsdx", lag), at("vo", lag) + at("vsdy", lag)
        else:
            su, sv = at(names[0], lag), at(names[1], lag)
        json.dump(write_fixture(d, list(zip(su, sv))), open(os.path.join(outroot, v, fname), "w"))
print("best lags", best_lags)
