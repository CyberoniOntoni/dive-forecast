"""Build the still-water depth grid for one run (an atoll, or two that share a lagoon) and the sea round it.

Sources, finest first (every one already in the repo except the terrarium tiles, which are downloaded once). The fine
subcell fields are built whole, so a 50 m grid of a big atoll needs several GB of memory.
  * Land: OSM island outlines (data/islands.json) plus terrarium zoom-12 land, inner islands included.
  * Reefs: Allen Coral Atlas zones (public/overlays/reef-zones), each zone a typical depth: crests and flats block
    and steer the flow, inner faros and lagoon patches included.
  * Rasheed et al. (2021) bathymetry grid (bathy/<run>.npz, about 50 m, from `python -m flowsim bathy`): where it is
    20 m or deeper (chart soundings and GEBCO) it is the floor of the open sea, the lagoon and the rim band. Shallower
    readings come from satellite depths that can stop short of the floor, so there the rules below apply.
  * Lagoon floor elsewhere: terrarium zoom 10 (ETOPO/GEBCO class), held at least the atoll's lagoon depth
    (channel_depths.json, then data/sites.json lagoonMeanDepthM, then a default).
  * Rim openings: data/openings.json gaps that no reef flat bridges (the app's channels, data/channels.json). Open water in a mouth gets the opening's sill depth from, in order:
    your depths (channel_depths.json), a published section, the least depth in NGA Pub. 173 (pub173.json), a
    satellite grid crossing rated ok, a depth looked up (looked_up.json), the dive max depth of a pass in it, the
    default. Other open water on the rim (inside the outline within RIM_BAND_M of it, or outside within
    RIM_OUTSIDE_M) is held to the default sill, so an unmapped gap is never a lagoon-deep hole through the rim. Beyond
    RIM_OUTSIDE_M outside the outline the outer slope is left as it is: the outer reef drops off steeply.
  * Hand-traced and Atlas rim reefs (data/rim-reefs.json) and mapped shoals (data/shoals.json): reef flats and
    shallows the zone map misses.
  * Outside: a near-vertical outer wall, 5 m at the reef falling 2 m per m, capped at MAX_DEPTH_M; the grid or the
    GEBCO 2026 seaward profiles (data/seaward-floor.json) where they are deeper.
  * Every dive site (data/sites.json) is a depth point: thilas and giris rise to their top depth (diveTopM, then a
    looked-up top, then 10 m for a thila and 3 m for a giri), walls and corners reach their dive max depth, and a
    channel pin no rim opening lists lends the open water round it the owner's depth, if any (pins add no opening).
  * Bed roughness: Allen Coral Atlas bottom types (public/overlays/bottom-types), a Manning value for each, reef
    flats at least MANNING_FLAT.
Neighbouring atolls inside the domain are included with their own lagoons and reefs.
"""
import glob
import math
import os
import sys
import time
import urllib.request

import numpy as np
from PIL import Image, ImageDraw

from . import bathy, data

SUB = 4  # subcells per cell side
ZONE_DEPTH_M = {"Reef Crest": 0.4, "Outer Reef Flat": 0.6, "Inner Reef Flat": 0.8, "Reef Slope": 12.0,
                "Sheltered Reef Slope": 10.0, "Back Reef Slope": 6.0, "Plateau": 10.0, "Shallow Lagoon": 3.0,
                "Deep Lagoon": 12.0}
MANNING_BOTTOM = {"Coral/Algae": 0.040, "Rock": 0.032, "Rubble": 0.030, "Sand": 0.022, "Seagrass": 0.032,
                  "Microalgal Mats": 0.025}
MANNING_OPEN, MANNING_FLAT = 0.025, 0.05  # coral reef flats are rough: 0.05 to 0.1 in the literature
THILA_TOP_M, GIRI_TOP_M, THILA_FLAT_M, THILA_SLOPE = 10.0, 3.0, 60.0, 1.0
SITE_DISC_M = 150.0
DEEPENABLE = ("Reef Slope", "Sheltered Reef Slope", "Back Reef Slope", "Plateau", "Deep Lagoon")
MARGIN_DEG = 0.12  # open sea round the outline (about 13 km)
RIM_BAND_M = 900.0  # lagoon side
RIM_OUTSIDE_M = 50.0  # ocean side: past this the bed is the outer wall, not a sill (half a 100 m cell)
# Outer walls: Maldives outer reefs drop from about 5 m to 100 m and more almost vertically (owner, Dec 19). Modelled
# as 5 m at the reef edge falling 2 m per metre (about 63 degrees), so the first 100 m cell off the reef is already
# deep. The grid's soundings are sparse there and smooth the wall into a gentle slope, so outside the atoll the
# deeper of the two is kept.
OUTER_SLOPE_TOP_M, OUTER_SLOPE, MAX_DEPTH_M = 5.0, 2.0, 250.0
TERRAIN_ZOOM, LAND_ZOOM = 10, 12
TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"


class Grid:
    def __init__(self, domain, dx):
        self.domain, self.dx = domain, dx
        self.lat0 = (domain["south"] + domain["north"]) / 2
        self.kx = 111_320.0 * math.cos(math.radians(self.lat0))
        self.ky = 110_574.0
        self.ny = int(round((domain["north"] - domain["south"]) * self.ky / dx))
        self.nx = int(round((domain["east"] - domain["west"]) * self.kx / dx))

    def lonlat(self, i, j):
        return (self.domain["west"] + (np.asarray(j) + 0.5) * self.dx / self.kx,
                self.domain["south"] + (np.asarray(i) + 0.5) * self.dx / self.ky)

    def cell(self, lat, lon):
        return ((lat - self.domain["south"]) * self.ky / self.dx - 0.5, (lon - self.domain["west"]) * self.kx / self.dx - 0.5)

    def px(self, lat, lon, d):
        return (np.asarray(lon) - self.domain["west"]) * self.kx / d, (np.asarray(lat) - self.domain["south"]) * self.ky / d


def key_of(run):
    return "+".join(run["atolls"])


def domain_for(run):
    ring = np.asarray(data.outlines()[run["way"]])
    return {"south": float(ring[:, 0].min() - MARGIN_DEG), "north": float(ring[:, 0].max() + MARGIN_DEG),
            "west": float(ring[:, 1].min() - MARGIN_DEG), "east": float(ring[:, 1].max() + MARGIN_DEG)}


def tiles(domain, z):
    def xy(lat, lon):
        n = 2**z
        return int((lon + 180) / 360 * n), int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
    x0, y0 = xy(domain["north"], domain["west"]); x1, y1 = xy(domain["south"], domain["east"])
    return [(z, x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]


def fetch_tiles(domain, cache):
    os.makedirs(cache, exist_ok=True)
    todo = [t for t in tiles(domain, TERRAIN_ZOOM) + tiles(domain, LAND_ZOOM)
            if not os.path.exists(os.path.join(cache, "%d_%d_%d.png" % t))]
    for k, (z, x, y) in enumerate(todo):
        for attempt in range(4):
            try:
                body = urllib.request.urlopen(TILE_URL.format(z=z, x=x, y=y), timeout=60).read(); break
            except OSError:
                if attempt == 3: raise
                time.sleep(2**attempt)
        with open(os.path.join(cache, f"{z}_{x}_{y}.png"), "wb") as f:
            f.write(body)
        if k % 20 == 0:
            print(f"  terrain tiles {k + 1}/{len(todo)}", file=sys.stderr, flush=True)


def mosaic(cache, domain, z):
    keys = tiles(domain, z)
    xs = sorted({k[1] for k in keys}); ys = sorted({k[2] for k in keys})
    m = np.zeros((256 * len(ys), 256 * len(xs)), dtype=np.float32)
    for _, x, y in keys:
        a = np.asarray(Image.open(os.path.join(cache, f"{z}_{x}_{y}.png")).convert("RGB")).astype(np.float32)
        m[(y - ys[0]) * 256:(y - ys[0] + 1) * 256, (x - xs[0]) * 256:(x - xs[0] + 1) * 256] = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
    return m, xs[0], ys[0], z


def sample(mos, lon, lat):
    m, x0, y0, z = mos
    n = 2**z * 256
    px = (lon + 180) / 360 * n - x0 * 256 - 0.5
    py = (1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * n - y0 * 256 - 0.5
    i0 = np.clip(np.floor(py).astype(int), 0, m.shape[0] - 2); j0 = np.clip(np.floor(px).astype(int), 0, m.shape[1] - 2)
    fy = np.clip(py - i0, 0, 1); fx = np.clip(px - j0, 0, 1)
    return (m[i0, j0] * (1 - fy) * (1 - fx) + m[i0 + 1, j0] * fy * (1 - fx) + m[i0, j0 + 1] * (1 - fy) * fx + m[i0 + 1, j0 + 1] * fy * fx)


def decode_ring(flat):
    return np.cumsum(np.asarray(flat[0::2], dtype=np.int64)) / 1e5, np.cumsum(np.asarray(flat[1::2], dtype=np.int64)) / 1e5


def polygon_mask(shape, rings_px):
    img = Image.new("1", (shape[1], shape[0]), 0); draw = ImageDraw.Draw(img)
    for px, py in rings_px:
        if len(px) >= 3:
            draw.polygon(list(zip(px, py)), fill=1)
    return np.asarray(img, dtype=bool)


def zone_raster(g, shape, d, layer="reef-zones"):
    index = data.load(f"public/overlays/{layer}/index.json")
    classes = index["classes"]; ny, nx = shape; dom = g.domain
    zones = np.full(shape, -1, dtype=np.int8); count = 0
    for tile in index["tiles"]:
        if tile["east"] < dom["west"] or tile["west"] > dom["east"] or tile["north"] < dom["south"] or tile["south"] > dom["north"]:
            continue
        for cls, *rings in data.load(f"public/overlays/{layer}/{tile['file']}"):
            pix = [g.px(lat, lon, d) for lon, lat in (decode_ring(f) for f in rings)]
            c0 = max(int(pix[0][0].min()) - 1, 0); c1 = min(int(pix[0][0].max()) + 2, nx)
            r0 = max(int(pix[0][1].min()) - 1, 0); r1 = min(int(pix[0][1].max()) + 2, ny)
            if c1 <= c0 or r1 <= r0:
                continue
            img = Image.new("1", (c1 - c0, r1 - r0), 0); draw = ImageDraw.Draw(img)
            for k, (px, py) in enumerate(pix):
                if len(px) >= 3:
                    draw.polygon(list(zip(px - c0, py - r0)), fill=0 if k else 1)
            zones[r0:r1, c0:c1][np.asarray(img, dtype=bool)] = cls
            count += 1
    return zones, classes, count


def ring_mask(g, shape, d, polys):
    """polys: list of rings lists ([outer, hole, ...]) as (lat array, lon array). Draws each in its own bbox."""
    ny, nx = shape; out = np.zeros(shape, bool); n = 0
    for rings in polys:
        pix = [g.px(la, lo, d) for la, lo in rings]
        c0 = max(int(pix[0][0].min()) - 1, 0); c1 = min(int(pix[0][0].max()) + 2, nx)
        r0 = max(int(pix[0][1].min()) - 1, 0); r1 = min(int(pix[0][1].max()) + 2, ny)
        if c1 <= c0 or r1 <= r0:
            continue
        img = Image.new("1", (c1 - c0, r1 - r0), 0); draw = ImageDraw.Draw(img)
        for k, (px, py) in enumerate(pix):
            if len(px) >= 3:
                draw.polygon(list(zip(px - c0, py - r0)), fill=0 if k else 1)
        out[r0:r1, c0:c1] |= np.asarray(img, dtype=bool); n += 1
    return out, n


def in_domain(dom, lat, lon, pad=0.0):
    return dom["south"] - pad < lat < dom["north"] + pad and dom["west"] - pad < lon < dom["east"] + pad


def site_disc(fy, fx, cx, cy, r):
    j0, j1 = int(max(cx - r, 0)), int(min(cx + r + 1, fx)); i0, i1 = int(max(cy - r, 0)), int(min(cy + r + 1, fy))
    if j1 <= j0 or i1 <= i0:
        return None
    jj, ii = np.meshgrid(np.arange(j0, j1) + 0.5, np.arange(i0, i1) + 0.5)
    return (slice(i0, i1), slice(j0, j1)), np.hypot(jj - cx, ii - cy)


def dist_to_polyline(X, Y, px, py):
    out = np.full(X.shape, np.inf, dtype=np.float32)
    bx, by = np.roll(px, -1), np.roll(py, -1)
    for k in range(len(px)):
        dx, dy = bx[k] - px[k], by[k] - py[k]
        L2 = dx * dx + dy * dy or 1e-9
        t = np.clip(((X - px[k]) * dx + (Y - py[k]) * dy) / L2, 0, 1)
        np.minimum(out, np.hypot(X - px[k] - t * dx, Y - py[k] - t * dy), out=out)
    return out


def dilate_steps(mask, steps):
    dist = np.where(mask, 0, steps + 1).astype(np.int16); cur = mask.copy()
    for s in range(1, steps + 1):
        n = cur.copy(); n[1:] |= cur[:-1]; n[:-1] |= cur[1:]; n[:, 1:] |= cur[:, :-1]; n[:, :-1] |= cur[:, 1:]
        dist[n & ~cur] = s; cur = n
    return dist


def build(run, dx, cache, log=print):
    """Returns (grid, arrays dict, inputs record)."""
    g = Grid(domain_for(run), dx)
    cat = data.catalog(); cfg = data.config(); ways = data.outlines()
    sites_by_id = {s["id"]: s for s in cat["sites"]}
    fetch_tiles(g.domain, cache)
    d = dx / SUB; fy, fx = g.ny * SUB, g.nx * SUB
    rec = {"domain": g.domain, "dxM": dx, "cells": [g.ny, g.nx]}

    # Fine subcell fields (built whole: a 50 m grid of a big atoll needs several GB).
    lon = g.domain["west"] + (np.arange(fx) + 0.5) * d / g.kx
    lat = g.domain["south"] + (np.arange(fy) + 0.5) * d / g.ky
    LON, LAT = np.meshgrid(lon, lat)
    sea = -sample(mosaic(cache, g.domain, TERRAIN_ZOOM), LON, LAT)
    land = sample(mosaic(cache, g.domain, LAND_ZOOM), LON, LAT) >= 1.0
    del LON, LAT
    isl = [r for r in data.load("data/islands.json")["islands"]
           if g.domain["south"] < r["ring"][0][0] < g.domain["north"] and g.domain["west"] < r["ring"][0][1] < g.domain["east"]]
    land |= polygon_mask((fy, fx), [g.px(np.array(r["ring"])[:, 0], np.array(r["ring"])[:, 1], d) for r in isl])
    zones, classes, nz = zone_raster(g, (fy, fx), d)
    rec["islands"] = len(isl); rec["reefShapes"] = nz

    # Lagoons of every outline in the domain, each with its own depth.
    depth = None; inside_any = np.zeros((fy, fx), bool); lagoons = {}
    atoll_of_way = {}
    for a in cat["atolls"]:
        atoll_of_way.setdefault((a.get("rimSourceUrl") or "").rstrip("/").split("/")[-1], []).append(a["id"])
    lag_floor = np.zeros((fy, fx), np.float32)
    for way, ring in ways.items():
        ring = np.asarray(ring)
        if ring[:, 0].max() < g.domain["south"] or ring[:, 0].min() > g.domain["north"] or ring[:, 1].max() < g.domain["west"] or ring[:, 1].min() > g.domain["east"]:
            continue
        m = polygon_mask((fy, fx), [g.px(ring[:, 0], ring[:, 1], d)])
        ids = atoll_of_way.get(way, [way])
        ld, said = max((data.lagoon_depth(a, cat, cfg) for a in ids), key=lambda x: x[0])
        lag_floor[m] = ld; inside_any |= m
        lagoons[",".join(ids)] = {"depthM": ld, "source": said}
    rec["lagoons"] = lagoons
    reefy = zones >= 0
    steps = int((MAX_DEPTH_M - OUTER_SLOPE_TOP_M) / OUTER_SLOPE / d) + 1
    ocean_floor = np.minimum(OUTER_SLOPE_TOP_M + OUTER_SLOPE * dilate_steps(reefy | inside_any | land, steps) * d, MAX_DEPTH_M)
    depth = np.where(inside_any, np.maximum(sea, lag_floor), np.maximum(sea, ocean_floor)).astype(np.float32)
    wall = ocean_floor.astype(np.float32)
    del ocean_floor, sea, lag_floor
    used = {}
    bb = bathy.load(key_of(run))
    if bb is not None:
        gb = bathy.sample(bb, lat[:, None], lon[None, :])
        deep_grid = np.isfinite(gb) & (gb >= bathy.SATURATED_M)
        depth = np.where(deep_grid, np.minimum(gb, MAX_DEPTH_M), depth).astype(np.float32)
        used["Rasheed 2021 grid"] = (f"floor where 20 m or deeper ({deep_grid.mean() * 100:.0f}% of the domain); "
                                     "shallower satellite readings not used for the floor")
    else:
        gb = deep_grid = None
    for k, name in enumerate(classes):
        depth[zones == k] = ZONE_DEPTH_M[name]
    flat = np.isin(zones, [classes.index(n) for n in ("Reef Crest", "Outer Reef Flat", "Inner Reef Flat")])
    dom = g.domain

    # Rim reefs (Allen crest and flats plus hand-traced reefs where the Atlas has holes).
    polys = []
    for plist in data.load("data/rim-reefs.json")["reefs"].values():
        for poly in plist:
            rings = [decode_ring(f)[::-1] for f in poly]
            if in_domain(dom, rings[0][0].mean(), rings[0][1].mean(), 0.05):
                polys.append(rings)
    rim_reef, n_rr = ring_mask(g, (fy, fx), d, polys); rim_reef &= ~land
    depth = np.where(rim_reef, np.minimum(depth, ZONE_DEPTH_M["Outer Reef Flat"]), depth); flat |= rim_reef
    used["data/rim-reefs.json"] = f"{n_rr} reef polygons as reef flat"
    # Mapped shoals: reef shoals as reef flat, shallow shoals at 3 m.
    sh = {"reef": [], "shallow": []}
    for x in data.load("data/shoals.json")["shoals"]:
        r = np.asarray(x["ring"])
        if in_domain(dom, r[:, 0].mean(), r[:, 1].mean()):
            sh[x["kind"]].append([(r[:, 0], r[:, 1])])
    shoal_reef, n_sr = ring_mask(g, (fy, fx), d, sh["reef"]); shoal_reef &= ~land
    shoal_shallow, n_ss = ring_mask(g, (fy, fx), d, sh["shallow"]); shoal_shallow &= ~land & ~shoal_reef
    depth = np.where(shoal_reef, np.minimum(depth, ZONE_DEPTH_M["Outer Reef Flat"]), depth); flat |= shoal_reef
    depth = np.where(shoal_shallow, np.minimum(depth, ZONE_DEPTH_M["Shallow Lagoon"]), depth)
    used["data/shoals.json"] = f"{n_sr} reef shoals as reef flat, {n_ss} shallow shoals at {ZONE_DEPTH_M['Shallow Lagoon']:.0f} m"
    deepenable = (np.isin(zones, [classes.index(n) for n in DEEPENABLE]) | (zones < 0)) & ~land & ~flat & ~shoal_shallow

    # GEBCO 2026 seaward profiles: measured open-sea floor off each site, where it is shallower than the slope model.
    sf = data.load("data/seaward-floor.json")["sites"]; n_sf = 0
    open_sea = (zones < 0) & ~inside_any & ~land
    if deep_grid is not None:
        open_sea &= ~deep_grid  # the grid's own sounding-based floor wins
    for prof in sf.values():
        for st in prof.get("steps", []):
            if not in_domain(dom, st["lat"], st["lon"]) or st["elevationM"] >= 0:
                continue
            cx, cy = g.px(st["lat"], st["lon"], d); D = site_disc(fy, fx, cx, cy, 1500 / d)
            if D is None:
                continue
            sl, r = D; m = (r <= 1500 / d) & open_sea[sl]
            depth[sl][m] = np.clip(-st["elevationM"], OUTER_SLOPE_TOP_M, MAX_DEPTH_M); n_sf += 1
    used["data/seaward-floor.json"] = f"{n_sf} GEBCO 2026 open-sea floor samples"
    # The outer wall: open sea outside the outline never shallower than the steep wall model (rim sills come later).
    open_sea = (zones < 0) & ~inside_any & ~land
    depth = np.where(open_sea, np.maximum(depth, wall), depth).astype(np.float32)
    del open_sea, wall

    # Rim band of the run's own outline (and any other outline in the domain), then the mouths.
    Xc, Yc = np.meshgrid((np.arange(g.nx) + 0.5) * SUB, (np.arange(g.ny) + 0.5) * SUB)
    rim_d = np.full((g.ny, g.nx), np.inf, np.float32)
    for way, ring in ways.items():
        ring = np.asarray(ring)
        if ring[:, 0].max() < g.domain["south"] or ring[:, 0].min() > g.domain["north"] or ring[:, 1].max() < g.domain["west"] or ring[:, 1].min() > g.domain["east"]:
            continue
        px, py = g.px(ring[:, 0], ring[:, 1], d)
        rim_d = np.minimum(rim_d, dist_to_polyline(Xc, Yc, px, py) * d)
    near = np.repeat(np.repeat(rim_d < RIM_OUTSIDE_M, SUB, 0), SUB, 1)
    rim_fine = np.repeat(np.repeat(rim_d < RIM_BAND_M, SUB, 0), SUB, 1) & (inside_any | near)
    # Sills (openings, passes) may only be laid on the rim: in the lagoon, or just outside the outline.
    deepenable_rim = deepenable & (inside_any | near)
    del near
    default = float(cfg["defaultSillM"])
    sill = np.where(rim_fine & deepenable, default, np.nan).astype(np.float32)
    if deep_grid is not None:  # on the rim band, a sounding-based grid depth beats the default sill
        sill = np.where(rim_fine & deepenable & deep_grid, np.minimum(gb, MAX_DEPTH_M), sill).astype(np.float32)
    mouths = []
    Xf = np.arange(fx) + 0.5; Yf = np.arange(fy) + 0.5
    for o in data.openings():
        if not (g.domain["south"] < o["lat"] < g.domain["north"] and g.domain["west"] < o["lon"] < g.domain["east"]):
            continue
        if o.get("reefFlatBridges"):
            continue  # a reef flat crosses it: a sill, not a channel (the app runs no channel there either)
        s, src = data.sill_for(o["sites"], sites_by_id, cfg, o)
        ident = {"id": data.channel_id(o), "inwardDeg": (lambda b: None if b is None else round(b))(data.inward_deg(o))}
        cx, cy = g.px(o["lat"], o["lon"], d)
        r = (o["widthM"] / 2 + 300) / d
        j0, j1 = int(max(cx - r, 0)), int(min(cx + r + 1, fx)); i0, i1 = int(max(cy - r, 0)), int(min(cy + r + 1, fy))
        r2 = (Xf[None, j0:j1] - cx) ** 2 + (Yf[i0:i1, None] - cy) ** 2
        disc = r2 <= r * r
        bed = data.bed_for(o["sites"], sites_by_id, cfg, o)
        if bed:
            # Two measured depths for one pass: the bottom is not flat. The shallower is the crest where the fairway
            # crosses the rim line, the deeper the channel bed. Along the channel the floor drops from the crest to
            # the bed over half the opening's width (150 to 600 m); across it the bed rises back to the crest depth
            # at the gap's edges.
            crest, deep, src = bed
            half = o["widthM"] / 2
            s_m = rim_d[np.arange(i0, i1)[:, None] // SUB, np.arange(j0, j1)[None, :] // SUB]
            s_m = np.minimum(s_m, np.sqrt(r2) * d)
            t_m = np.sqrt(np.maximum(r2 * d * d - s_m * s_m, 0))
            along = np.clip(s_m / np.clip(half, 150, 600), 0, 1)
            across = np.clip(t_m / max(half, d), 0, 1)
            centre = crest + (deep - crest) * along
            shaped = crest + (centre - crest) * (1 - across ** 2)
            m = disc & deepenable_rim[i0:i1, j0:j1]
            sill[i0:i1, j0:j1][m] = shaped[m]
            s = crest
            mouths.append({**ident, "lat": o["lat"], "lon": o["lon"], "widthM": o["widthM"], "sillM": crest, "bedM": deep,
                           "meanM": round(float(shaped[m].mean()), 1) if m.any() else None, "source": src, "sites": o["sites"]})
            continue
        m = disc & deepenable_rim[i0:i1, j0:j1]
        if src.startswith("bathymetry grid") and deep_grid is not None:
            # The sill came from this grid's deepest way across, so cells the grid's soundings put deeper than the sill
            # keep their depth: the crest is a line across the gap, not a plateau the size of the disc.
            gd = np.where(deep_grid[i0:i1, j0:j1], gb[i0:i1, j0:j1], 0)
            sill[i0:i1, j0:j1][m] = np.minimum(np.maximum(s, gd[m]), MAX_DEPTH_M)
        else:
            sill[i0:i1, j0:j1][m] = s
        mouths.append({**ident, "lat": o["lat"], "lon": o["lon"], "widthM": o["widthM"], "sillM": s, "source": src, "sites": o["sites"]})
    # Channels drive the flow, dive-site pins never add an opening: a pin no rim opening lists only lends the open
    # water round it (never reef) the owner's own depth for that channel, where there is one.
    listed = {sid for o in mouths for sid in o["sites"]}; extra = []
    for st in cat["sites"]:
        if st["id"] in listed or not in_domain(dom, st["lat"], st["lon"]):
            continue
        own = data.owner_depth(st["id"], sites_by_id, cfg)
        if not own:
            continue
        s_, src = own
        D = site_disc(fy, fx, *g.px(st["lat"], st["lon"], d), 250 / d)
        if D is None:
            continue
        sl, r = D; sill[sl][(r <= 250 / d) & deepenable_rim[sl]] = s_
        extra.append({"id": st["id"], "sillM": s_, "source": src})
    depth = np.minimum(np.where(np.isfinite(sill), sill, depth), MAX_DEPTH_M)
    rec["mouths"] = mouths; rec["passSills"] = extra
    del sill, rim_fine, deepenable_rim, gb, deep_grid

    # Every dive site as a depth point.
    web = data.looked_up(); points = []
    for st in cat["sites"]:
        if not in_domain(dom, st["lat"], st["lon"]):
            continue
        w = web.get(st["id"], {}); name = st["name"].lower()
        cx, cy = g.px(st["lat"], st["lon"], d)
        pinnacle = st["siteType"] == "channel-thila" or (st["siteType"] == "lagoon" and (
            "thila" in name or "giri" in name or st.get("diveTopM") or w.get("topM")))
        if pinnacle:
            if st.get("diveTopM"): top, src = float(st["diveTopM"]), "dive top depth"
            elif w.get("topM"): top, src = float(w["topM"]), "looked up"
            else: top, src = (GIRI_TOP_M, "assumed giri top") if "giri" in name else (THILA_TOP_M, "assumed thila top")
            R = (THILA_FLAT_M + (MAX_DEPTH_M - top) / THILA_SLOPE) / d
            D = site_disc(fy, fx, cx, cy, min(R, 400 / d))
            if D is None:
                continue
            sl, r = D
            cone = top + THILA_SLOPE * np.maximum(r * d - THILA_FLAT_M, 0)
            depth[sl] = np.where(~land[sl], np.minimum(depth[sl], cone), depth[sl])
            points.append({"id": st["id"], "kind": "pinnacle", "topM": top, "source": src})
            continue
        mx = st.get("diveMaxM") or w.get("maxM")
        if st.get("diveMaxM") and st.get("depthSourceUrl") == "" and st["siteType"] in ("outer-reef", "strait-wall"):
            mx = w.get("maxM")  # the owner's 30 m on an outer wall is display only: the wall drops to 100 m and more
        if mx and st["siteType"] in ("outer-reef", "corner", "strait-wall", "lagoon"):
            D = site_disc(fy, fx, cx, cy, SITE_DISC_M / d)
            if D is None:
                continue
            sl, r = D; inn = r <= SITE_DISC_M / d; dp = deepenable[sl] & inn
            if dp.any() and depth[sl][dp].max() < mx:
                m = dp & (r > SITE_DISC_M / d / 2)
                depth[sl][m] = np.maximum(depth[sl][m], float(mx))
            points.append({"id": st["id"], "kind": "reaches", "maxM": float(mx), "source": "dive max depth" if st.get("diveMaxM") else "looked up"})
        else:
            points.append({"id": st["id"], "kind": "sampled only"})
    rec["sitePoints"] = points
    used["data/sites.json"] = (f"{sum(p['kind'] == 'pinnacle' for p in points)} pinnacles, {sum(p['kind'] == 'reaches' for p in points)} wall or"
                               f" slope depths, {len(extra)} owner depths at pins not on an opening, {len(points)} sites in the domain")
    del deepenable

    # Bed roughness from the bottom-type map.
    bt, bclasses, n_bt = zone_raster(g, (fy, fx), d, "bottom-types")
    nman = np.full((fy, fx), MANNING_OPEN, np.float32)
    for k, name in enumerate(bclasses):
        nman[bt == k] = MANNING_BOTTOM.get(name, MANNING_OPEN)
    nman[flat] = np.maximum(nman[flat], MANNING_FLAT)
    used["public/overlays/bottom-types"] = f"{n_bt} bottom-type shapes to a Manning roughness"
    del bt

    def coarsen(a):
        return a.reshape(g.ny, SUB, g.nx, SUB).mean(axis=(1, 3))
    land_frac = coarsen(land.astype(np.float32)); wet = ~land
    wet_depth = coarsen(np.where(wet, depth, 0)) / np.maximum(coarsen(wet.astype(np.float32)), 1e-6)
    h = np.where(land_frac > 0.5, -2.0, wet_depth).astype(np.float32)
    reef_frac = coarsen(np.isin(zones, [classes.index(n) for n in ("Reef Crest", "Outer Reef Flat", "Inner Reef Flat")]).astype(np.float32))
    rough = (coarsen(flat.astype(np.float32)) >= 0.5) | (reef_frac >= 0.5)
    nwet = np.sqrt(coarsen(np.where(wet, nman * nman, 0)) / np.maximum(coarsen(wet.astype(np.float32)), 1e-6))
    nfield = np.where(land_frac > 0.5, MANNING_OPEN, np.maximum(nwet, MANNING_OPEN * 0.8)).astype(np.float32)
    inside = coarsen(inside_any.astype(np.float32)) > 0.5
    used["data/islands.json"] = f"{len(isl)} island outlines"
    used["public/overlays/reef-zones"] = f"{nz} reef-zone shapes"
    used["data/rims.json"] = f"{len(lagoons)} atoll outlines"
    used["data/openings.json"] = f"{len(mouths)} rim openings"
    rec["datasets"] = used
    lag = h[inside & (h > 20)]
    log(f"grid {g.ny} x {g.nx} at {dx:.0f} m ({g.ny * g.nx / 1e6:.2f} M cells): {int((h < 0).sum())} land cells,"
        f" {int(((h >= 0) & (h < 2)).sum())} reef-flat cells, {len(isl)} islands, {nz} reef shapes, {len(mouths)} rim openings")
    rec["landCells"] = int((h < 0).sum()); rec["lagoonAreaKm2"] = round(lag.size * dx * dx / 1e6)
    return g, {"h": h, "rough": rough, "n": nfield, "inside": inside}, rec
