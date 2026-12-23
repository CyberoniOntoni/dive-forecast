"""Depth across each reef gap on the Rasheed et al. (2021) grid. Reads gaps on stdin, prints JSON (scripts/channels.ts).

Usage: python scripts/gap-depths.py [grid.nc] < gaps.json, each gap {id, lat, lon, widthM, inwardDeg}. For each, the
crossing within 60 degrees of square to the inward bearing whose width comes nearest the gap's own, taken at the gap's
middle or up to 300 m either way along the channel: {id, widthM, meanM, maxM}, or {id} alone where none closes on reef.
"""

import json
import math
import sys
from pathlib import Path

import netCDF4
import numpy as np

GRID = Path(__file__).resolve().parents[1] / "data" / "sources" / "rasheed-2021" / "Surface0_35s.nc"
STEP_M = 10
REEF_M = 5.0  # as scripts/channel-depths.py
SEARCH_STEPS = 15
TURNS_DEG = range(-60, 61, 5)
ALONG_M = range(-300, 301, 100)
M_PER_DEG_LAT = 111_320


def crossing(profile: np.ndarray) -> tuple[int, float, float] | None:
    mid = len(profile) // 2
    offsets = sorted(range(-SEARCH_STEPS, SEARCH_STEPS + 1), key=abs)
    start = next((mid + off for off in offsets if profile[mid + off] > REEF_M), None)
    if start is None:
        return None
    lo = hi = start
    while lo > 0 and profile[lo - 1] > REEF_M:
        lo -= 1
    while hi < len(profile) - 1 and profile[hi + 1] > REEF_M:
        hi += 1
    # A masked cell (NaN) stops the walk without being reef, and the transect's end is not a bank either.
    if lo == 0 or hi == len(profile) - 1 or not (np.isfinite(profile[lo - 1]) and np.isfinite(profile[hi + 1])):
        return None
    gap = profile[lo : hi + 1]
    return len(gap) * STEP_M, float(gap.mean()), float(gap.max())


def main() -> None:
    ds = netCDF4.Dataset(sys.argv[1] if len(sys.argv) > 1 else GRID)
    lat0, lon0 = float(ds["lat"][0]), float(ds["lon"][0])
    dlat, dlon = float(ds["lat"][1]) - lat0, float(ds["lon"][1]) - lon0
    out = []
    for gap in json.load(sys.stdin):
        half = int(gap["widthM"] * 1.5 + 300)
        m_lon = M_PER_DEG_LAT * math.cos(math.radians(gap["lat"]))
        box = (half + 400) / m_lon
        i0, j0 = int((gap["lat"] - box - lat0) / dlat), int((gap["lon"] - box - lon0) / dlon)
        size_i, size_j = int(2 * box / dlat) + 3, int(2 * box / dlon) + 3
        # Grid z is elevation; flip to depth, positive down.
        depth = -np.ma.filled(ds["z"][i0 : i0 + size_i, j0 : j0 + size_j].astype(float), np.nan)
        along = np.arange(-(half // STEP_M), half // STEP_M + 1) * STEP_M
        inward = math.radians(gap["inwardDeg"])
        best = None
        for step in ALONG_M:
            lat = gap["lat"] + step * math.cos(inward) / M_PER_DEG_LAT
            lon = gap["lon"] + step * math.sin(inward) / m_lon
            for turn in TURNS_DEG:
                rad = inward + math.radians(90 + turn)
                rows = np.rint((lat + along * math.cos(rad) / M_PER_DEG_LAT - lat0) / dlat).astype(int) - i0
                cols = np.rint((lon + along * math.sin(rad) / m_lon - lon0) / dlon).astype(int) - j0
                section = crossing(depth[rows, cols])
                if section and (best is None or abs(section[0] - gap["widthM"]) < abs(best[0] - gap["widthM"])):
                    best = section
        out.append({"id": gap["id"], **(dict(zip(("widthM", "meanM", "maxM"), best)) if best else {})})
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main()
