"""Depth across each hand-traced cut on the Rasheed et al. (2021) grid, narrowest crossing within 120 m of its middle.

Usage: python scripts/cut-depths.py [--write] [grid.nc]. --write puts gridWidthM, gridDepthMeanM and gridDepthMaxM on the
rows of data/sources/hand-traced-gaps.json whose crossing is within 35% of the traced width (the others are not that cut).
Catalog data only: a deepest reading under 20 m is the satellite's limit, not the floor (FORECAST_MODEL.md), so it is
at best "at least this deep".
"""

import json
import math
import sys
from pathlib import Path

import netCDF4
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
CUTS = ROOT / "data" / "sources" / "hand-traced-gaps.json"
GRID = ROOT / "data" / "sources" / "rasheed-2021" / "Surface0_35s.nc"
STEP_M = 10
REEF_M = 5.0  # as scripts/channel-depths.py
OFFSETS = sorted(range(-12, 13), key=abs)
WIDTH_MISMATCH = 0.35
# Kept clear round the longest transect, degrees.
BOX_PAD_DEG = 0.003
M_PER_DEG_LAT = 111_320
FIELDS = ("gridWidthM", "gridDepthMeanM", "gridDepthMaxM")


def crossing(profile: np.ndarray) -> tuple[int, float, float] | None:
    mid = len(profile) // 2
    start = next((mid + off for off in OFFSETS if profile[mid + off] > REEF_M), None)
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
    write = "--write" in sys.argv
    paths = [a for a in sys.argv[1:] if not a.startswith("--")]
    ds = netCDF4.Dataset(paths[0] if paths else GRID)
    lat0, lon0 = float(ds["lat"][0]), float(ds["lon"][0])
    dlat, dlon = float(ds["lat"][1]) - lat0, float(ds["lon"][1]) - lon0
    data = json.loads(CUTS.read_text())
    for cut in data["gaps"]:
        half = int(cut["widthM"] * 1.5 + 300)
        box = half / M_PER_DEG_LAT + BOX_PAD_DEG
        i0, j0 = int((cut["lat"] - box - lat0) / dlat), int((cut["lon"] - box - lon0) / dlon)
        span = int(2 * box / dlat) + 2
        # Grid z is elevation; flip to depth, positive down.
        depth = -np.ma.filled(ds["z"][i0 : i0 + span, j0 : j0 + span].astype(float), np.nan)
        m_per_deg_lon = M_PER_DEG_LAT * math.cos(math.radians(cut["lat"]))
        best = None
        for bearing in range(0, 180, 5):
            rad = math.radians(bearing)
            section = crossing(
                np.array(
                    [
                        depth[
                            round((cut["lat"] + d * math.cos(rad) / M_PER_DEG_LAT - lat0) / dlat) - i0,
                            round((cut["lon"] + d * math.sin(rad) / m_per_deg_lon - lon0) / dlon) - j0,
                        ]
                        for d in range(-half, half + 1, STEP_M)
                    ]
                )
            )
            if section and (best is None or section[0] < best[0]):
                best = section
        fits = best is not None and abs(best[0] - cut["widthM"]) / cut["widthM"] <= WIDTH_MISMATCH
        for field in FIELDS:
            cut.pop(field, None)
        if fits:
            cut.update(zip(FIELDS, (best[0], round(best[1]), round(best[2]))))
        reading = "no closed crossing" if best is None else "%d m wide, mean %.0f, deepest %.0f m" % best
        print(f"{'fits ' if fits else 'other'} {cut['widthM']:5} m traced | {reading} | {cut['name']}")
    if write:
        CUTS.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
