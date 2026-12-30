"""The floor of each reef gap on the Rasheed et al. (2021) grid. Reads gaps on stdin, prints JSON (scripts/channels.ts).

Usage: python scripts/gap-floors.py [grid.nc] < gaps.json, each gap {id, lat, lon, widthM, ring: [[lat, lon], ...]}.
A gap's floor is the shallowest depth on the deepest way through it, from the lagoon to the sea inside a circle of half its
width plus 400 m: {id, floorM}, or {id} alone where the grid has no way through. Unlike the crossing of gap-depths.py
it needs no closed section, so it reads gaps between mapped reef and open water too.
"""

import json
import math
import sys
from pathlib import Path

import netCDF4
import numpy as np
from matplotlib.path import Path as Outline
from scipy import ndimage

GRID = Path(__file__).resolve().parents[1] / "data" / "sources" / "rasheed-2021" / "Surface0_35s.nc"
M_PER_DEG_LAT = 111_320
REACH_M = 400
# Lagoon and sea start this far off the outline, so the two never touch at a cell.
CLEAR_M = 150


def distance_to(ring: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    best = np.full(x.shape, np.inf)
    for (ax, ay), (bx, by) in zip(ring[:-1], ring[1:]):
        dx, dy = bx - ax, by - ay
        along = np.clip(((x - ax) * dx + (y - ay) * dy) / max(dx * dx + dy * dy, 1e-9), 0, 1)
        best = np.minimum(best, np.hypot(x - ax - along * dx, y - ay - along * dy))
    return best


def floor_of(depth: np.ndarray, lagoon: np.ndarray, sea: np.ndarray) -> float | None:
    """The greatest depth at which cells at least that deep still join lagoon and sea."""

    def joins(least: float) -> bool:
        water, _ = ndimage.label(depth >= least)
        return bool(set(np.unique(water[lagoon])) & set(np.unique(water[sea])) - {0})

    low, high = 0.5, float(np.nanmax(depth)) if np.isfinite(depth).any() else 0.0
    if not joins(low):
        return None
    while high - low > 0.25:
        middle = (low + high) / 2
        low, high = (middle, high) if joins(middle) else (low, middle)
    return round(low * 2) / 2


def main() -> None:
    ds = netCDF4.Dataset(sys.argv[1] if len(sys.argv) > 1 else GRID)
    lat0, lon0 = float(ds["lat"][0]), float(ds["lon"][0])
    dlat, dlon = float(ds["lat"][1]) - lat0, float(ds["lon"][1]) - lon0
    out = []
    for gap in json.load(sys.stdin):
        reach = gap["widthM"] / 2 + REACH_M
        m_lon = M_PER_DEG_LAT * math.cos(math.radians(gap["lat"]))
        i0, i1 = (int(round((gap["lat"] + side * reach / M_PER_DEG_LAT - lat0) / dlat)) for side in (-1, 1))
        j0, j1 = (int(round((gap["lon"] + side * reach / m_lon - lon0) / dlon)) for side in (-1, 1))
        # Grid z is elevation; flip to depth, positive down.
        depth = -np.ma.filled(ds["z"][i0 : i1 + 1, j0 : j1 + 1].astype(float), np.nan)
        y = (lat0 + np.arange(i0, i1 + 1) * dlat - gap["lat"]) * M_PER_DEG_LAT
        x = (lon0 + np.arange(j0, j1 + 1) * dlon - gap["lon"]) * m_lon
        x, y = np.meshgrid(x, y)
        ring = np.array([[(lon - gap["lon"]) * m_lon, (lat - gap["lat"]) * M_PER_DEG_LAT] for lat, lon in gap["ring"]])
        inside = Outline(ring).contains_points(np.c_[x.ravel(), y.ravel()]).reshape(x.shape)
        near = ring[np.hypot(*ring.T) < 4 * reach + 5000]
        clear = distance_to(near if len(near) > 1 else ring, x, y) > CLEAR_M
        circle = np.hypot(x, y) <= reach
        floor = floor_of(np.where(circle, depth, np.nan), circle & inside & clear, circle & ~inside & clear)
        out.append({"id": gap["id"], **({} if floor is None else {"floorM": floor})})
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main()
