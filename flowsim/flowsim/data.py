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


def sill_for(site_ids, sites_by_id, cfg, opening=None):
    """Sill depth for a rim opening and where it came from, best source first."""
    owner = cfg["sills"]; web = looked_up(); chans = channel_table()
    for sid in site_ids:
        if sid in owner:
            return float(owner[sid]["depthM"]), f"owner ({sid})"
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
    for sid in site_ids:
        s = sites_by_id.get(sid, {})
        if s.get("gridDepthMeanM") and s.get("gridDepthConfidence") == "ok":
            return float(s["gridDepthMeanM"]), f"satellite grid crossing ({sid})"
    for sid in site_ids:
        if web.get(sid, {}).get("sillM"):
            return float(web[sid]["sillM"]), f"looked up ({sid})"
    for sid in site_ids:
        s = sites_by_id.get(sid, {})
        if s.get("diveMaxM") and s.get("siteType") in ("pass", "channel-thila", "corner"):
            return float(min(s["diveMaxM"], 40)), f"dive max depth ({sid})"
    return float(cfg["defaultSillM"]), "default"


def lagoon_depth(atoll, cat, cfg):
    a = next((x for x in cat["atolls"] if x["id"] == atoll), {})
    if atoll in cfg["lagoonDepthM"]:
        return float(cfg["lagoonDepthM"][atoll]["depthM"]), cfg["lagoonDepthM"][atoll]["said"]
    if a.get("lagoonMeanDepthM"):
        return float(a["lagoonMeanDepthM"]), "data/sites.json lagoonMeanDepthM"
    return float(cfg["defaultLagoonM"]), "default"
