"""Still-water depth on a 200 m grid over Huvadhoo and the sea round it (adapted from the October Malé sim's grid).

Sources, finest first:
  1. Islands: terrarium zoom 12 land (a pixel at 1 m or more is land).
  2. Reefs: the Allen Coral Atlas zones in public/overlays/reef-zones, each given a typical depth (ZONE_DEPTH_M).
  3. Lagoon floor: terrarium zoom 10 (ETOPO/GEBCO class), held at least LAGOON_MIN_M deep inside the outline.
  4. Openings through the rim: data/openings.json mouths. Open water (and satellite "slope"/"plateau" zones) in a
     mouth gets a sill depth: SILL_DEFAULT_M, or the owner's depth for the four east-side passes he gave (SILL_BY_SITE).
     Any other open water within RIM_BAND_M of the outline is held to SILL_DEFAULT_M too, so no unmapped gap is
     a 70 m hole through the rim.
  5. Outside: the outer slope falls from 30 m at the reef at 0.3 m per m, capped at MAX_DEPTH_M.
Cells average 4 x 4 subcells of 50 m. Writes out/grid.npz.
"""
import glob, json, math, os
import numpy as np
from PIL import Image, ImageDraw
from domain import DOMAIN, DX_M, LAND_ZOOM, TERRAIN_ZOOM, RIM_WAY

ROOT = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(ROOT)
OUT = os.path.join(ROOT, "out")
SUB = 4
ZONE_DEPTH_M = {"Reef Crest": 0.4, "Outer Reef Flat": 0.6, "Inner Reef Flat": 0.8, "Reef Slope": 12.0,
                "Sheltered Reef Slope": 10.0, "Back Reef Slope": 6.0, "Plateau": 10.0, "Shallow Lagoon": 3.0,
                "Deep Lagoon": 12.0}
DEEPENABLE = ("Reef Slope", "Sheltered Reef Slope", "Back Reef Slope", "Plateau", "Deep Lagoon")
LAGOON_MIN_M = float(os.environ.get("LAGOON_MIN_M", 60.0))  # assumed; see README
SILL_DEFAULT_M = float(os.environ.get("SILL_DEFAULT_M", 30.0))  # owner: "most channels ~30 m or less"
# Owner's depths (voice call, Dec 18): Kooddoo 32-34, Kondey ~30, Dhandhoo ~30, Gemanafushi middle 25-30.
SILL_BY_SITE = {"kooddoo-kandu": 33.0, "kondey-kandu": 30.0, "dhandhoo-channel": 30.0, "gemanafushi-channel": 27.0}
RIM_BAND_M = 900.0
OUTER_SLOPE_TOP_M = 30.0
OUTER_SLOPE = 0.3
MAX_DEPTH_M = 250.0
LAND_M = 1.0


def projection():
    lat0 = (DOMAIN["south"] + DOMAIN["north"]) / 2
    return lat0, 111_320.0 * math.cos(math.radians(lat0)), 110_574.0


def shape():
    _, kx, ky = projection()
    return (int(round((DOMAIN["north"] - DOMAIN["south"]) * ky / DX_M)),
            int(round((DOMAIN["east"] - DOMAIN["west"]) * kx / DX_M)))


def lonlat_of(i, j):
    _, kx, ky = projection()
    return DOMAIN["west"] + (j + 0.5) * DX_M / kx, DOMAIN["south"] + (i + 0.5) * DX_M / ky


def cell_of(lat, lon):
    _, kx, ky = projection()
    return (lat - DOMAIN["south"]) * ky / DX_M - 0.5, (lon - DOMAIN["west"]) * kx / DX_M - 0.5


def mosaic(z):
    files = glob.glob(os.path.join(ROOT, "cache", "terrarium", f"{z}_*.png"))
    keys = [tuple(int(v) for v in os.path.basename(f)[:-4].split("_")[1:]) for f in files]
    xs = sorted({k[0] for k in keys}); ys = sorted({k[1] for k in keys})
    m = np.zeros((256 * len(ys), 256 * len(xs)), dtype=np.float32)
    for f, (x, y) in zip(files, keys):
        a = np.asarray(Image.open(f).convert("RGB")).astype(np.float32)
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


def zone_raster(fine_shape):
    index = json.load(open(os.path.join(REPO, "public", "overlays", "reef-zones", "index.json")))
    classes = index["classes"]
    ny, nx = fine_shape
    _, kx, ky = projection(); d = DX_M / SUB
    zones = np.full(fine_shape, -1, dtype=np.int8)
    for tile in index["tiles"]:
        if tile["east"] < DOMAIN["west"] or tile["west"] > DOMAIN["east"] or tile["north"] < DOMAIN["south"] or tile["south"] > DOMAIN["north"]:
            continue
        for cls, *rings in json.load(open(os.path.join(REPO, "public", "overlays", "reef-zones", tile["file"]))):
            pix = []
            for flat in rings:
                lon, lat = decode_ring(flat)
                pix.append(((lon - DOMAIN["west"]) * kx / d, (lat - DOMAIN["south"]) * ky / d))
            c0 = max(int(pix[0][0].min()) - 1, 0); c1 = min(int(pix[0][0].max()) + 2, nx)
            r0 = max(int(pix[0][1].min()) - 1, 0); r1 = min(int(pix[0][1].max()) + 2, ny)
            if c1 <= c0 or r1 <= r0:
                continue
            img = Image.new("1", (c1 - c0, r1 - r0), 0); draw = ImageDraw.Draw(img)
            for k, (px, py) in enumerate(pix):
                if len(px) >= 3:
                    draw.polygon(list(zip(px - c0, py - r0)), fill=0 if k else 1)
            zones[r0:r1, c0:c1][np.asarray(img, dtype=bool)] = cls
    return zones, classes


def outline_px(d):
    _, kx, ky = projection()
    ring = np.asarray(json.load(open(os.path.join(REPO, "data", "rims.json")))["rims"][RIM_WAY])
    return (ring[:, 1] - DOMAIN["west"]) * kx / d, (ring[:, 0] - DOMAIN["south"]) * ky / d


def dist_to_polyline(X, Y, px, py):
    """Distance (in the units of X, Y) from each point to the closed polyline."""
    out = np.full(X.shape, np.inf)
    ax, ay = px, py; bx, by = np.roll(px, -1), np.roll(py, -1)
    for k in range(len(ax)):
        dx, dy = bx[k] - ax[k], by[k] - ay[k]
        L2 = dx * dx + dy * dy or 1e-9
        t = np.clip(((X - ax[k]) * dx + (Y - ay[k]) * dy) / L2, 0, 1)
        out = np.minimum(out, np.hypot(X - ax[k] - t * dx, Y - ay[k] - t * dy))
    return out


def dilate_steps(mask, steps):
    """Number of 4-neighbour dilation steps from mask (capped at steps+1)."""
    dist = np.where(mask, 0, steps + 1).astype(np.int32)
    cur = mask.copy()
    for s in range(1, steps + 1):
        n = cur.copy()
        n[1:] |= cur[:-1]; n[:-1] |= cur[1:]; n[:, 1:] |= cur[:, :-1]; n[:, :-1] |= cur[:, 1:]
        dist[n & ~cur] = s
        cur = n
    return dist


def build():
    ny, nx = shape(); fy, fx = ny * SUB, nx * SUB
    _, kx, ky = projection(); d = DX_M / SUB
    lon = DOMAIN["west"] + (np.arange(fx) + 0.5) * d / kx
    lat = DOMAIN["south"] + (np.arange(fy) + 0.5) * d / ky
    LON, LAT = np.meshgrid(lon, lat)
    sea = -sample(mosaic(TERRAIN_ZOOM), LON, LAT)
    land = sample(mosaic(LAND_ZOOM), LON, LAT) >= LAND_M
    del LON, LAT
    zones, classes = zone_raster((fy, fx))
    px, py = outline_px(d)
    img = Image.new("1", (fx, fy), 0); ImageDraw.Draw(img).polygon(list(zip(px, py)), fill=1)
    inside = np.asarray(img, dtype=bool)
    reefy = zones >= 0
    steps = int((MAX_DEPTH_M - OUTER_SLOPE_TOP_M) / OUTER_SLOPE / d) + 1
    dist_m = dilate_steps(reefy | inside | land, steps) * d
    ocean_floor = np.minimum(OUTER_SLOPE_TOP_M + OUTER_SLOPE * dist_m, MAX_DEPTH_M)
    print(f"terrarium inside the outline, open water: p10/50/90 {np.percentile(sea[inside & ~reefy & ~land], [10, 50, 90]).round(0)} m")
    depth = np.where(inside, np.maximum(sea, LAGOON_MIN_M), np.maximum(sea, ocean_floor))
    for k, name in enumerate(classes):
        depth = np.where(zones == k, ZONE_DEPTH_M[name], depth)
    deepenable = np.isin(zones, [classes.index(n) for n in DEEPENABLE]) | (zones < 0)

    # Rim band and mouths, on the 50 m subcells (coarse first: distance on 200 m centres then upsampled).
    Xc = (np.arange(nx) + 0.5) * SUB; Yc = (np.arange(ny) + 0.5) * SUB
    XC, YC = np.meshgrid(Xc, Yc)
    rim_d = dist_to_polyline(XC, YC, px, py) * d  # metres, per cell
    rim_d = np.repeat(np.repeat(rim_d, SUB, 0), SUB, 1)
    sill = np.where((rim_d < RIM_BAND_M) & deepenable & ~land, SILL_DEFAULT_M, np.nan)
    openings = [o for o in json.load(open(os.path.join(REPO, "data", "openings.json")))["openings"] if any(a.startswith("gaafu") for a in o["atollIds"])]
    Xf = (np.arange(fx) + 0.5); Yf = (np.arange(fy) + 0.5)
    named = {}
    for o in openings:
        s = next((SILL_BY_SITE[x] for x in o["sites"] if x in SILL_BY_SITE), SILL_DEFAULT_M)
        cx = (o["lon"] - DOMAIN["west"]) * kx / d; cy = (o["lat"] - DOMAIN["south"]) * ky / d
        r = (o["widthM"] / 2 + 300) / d
        j0, j1 = int(max(cx - r, 0)), int(min(cx + r + 1, fx)); i0, i1 = int(max(cy - r, 0)), int(min(cy + r + 1, fy))
        sub = (Xf[None, j0:j1] - cx) ** 2 + (Yf[i0:i1, None] - cy) ** 2 <= r * r
        m = sub & deepenable[i0:i1, j0:j1] & ~land[i0:i1, j0:j1]
        sill[i0:i1, j0:j1][m] = s
        for x in o["sites"]:
            if x in SILL_BY_SITE:
                named[x] = (o["widthM"], s)
    depth = np.where(np.isfinite(sill), sill, depth)
    depth = np.minimum(depth, MAX_DEPTH_M)
    print(f"{len(openings)} Huvadhoo mouths; named sills {named}")

    def coarsen(a):
        return a.reshape(ny, SUB, nx, SUB).mean(axis=(1, 3))
    land_frac = coarsen(land.astype(np.float32))
    wet = ~land
    wet_depth = coarsen(np.where(wet, depth, 0)) / np.maximum(coarsen(wet.astype(np.float32)), 1e-6)
    h = np.where(land_frac > 0.5, -2.0, wet_depth)
    zone_cell = np.full((ny, nx), -1, dtype=np.int8); best = np.zeros((ny, nx))
    for k in range(len(classes)):
        f = coarsen((zones == k).astype(np.float32))
        zone_cell = np.where(f > best, k, zone_cell); best = np.maximum(best, f)
    zone_cell = np.where(best >= 0.25, zone_cell, -1)
    os.makedirs(OUT, exist_ok=True)
    np.savez_compressed(os.path.join(OUT, "grid.npz"), h=h, zone=zone_cell, classes=np.array(classes), dx=DX_M,
                        inside=coarsen(inside.astype(np.float32)) > 0.5,
                        domain=np.array([DOMAIN[k] for k in ("south", "north", "west", "east")]))
    lag = h[(coarsen(inside.astype(np.float32)) > 0.5) & (h > 20)]
    print(f"grid {ny} x {nx}: land {np.sum(h < 0)}, reef flat {np.sum((h >= 0) & (h < 2))}, lagoon p50 {np.median(lag):.0f} m,"
          f" lagoon area {lag.size * DX_M**2 / 1e6:.0f} km2")
    preview(h)


def preview(h):
    rgb = np.zeros(h.shape + (3,), np.uint8)
    t = np.clip(np.log(np.maximum(h, 0.3)) / np.log(250), 0, 1)
    rgb[..., 2] = (60 + 195 * t).astype(np.uint8); rgb[..., 1] = (200 * (1 - t)).astype(np.uint8)
    rgb[h < 0] = (230, 140, 40)
    Image.fromarray(rgb[::-1]).save(os.path.join(OUT, "grid.png"))


if __name__ == "__main__":
    build()
