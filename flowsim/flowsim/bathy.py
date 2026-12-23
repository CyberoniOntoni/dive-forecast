"""The Rasheed et al. (2021) Maldives bathymetry grid (doi:10.1029/2020EA001207), for the atoll models.

The grid (data/sources/rasheed-2021/Surface0_35s.nc, 3 GB, 0.35 arc-second, about 10.5 m) is built from satellite
depths down to about 20 m, about 13,000 depths digitised from charts between 20 and 200 m, and GEBCO deeper. Below
20 m it rests on chart soundings; above it the satellite part can stop short of the real floor (it cannot see much
past 15 to 20 m), so a reading shallower than SATURATED_M is kept but marked low.

The 3 GB file is not needed on the PC: `python -m flowsim bathy ATOLL` (run once wherever the file is) writes
  * bathy/<run>.npz: the grid over the run's domain, averaged to about 50 m (depth in decimetres, positive down);
  * grid_sills.json: each rim opening's sill on the full grid: the depth of the deepest way across the rim from the
    lagoon to the sea inside a box round the opening (the "saddle"), with its confidence.
Both are committed, and grid.py reads them when they exist.
"""
import json
import math
import os

import numpy as np

from . import data

GRID = os.path.join(data.REPO, "data", "sources", "rasheed-2021", "Surface0_35s.nc")
DIR = os.path.join(data.TOOL, "bathy")
SILLS = os.path.join(data.TOOL, "grid_sills.json")
SATURATED_M = 20.0
BLOCK = 5  # 5 x 0.35" = about 52 m
CAP_DM = 2600  # 260 m, in decimetres
CREDIT = ("Rasheed, Warder, Plancherel and Piggott (2021), An Improved Gridded Bathymetric Data Set and Tidal Model "
          "for the Maldives Archipelago, Earth and Space Science 8, e2020EA001207")


def path(run):
    return os.path.join(DIR, f"{run}.npz")


def load(run):
    """(lat0, lon0, dlat, dlon, depth[m, positive down, NaN unobserved]) for a run, or None."""
    p = path(run)
    if not os.path.exists(p):
        return None
    z = np.load(p)
    d = z["depth_dm"].astype(np.float32) / 10
    d[z["depth_dm"] == np.iinfo(np.int16).min] = np.nan
    return float(z["lat0"]), float(z["lon0"]), float(z["dlat"]), float(z["dlon"]), d


def sample(b, lat, lon):
    """Nearest-cell depth of the extract at lat/lon arrays (NaN outside it)."""
    lat0, lon0, dlat, dlon, d = b
    i = np.round((np.asarray(lat) - lat0) / dlat).astype(int); j = np.round((np.asarray(lon) - lon0) / dlon).astype(int)
    i, j = np.broadcast_arrays(i, j)
    ok = (i >= 0) & (i < d.shape[0]) & (j >= 0) & (j < d.shape[1])
    out = np.full(np.shape(i), np.nan, np.float32)
    out[ok] = d[i[ok], j[ok]]
    return out


def sills():
    if not os.path.exists(SILLS):
        return {}
    with open(SILLS, encoding="utf-8") as f:
        return json.load(f)["openings"]


def sill_key(o):
    return f"{o['lat']:.4f},{o['lon']:.4f}"


def _open():
    import netCDF4
    if not os.path.exists(GRID):
        raise SystemExit(f"No grid at {GRID}. Download Surface0_35s.nc (see FORECAST_MODEL.md, Rasheed 2021) first.")
    ds = netCDF4.Dataset(GRID)
    lat, lon = ds["lat"], ds["lon"]
    return ds, float(lat[0]), float(lon[0]), float(lat[1] - lat[0]), float(lon[1] - lon[0])


def _window(ds, lat0, lon0, dlat, dlon, south, north, west, east):
    i0 = max(int(math.floor((south - lat0) / dlat)), 0); i1 = min(int(math.ceil((north - lat0) / dlat)) + 1, ds["lat"].shape[0])
    j0 = max(int(math.floor((west - lon0) / dlon)), 0); j1 = min(int(math.ceil((east - lon0) / dlon)) + 1, ds["lon"].shape[0])
    z = ds["z"][i0:i1, j0:j1]
    return i0, j0, -np.ma.filled(z.astype(np.float32), np.nan)  # elevation to depth


def _saddle(depth, src, dst):
    """Deepest d such that cells at least d deep join src to dst (4-connected), or None."""
    from scipy import ndimage
    finite = np.isfinite(depth)
    lo, hi = 0.0, float(np.nanmax(np.where(finite, depth, np.nan))) if finite.any() else 0.0

    def joins(d):
        lab, _ = ndimage.label(finite & (depth >= d))
        a = set(np.unique(lab[src & (lab > 0)])); b = set(np.unique(lab[dst & (lab > 0)]))
        return bool(a & b)
    if not joins(0.5):
        return None
    lo = 0.5
    while hi - lo > 0.25:
        mid = 0.5 * (lo + hi)
        lo, hi = (mid, hi) if joins(mid) else (lo, mid)
    return round(lo * 2) / 2


def extract(names=None, log=print):
    from PIL import Image, ImageDraw
    from . import grid
    ds, lat0, lon0, dlat, dlon = _open()
    os.makedirs(DIR, exist_ok=True)
    old = sills()
    ways = data.outlines()
    for key, r in data.runs().items():
        if names and key not in names and not set(names) & set(r["atolls"]):
            continue
        dom = grid.domain_for(r)
        i0, j0, d = _window(ds, lat0, lon0, dlat, dlon, dom["south"], dom["north"], dom["west"], dom["east"])
        ny, nx = (d.shape[0] // BLOCK) * BLOCK, (d.shape[1] // BLOCK) * BLOCK
        blk = d[:ny, :nx].reshape(ny // BLOCK, BLOCK, nx // BLOCK, BLOCK)
        cnt = np.isfinite(blk).sum(axis=(1, 3))
        mean = np.where(cnt > 0, np.nansum(blk, axis=(1, 3)) / np.maximum(cnt, 1), np.nan)
        # The models stop at 250 m (grid.MAX_DEPTH_M); deeper water is kept as 260 m, which makes the file far smaller.
        dm = np.where(np.isfinite(mean), np.clip(np.round(mean * 10), -32000, CAP_DM), np.iinfo(np.int16).min).astype(np.int16)
        c0 = (BLOCK - 1) / 2
        np.savez_compressed(path(key), depth_dm=dm, lat0=lat0 + (i0 + c0) * dlat, lon0=lon0 + (j0 + c0) * dlon,
                            dlat=dlat * BLOCK, dlon=dlon * BLOCK, credit=CREDIT)
        log(f"{key}: grid {d.shape[0]} x {d.shape[1]} cells, extract {dm.shape[0]} x {dm.shape[1]} at about 52 m -> {path(key)}")
        # Sills of the run's rim openings on the full grid.
        ring = np.asarray(ways[r["way"]])
        for o in data.openings():
            if not set(r["atolls"]) & set(o["atollIds"]):
                continue
            R = o["widthM"] / 2 + 400
            dla = R / 111_320; dlo = R / (111_320 * math.cos(math.radians(o["lat"])))
            a = int(round((o["lat"] - dla - lat0) / dlat)) - i0; b = int(round((o["lat"] + dla - lat0) / dlat)) - i0 + 1
            c = int(round((o["lon"] - dlo - lon0) / dlon)) - j0; e = int(round((o["lon"] + dlo - lon0) / dlon)) - j0 + 1
            box = d[max(a, 0):b, max(c, 0):e]
            if box.size == 0:
                continue
            la = lat0 + (i0 + max(a, 0) + np.arange(box.shape[0])) * dlat; lo = lon0 + (j0 + max(c, 0) + np.arange(box.shape[1])) * dlon
            # Inside/outside the outline, each kept 150 m back from it so the two sides never touch.
            img = Image.new("1", (box.shape[1], box.shape[0]), 0)
            ImageDraw.Draw(img).polygon([((q[1] - lo[0]) / dlon, (q[0] - la[0]) / dlat) for q in ring], fill=1)
            inside = np.asarray(img, dtype=bool)
            Y, X = np.meshgrid((la - o["lat"]) * 111_320, (lo - o["lon"]) * 111_320 * math.cos(math.radians(o["lat"])), indexing="ij")
            px = (ring[:, 1] - o["lon"]) * 111_320 * math.cos(math.radians(o["lat"])); py = (ring[:, 0] - o["lat"]) * 111_320
            dist = grid.dist_to_polyline(X, Y, px, py)
            disc = np.hypot(X, Y) <= R
            src = disc & inside & (dist > 150); dst = disc & ~inside & (dist > 150)
            s = _saddle(np.where(disc, box, np.nan), src, dst) if src.any() and dst.any() else None
            rec = {"lat": o["lat"], "lon": o["lon"], "widthM": o["widthM"], "sites": o["sites"], "atolls": o["atollIds"]}
            if s is None:
                rec.update(sillM=None, confidence="none", note="no way across the rim in the grid (reef or unobserved cells)")
            else:
                rec.update(sillM=s, confidence="ok" if s >= SATURATED_M else "low",
                           note="chart-based depth" if s >= SATURATED_M else f"shallower than {SATURATED_M:.0f} m: satellite part, may stop short of the floor")
            old[sill_key(o)] = rec
        live = {sill_key(o) for o in data.openings()}
        old = {k: v for k, v in old.items() if k in live}  # gaps since closed or retraced
        with open(SILLS, "w", encoding="utf-8") as f:
            json.dump({"note": "Rim-opening sills on the Rasheed 2021 grid (python -m flowsim bathy): the depth of the deepest way across the rim "
                               "from the lagoon to the sea within the opening's half width plus 400 m. confidence ok = 20 m or deeper (chart "
                               "soundings); low = shallower (satellite depths, which stop short of deep floors).",
                       "credit": CREDIT, "openings": old}, f, indent=1)
        log(f"{key}: sills -> {SILLS}")
