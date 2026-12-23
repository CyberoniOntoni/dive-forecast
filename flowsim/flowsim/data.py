"""Everything flowsim reads from the repo: atolls, outlines, sites, rim openings, reef zones, channel depths."""
import functools
import json
import math
import os

PKG = os.path.dirname(os.path.abspath(__file__))
TOOL = os.path.dirname(PKG)
REPO = os.path.dirname(TOOL)


def load(rel):
    with open(os.path.join(REPO, rel), encoding="utf-8") as f:
        return json.load(f)


def config():
    with open(os.path.join(TOOL, "channel_depths.json"), encoding="utf-8") as f:
        return json.load(f)


def catalog():
    return load("data/sites.json")


def outlines():
    """Atoll outlines by OSM way id: data/rims.json rims, plus flowRims for atolls with no rim of their own."""
    r = load("data/rims.json")
    out = dict(r.get("flowRims", {}))
    out.update(r["rims"])
    return out


def runs():
    """One run per outline: atolls that share an outline (North and South Ari, Gaafu Alifu and Gaafu Dhaalu) are one
    lagoon and are simulated together. Returns {run_name: {"way": id, "atolls": [ids]}}."""
    cat = catalog()
    ways = outlines()
    by_way = {}
    for a in cat["atolls"]:
        way = (a.get("rimSourceUrl") or "").rstrip("/").split("/")[-1]
        if way in ways:
            by_way.setdefault(way, []).append(a["id"])
    return {"+".join(ids): {"way": way, "atolls": ids} for way, ids in by_way.items()}


def find_run(name):
    all_runs = runs()
    for key, run in all_runs.items():
        if name == key or name in run["atolls"]:
            return key, run
    raise SystemExit(f"unknown atoll {name!r}; known: {', '.join(sorted(a for r in all_runs.values() for a in r['atolls']))}")


def openings():
    return load("data/openings.json")["openings"]


def channel_id(o):
    """The app's id for a reef gap's channel (lib/channels.ts channelId), so results line up with its forecasts."""
    return f"gap:{o['wayId']}:{o['lat']:.4f},{o['lon']:.4f}"


def channels():
    """The app's measurements for each channel (data/channels.json, npm run channels), by id."""
    try:
        return {c["id"]: c for c in load("data/channels.json")["channels"]}
    except FileNotFoundError:
        return {}


def _inside(x, y, px, py):
    inside = False
    for k in range(len(px) - 1):
        if (py[k] > y) != (py[k + 1] > y) and x < px[k] + (y - py[k]) * (px[k + 1] - px[k]) / (py[k + 1] - py[k]):
            inside = not inside
    return inside


def inward_deg(o, reach_km=3.0, smooth_km=1.5, probe_km=1.0):
    """A gap's axis toward the lagoon: its hand-traced inwardDeg, else the outline's inward normal averaged over the
    outline within smooth_km of the gap, as the app's rimInwardBearing does (lib/rim.ts). None with no outline near."""
    if o.get("inwardDeg") is not None:
        return float(o["inwardDeg"])
    ring = outlines().get(str(o.get("wayId")))
    if not ring:
        return None
    import math
    lat0 = o["lat"]; kx = 111.32 * math.cos(math.radians(lat0)); ky = 110.57
    px = [(q[1] - o["lon"]) * kx for q in ring]; py = [(q[0] - o["lat"]) * ky for q in ring]
    feet = []
    for k in range(len(px) - 1):
        dx, dy = px[k + 1] - px[k], py[k + 1] - py[k]; L = math.hypot(dx, dy)
        if L == 0:
            continue
        t = max(0.0, min(1.0, -(px[k] * dx + py[k] * dy) / (L * L)))
        fx, fy = px[k] + t * dx, py[k] + t * dy
        feet.append((math.hypot(fx, fy), fx, fy, dx / L, dy / L, L))
    if not feet:
        return None
    closest = min(f[0] for f in feet)
    if closest > reach_km:
        return None
    anchor = closest if closest > 0.8 else 0.0
    sx = sy = 0.0
    for dist, fx, fy, ux, uy, L in feet:
        w = dist - anchor
        if w >= smooth_km:
            continue
        nx, ny = -uy, ux
        if not _inside(fx + nx * probe_km, fy + ny * probe_km, px, py):
            nx, ny = -nx, -ny
        sx += L * (1 - w / smooth_km) * nx; sy += L * (1 - w / smooth_km) * ny
    if sx == 0 and sy == 0:
        return None
    return math.degrees(math.atan2(sx, sy)) % 360


def looked_up():
    with open(os.path.join(TOOL, "looked_up.json"), encoding="utf-8") as f:
        return json.load(f)["sites"]


@functools.lru_cache(maxsize=None)
def pub173():
    """Pass depths from the archived NGA Pub. 173 Sector 5, each tied by hand to one rim opening."""
    with open(os.path.join(TOOL, "pub173.json"), encoding="utf-8") as f:
        return tuple(json.load(f)["passes"])


def chart_for(opening, max_m=300):
    """The Pub. 173 pass matched to this opening (its position within max_m), or None."""
    if not opening:
        return None
    for p in pub173():
        dy = (p["opening"]["lat"] - opening["lat"]) * 111200
        dx = (p["opening"]["lon"] - opening["lon"]) * 111200 * math.cos(math.radians(opening["lat"]))
        if math.hypot(dx, dy) <= max_m:
            return p
    return None


def _norm(name):
    return "".join(ch for ch in name.lower().split("(")[0] if ch.isalnum())


def channel_table():
    """Published channel sections in data/sites.json "channels", by normalised name (they carry no position)."""
    return {_norm(c["name"]): c for c in catalog().get("channels", []) if c.get("depthM")}


CHANNEL_TYPES = ("pass", "channel-thila", "corner")


def owner_depth(sid, sites_by_id, cfg):
    """The owner's own depth for a channel: channel_depths.json first, then the catalog's owner-given dive depth
    (diveMaxM with an empty depthSourceUrl on a pass, corner or channel thila, as data/sites.json stores what the
    owner said). Returns (depth, source) or None."""
    if sid in cfg["sills"]:
        return float(cfg["sills"][sid]["depthM"]), f"owner ({sid})"
    s = sites_by_id.get(sid, {})
    if s.get("diveMaxM") and s.get("depthSourceUrl") == "" and s.get("siteType") in CHANNEL_TYPES and not s.get("flowFromSiteId"):
        return float(s["diveMaxM"]), f"owner, catalog ({sid})"
    return None


def sill_for(site_ids, sites_by_id, cfg, opening=None):
    """Sill depth for a rim opening and where it came from, best source first."""
    web = looked_up(); chans = channel_table()
    for sid in site_ids:
        o = owner_depth(sid, sites_by_id, cfg)
        if o:
            return o
    for sid in site_ids:
        s = sites_by_id.get(sid, {})
        if s.get("channelDepthM") and s.get("channelDepthKind") in ("mean", "typical", "range") and s["channelDepthM"] <= 80:
            return float(s["channelDepthM"]), f"published section ({sid})"
        c = chans.get(_norm(s.get("name", "")))
        if c and c.get("depthKind") in ("mean", "typical", "range", "least", "max") and c["depthM"] <= 80:
            return float(c["depthM"]), f"published channel table ({c['id']}, {c['depthKind']})"
    p = chart_for(opening)
    if p:
        return float(p["sillM"]), f"chart Pub. 173 ({p['id']}, {p['depthKind']})"
    gs = grid_sill(opening)
    if gs and gs.get("confidence") == "ok":
        s = min(float(gs["sillM"]), GRID_SILL_CAP_M)
        return s, f"bathymetry grid (Rasheed 2021, chart-based, {gs['sillM']:g} m{' capped' if s < gs['sillM'] else ''})"
    for sid in site_ids:
        s = sites_by_id.get(sid, {})
        if s.get("gridDepthMeanM") and s.get("gridDepthConfidence") == "ok":
            return float(s["gridDepthMeanM"]), f"satellite grid crossing ({sid})"
    for sid in site_ids:
        if web.get(sid, {}).get("sillM"):
            return float(web[sid]["sillM"]), f"looked up ({sid})"
    for sid in site_ids:
        s = sites_by_id.get(sid, {})
        if s.get("diveMaxM") and s.get("siteType") in CHANNEL_TYPES:
            return float(min(s["diveMaxM"], 40)), f"dive max depth ({sid})"
    if gs and gs.get("sillM") is not None and gs["sillM"] < GRID_SHALLOW_TRUST_M:
        return float(gs["sillM"]), f"bathymetry grid (Rasheed 2021, satellite, shallow gap {gs['sillM']:g} m)"
    return float(cfg["defaultSillM"]), "default"


# A satellite reading shallower than this is taken as a real shallow gap (the satellite sees that deep reliably);
# between this and 20 m it may stop short of the floor, so the default is kept.
GRID_SHALLOW_TRUST_M = 10.0
# Against the 19 openings that also have a chart, owner or published depth, the grid's sills of 20 m or more read a
# median 9 m deeper, and its two readings past 60 m (101 and 128 m, wide gaps) were twice the chart's. Sills from
# the grid stop here.
GRID_SILL_CAP_M = 60.0


def grid_sill(opening):
    """The opening's sill on the Rasheed 2021 grid (grid_sills.json), or None."""
    if not opening:
        return None
    from . import bathy
    return bathy.sills().get(bathy.sill_key(opening))


def bed_for(site_ids, sites_by_id, cfg, opening):
    """Where the chart's least depth and another measured depth for the same pass differ, both are kept: the
    bottom is not flat. Returns (crest, bed, source) with the shallower as the sill crest on the fairway and the
    deeper as the channel bed off the crest, or None. A dive max counts only when deeper than the chart (divers
    went below the least depth); a satellite crossing never does (it cannot see past about 20 m). Your own depth
    (channel_depths.json, or an owner-given depth in the catalog) beats the chart outright: then the pass has one depth, yours, and this returns None."""
    p = chart_for(opening)
    if not p or any(owner_depth(sid, sites_by_id, cfg) for sid in site_ids):
        return None
    other = None
    web = looked_up(); chans = channel_table()
    for sid in site_ids:
        s = sites_by_id.get(sid, {})
        c = chans.get(_norm(s.get("name", "")))
        if s.get("channelDepthM") and s.get("channelDepthKind") in ("mean", "typical", "range") and s["channelDepthM"] <= 80:
            other = (float(s["channelDepthM"]), f"published section ({sid})")
        elif c and c.get("depthKind") in ("mean", "typical", "range", "least", "max") and c["depthM"] <= 80:
            other = (float(c["depthM"]), f"published channel table ({c['id']})")
        elif web.get(sid, {}).get("sillM"):
            other = (float(web[sid]["sillM"]), f"looked up ({sid})")
        elif s.get("diveMaxM") and s.get("siteType") in CHANNEL_TYPES and min(s["diveMaxM"], 40) > p["sillM"]:
            other = (float(min(s["diveMaxM"], 40)), f"dive max depth ({sid})")
        if other:
            break
    if not other or abs(other[0] - p["sillM"]) < 1:
        return None
    lo, hi = sorted((float(p["sillM"]), other[0]))
    return lo, hi, f"chart Pub. 173 ({p['id']}) {p['sillM']:g} m and {other[1]} {other[0]:g} m"


def lagoon_depth(atoll, cat, cfg):
    a = next((x for x in cat["atolls"] if x["id"] == atoll), {})
    if atoll in cfg["lagoonDepthM"]:
        return float(cfg["lagoonDepthM"][atoll]["depthM"]), cfg["lagoonDepthM"][atoll]["said"]
    if a.get("lagoonMeanDepthM"):
        return float(a["lagoonMeanDepthM"]), "data/sites.json lagoonMeanDepthM"
    return float(cfg["defaultLagoonM"]), "default"
