"""Channel cross-sections on the Rasheed et al. (2021) Maldives bathymetry grid. Reads sites on stdin, prints JSON."""

import json
import math
import sys
from pathlib import Path

import netCDF4
import numpy as np

GRID = Path(__file__).resolve().parents[1] / "data" / "sources" / "rasheed-2021" / "Surface0_35s.nc"
# Half-lengths of the crossing tried in turn: a wide channel or a thila in open lagoon water does not close within the
# first, so its wider crossing is taken (such a channel is too big to constrict the flow, so the forecast is unchanged).
HALF_MS = (2500, 6000)
STEP_M = 10
# Shallower than this is reef top; the satellite depths in the grid reach the reef flat reliably.
REEF_M = 5.0
MIN_GAP_M = 100
SEARCH_STEPS = 50
TURNS_DEG = range(-60, 61, 5)
# A pin on the outer slope at a pass mouth crosses only open water: step the crossing inward along the bearing, up to
# this far, until one closes on reef both sides. Each length is tried at every step before the next length: a narrow
# gap just inside the pass is the channel more often than a crossing 6 km long at the pin, which runs onto the ocean
# slope or across open lagoon (tried 20 Dec 2026: pin first at both lengths gave 3-7 km crossings at 10 sites).
INWARD_STEPS_M = range(0, 1501, 250)
BOX_DEG = 0.075
M_PER_DEG_LAT = 111_320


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
        span_i, span_j = int(2 * BOX_DEG / dlat) + 2, int(2 * BOX_DEG / dlon) + 2
        # Grid z is elevation; flip to depth, positive down.
        depth = -np.ma.filled(ds["z"][i0 : i0 + span_i, j0 : j0 + span_j].astype(float), np.nan)

        def at(lat: float, lon: float) -> float:
            return depth[int(round((lat - lat0) / dlat)) - i0, int(round((lon - lon0) / dlon)) - j0]

        m_per_deg_lon = M_PER_DEG_LAT * math.cos(math.radians(site["lat"]))
        best = None
        for half in HALF_MS:
            best = crossing(site, at, m_per_deg_lon, half)
            if best is not None:
                break
        out.append({"id": site["id"], **(best or {})})
    json.dump(out, sys.stdout)


def crossing(site: dict, at, m_per_deg_lon: float, half_m: int) -> dict | None:
    """The narrowest closed crossing at the pin, or stepped inward from it, with transects half_m long each side."""
    best = None
    for step in INWARD_STEPS_M:
        inward = math.radians(site["inward"])
        lat_c = site["lat"] + step * math.cos(inward) / M_PER_DEG_LAT
        lon_c = site["lon"] + step * math.sin(inward) / m_per_deg_lon
        for turn in TURNS_DEG:
            rad = math.radians(site["inward"] + 90 + turn)
            profile = np.array(
                [
                    at(lat_c + d * math.cos(rad) / M_PER_DEG_LAT, lon_c + d * math.sin(rad) / m_per_deg_lon)
                    for d in range(-half_m, half_m + 1, STEP_M)
                ]
            )
            section = gap_section(profile)
            if section and (best is None or section["widthM"] < best["widthM"]):
                best = {**section, "inwardM": step}
        if best is not None:
            break
    return best


def gap_section(profile: np.ndarray) -> dict | None:
    """The open-water gap nearest the transect's middle, as in lib/channel-gap.ts, with its mean and deepest depth.

    A masked grid cell (NaN) is unobserved: it is neither reef nor open water, so it never closes a gap as a shoulder
    and never starts one, and a gap with one in it gives no section, the rule sectionFromTransect (lib/floor-sample.ts)
    applies to an unobserved sample.
    """
    observed = np.isfinite(profile)
    reef = observed & (profile <= REEF_M)
    water = observed & (profile > REEF_M)
    n = len(profile)
    mid = (n - 1) // 2
    for off in range(SEARCH_STEPS + 1):
        for i in [mid] if off == 0 else [mid - off, mid + off]:
            if i < 0 or i >= n or not water[i]:
                continue
            lo = hi = i
            while lo > 0 and not reef[lo - 1]:
                lo -= 1
            while hi < n - 1 and not reef[hi + 1]:
                hi += 1
            width = (hi - lo + 1) * STEP_M
            if width < MIN_GAP_M:
                continue
            if lo == 0 or hi == n - 1:
                return None
            gap = profile[lo : hi + 1]
            if not np.isfinite(gap).all():
                return None
            return {"widthM": width, "meanM": float(gap.mean()), "maxM": float(gap.max())}
    return None


if __name__ == "__main__":
    main()
