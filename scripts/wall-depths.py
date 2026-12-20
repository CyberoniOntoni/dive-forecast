"""Seabed off each outer wall on the Rasheed et al. (2021) Maldives bathymetry grid. Reads sites on stdin, prints JSON."""

import json
import math
import sys
from pathlib import Path

import netCDF4
import numpy as np

GRID = Path(__file__).resolve().parents[1] / "data" / "sources" / "rasheed-2021" / "Surface0_35s.nc"
M_PER_DEG_LAT = 111_320
BOX_DEG = 0.02
# The strip whose median is the seabed: this far seaward of the pin, and this far either side along the reef.
OUT_M = range(100, 501, 20)
ALONG_M = range(-250, 251, 20)
STEP_M = 50
PROFILE_M = 1500


def main() -> None:
    if not GRID.exists():
        raise SystemExit(f"No grid at {GRID}")
    sites = json.load(sys.stdin)
    ds = netCDF4.Dataset(GRID)
    lat0, lon0 = float(ds["lat"][0]), float(ds["lon"][0])
    dlat, dlon = float(ds["lat"][1] - ds["lat"][0]), float(ds["lon"][1] - ds["lon"][0])
    out = []
    for site in sites:
        i0 = int((site["lat"] - BOX_DEG - lat0) / dlat)
        j0 = int((site["lon"] - BOX_DEG - lon0) / dlon)
        span = int(2 * BOX_DEG / dlat) + 2
        # Grid z is elevation; flip to depth, positive down. A masked cell is unobserved.
        depth = -np.ma.filled(ds["z"][i0 : i0 + span, j0 : j0 + span].astype(float), np.nan)
        m_per_deg_lon = M_PER_DEG_LAT * math.cos(math.radians(site["lat"]))
        seaward = math.radians(site["inward"] + 180)
        along = math.radians(site["inward"] + 90)

        def at(north: float, east: float) -> float:
            lat = site["lat"] + north / M_PER_DEG_LAT
            lon = site["lon"] + east / m_per_deg_lon
            return depth[int(round((lat - lat0) / dlat)) - i0, int(round((lon - lon0) / dlon)) - j0]

        strip = np.array(
            [
                at(o * math.cos(seaward) + a * math.cos(along), o * math.sin(seaward) + a * math.sin(along))
                for o in OUT_M
                for a in ALONG_M
            ]
        )
        strip = strip[np.isfinite(strip)]
        profile = [at(d * math.cos(seaward), d * math.sin(seaward)) for d in range(0, PROFILE_M + 1, STEP_M)]
        to50 = next((i * STEP_M for i, v in enumerate(profile) if np.isfinite(v) and v >= 50), None)
        row = {"id": site["id"], "to50M": to50}
        if strip.size:
            row["seabedM"] = float(np.median(strip))
        out.append(row)
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main()
