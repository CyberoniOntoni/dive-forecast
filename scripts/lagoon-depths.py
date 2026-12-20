"""Lagoon floor round each site on the Rasheed et al. (2021) Maldives bathymetry grid. Reads sites on stdin, prints JSON."""

import json
import math
import sys
from pathlib import Path

import netCDF4
import numpy as np

GRID = Path(__file__).resolve().parents[1] / "data" / "sources" / "rasheed-2021" / "Surface0_35s.nc"
# Shallower than this is reef top, not the floor the water crosses.
REEF_M = 5.0
RADIUS_KM = 1.0
KM_PER_DEG_LAT = 110.57
KM_PER_DEG_LON = 111.32


def main() -> None:
    if not GRID.exists():
        raise SystemExit(f"No grid at {GRID}")
    sites = json.load(sys.stdin)
    ds = netCDF4.Dataset(GRID)
    lat0, lon0 = float(ds["lat"][0]), float(ds["lon"][0])
    dlat, dlon = float(ds["lat"][1] - ds["lat"][0]), float(ds["lon"][1] - ds["lon"][0])
    out = []
    for site in sites:
        km_lon = KM_PER_DEG_LON * math.cos(math.radians(site["lat"]))
        half_lat, half_lon = RADIUS_KM / KM_PER_DEG_LAT, RADIUS_KM / km_lon
        i0 = int((site["lat"] - half_lat - lat0) / dlat)
        i1 = int((site["lat"] + half_lat - lat0) / dlat) + 1
        j0 = int((site["lon"] - half_lon - lon0) / dlon)
        j1 = int((site["lon"] + half_lon - lon0) / dlon) + 1
        # Grid z is elevation; flip to depth, positive down. A masked cell is unobserved.
        depth = -np.ma.filled(ds["z"][i0:i1, j0:j1].astype(float), np.nan)
        lats = lat0 + dlat * np.arange(i0, i0 + depth.shape[0])
        lons = lon0 + dlon * np.arange(j0, j0 + depth.shape[1])
        lon_grid, lat_grid = np.meshgrid(lons, lats)
        near = np.hypot((lat_grid - site["lat"]) * KM_PER_DEG_LAT, (lon_grid - site["lon"]) * km_lon) <= RADIUS_KM
        cells = depth[near]
        water = cells[np.isfinite(cells) & (cells > REEF_M)]
        if water.size == 0:
            out.append({"id": site["id"]})
            continue
        out.append({"id": site["id"], "floorM": float(np.median(water)), "waterShare": float(water.size / cells.size)})
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main()
