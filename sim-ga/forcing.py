"""Sea level on all four open edges from Open-Meteo (the SMOC level the app reads, tide included), over WINDOW.

Every 1/12-degree ocean-model cell along each edge, Maldives wall clock, cached in cache/marine/. Huvadhoo stands
alone in the ocean, so all four edges are open. Only levels are imposed; the ocean drift is written for reference
(25-hour mean round the edges), not forced: a level difference across the atoll is what the drift leaves in the levels.
Writes out/forcing.json: {start, lats, lons, hours: [{time, eta_w[lat], eta_e[lat], eta_s[lon], eta_n[lon], u, v}]}.
"""
import json, math, os, time, urllib.parse, urllib.request
import numpy as np
from domain import DOMAIN, WINDOW

ROOT = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(ROOT, "cache", "marine")
CELL = 1 / 12


def centres(a, b):
    return [round((k + 0.5) * CELL, 4) for k in range(math.floor(a / CELL - 0.5), math.ceil(b / CELL - 0.5) + 1)]


def fetch(lat, lon):
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, f"{WINDOW[0]}_{WINDOW[1]}_{lat:.4f}_{lon:.4f}.json")
    if not os.path.exists(path):
        q = urllib.parse.urlencode({"latitude": f"{lat:.4f}", "longitude": f"{lon:.4f}",
                                    "hourly": "sea_level_height_msl,ocean_current_velocity,ocean_current_direction",
                                    "cell_selection": "sea", "timezone": "Indian/Maldives",
                                    "start_date": WINDOW[0], "end_date": WINDOW[1]})
        for attempt in range(5):
            try:
                body = json.load(urllib.request.urlopen(f"https://marine-api.open-meteo.com/v1/marine?{q}", timeout=60)); break
            except Exception:
                if attempt == 4: raise
                time.sleep(2 ** (attempt + 1))
        json.dump(body, open(path, "w"))
    b = json.load(open(path))["hourly"]
    eta = np.array(b["sea_level_height_msl"], float)
    sp = np.array([x or 0 for x in b["ocean_current_velocity"]], float) / 3.6
    dr = np.radians([x or 0 for x in b["ocean_current_direction"]])
    if np.isnan(eta).any(): raise SystemExit(f"{lat},{lon}: missing sea level")
    return b["time"], eta, sp * np.sin(dr), sp * np.cos(dr)


def build():
    # Edge columns/rows: the ocean-model cell just outside each domain edge's inner side.
    lats = centres(DOMAIN["south"], DOMAIN["north"]); lons = centres(DOMAIN["west"], DOMAIN["east"])
    w_lon, e_lon = lons[0] + CELL, lons[-1] - CELL
    s_lat, n_lat = lats[0] + CELL, lats[-1] - CELL
    W = [fetch(la, w_lon) for la in lats]; E = [fetch(la, e_lon) for la in lats]
    S = [fetch(s_lat, lo) for lo in lons]; N = [fetch(n_lat, lo) for lo in lons]
    times = W[0][0]
    allp = W + E + S + N
    assert all(p[0] == times for p in allp)
    stack = lambda P: np.array([p[1] for p in P]).T
    ew, ee, es, en = stack(W), stack(E), stack(S), stack(N)
    u = np.mean([p[2] for p in allp], axis=0); v = np.mean([p[3] for p in allp], axis=0)
    r = lambda a: [round(float(x), 4) for x in a]
    out = {"start": times[0], "lats": lats, "lons": lons,
           "hours": [{"time": t, "eta_w": r(ew[k]), "eta_e": r(ee[k]), "eta_s": r(es[k]), "eta_n": r(en[k]),
                      "u": round(float(u[k]), 3), "v": round(float(v[k]), 3)} for k, t in enumerate(times)]}
    os.makedirs(os.path.join(ROOT, "out"), exist_ok=True)
    json.dump(out, open(os.path.join(ROOT, "out", "forcing.json"), "w"))
    m = lambda a: a.mean(1)
    print(f"{len(times)} h from {times[0]} to {times[-1]}; {len(allp)} points; tide {m(ee).min():+.2f}..{m(ee).max():+.2f} m")
    for name, a in (("W", ew), ("S", es), ("N", en)):
        dh = m(a) - m(ee)
        print(f"  {name} - E: mean {dh.mean() * 100:+.1f} cm, range {dh.min() * 100:+.1f}..{dh.max() * 100:+.1f} cm")
    print(f"  drift (edge mean) {np.hypot(u, v).mean():.2f} m/s toward {math.degrees(math.atan2(u.mean(), v.mean())) % 360:.0f} deg")


if __name__ == "__main__":
    build()
