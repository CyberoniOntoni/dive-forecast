"""
Finds the ways through each atoll's rim that data/openings.json does not list, on the project's own Sentinel-2 composites
at their native 10 m (scripts/imagery/sentinel2.py composite), for the hand-traced list in
data/sources/hand-traced-gaps.json. Every pixel gets a shoalness: how much redder it is than the open sea, plus how much
greener than blue. Flooding that surface from the sea and from the lagoon at once (a watershed) meets on the crest of the
rim, and each dip in that crest clear of every listed gap is a candidate, down to cuts of about 30 m.

Prints candidates only and changes nothing: each must be checked by eye on imagery before it goes in the list (dark
seagrass, wet land, breaking waves and lagoons shut inside the reef also come up; so do coasts open for over 5 km).

  pip install numpy scipy pillow rasterio scikit-image
  python3 scripts/imagery/sentinel2.py composite <work dir> <way id>
  python3 scripts/imagery/find-cuts.py <work dir> <way id> [threshold]

The threshold is the shoalness still taken as a way through: 60 finds deep water and most cuts, 110 the narrowest dredged
ones, whose pixels are half reef. Two dips are two candidates when the crest between them rises DIP_RISE above the
shallower one, however low it all is. One line of JSON a candidate: its shoalness, its middle, how far the dip runs before
it joins a deeper one, how far it lies from the nearest listed gap's edge and inside the outline, all in metres, and `around`, the upper quartile of
the shoalness within 250 m (a narrow cut stands far below it). Needs about 5 GB for the largest atolls: run one at a time.
"""
import glob
import json
import math
import os
import sys

import numpy as np
import rasterio
from PIL import Image, ImageDraw
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject
from scipy import ndimage as nd
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
from skimage.segmentation import watershed

DATA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "data")
PAD_DEG = 0.025
STEP_DEG = 0.00009  # 10 m
M_PER_DEG = 111_320
# A candidate this near a listed gap's edge is that gap, m.
GAP_CLEAR_M = 60
# How far the crest rises between two dips for both to be listed, and the steps it is climbed in.
DIP_RISE = 20
DIP_STEP = 5


def composite_of(work, way, transform, shape):
    """The outline's composites on one grid, and which MGRS tile each pixel came from (their sea brightness differs)."""
    rgb = np.zeros((3, *shape), np.uint8)
    source = np.zeros(shape, np.uint8)
    files = sorted(glob.glob(os.path.join(work, f"{way}-*.tif")))
    # The marker is written once every tile is done: a missing tile would read as reef, hiding its cuts.
    if not files or not os.path.exists(os.path.join(work, f"{way}.done")):
        sys.exit(f"no finished composite of {way} in {work}: run sentinel2.py composite {work} {way}")
    for index, file in enumerate(files, 1):
        with rasterio.open(file) as src:
            part = np.zeros_like(rgb)
            reproject(rasterio.band(src, [1, 2, 3]), part, dst_transform=transform, dst_crs="EPSG:4326",
                      resampling=Resampling.nearest, src_nodata=0, dst_nodata=0)
        fresh = (rgb.sum(0) == 0) & (part.sum(0) > 0)
        rgb[:, fresh] = part[:, fresh]
        source[fresh] = index
    return rgb, source, len(files)


def dips(crest, threshold):
    """
    The pixels of each dip in the crest, climbing it step by step: dips that meet become the deepest one, and the others
    are listed as they were just before, when they lay DIP_RISE below the meeting.
    """
    ys, xs = np.nonzero(crest < threshold)
    if not len(ys):
        return []
    height = crest[ys, xs]
    # Crest pixels up to three apart still touch: it steps from one side of the flood line to the other.
    pairs = cKDTree(np.column_stack([ys, xs])).query_pairs(3, p=np.inf, output_type="ndarray")
    meets = np.maximum(height[pairs[:, 0]], height[pairs[:, 1]])
    listed, live = [], []
    for top in [*np.arange(DIP_STEP, threshold, DIP_STEP), threshold]:
        low = np.flatnonzero(height < top)
        near = pairs[meets < top]
        links = coo_matrix((np.ones(len(near)), (near[:, 0], near[:, 1])), shape=(len(ys), len(ys)))
        labels = connected_components(links, directed=False)[1]
        met = {}
        for floor, dip in live:
            met.setdefault(labels[dip[0]], []).append((floor, dip))
        live = []
        order = low[np.argsort(labels[low], kind="stable")]
        for dip in np.split(order, np.flatnonzero(np.diff(labels[order])) + 1) if len(order) else []:
            joined = sorted(met.get(labels[dip[0]], []), key=lambda item: item[0])
            listed += [other for floor, other in joined[1:] if top - floor >= DIP_RISE]
            live.append((joined[0][0] if joined else height[dip].min(), dip))
    return [(ys[dip], xs[dip]) for dip in listed + [dip for _, dip in live]]


def main():
    work, way = sys.argv[1], sys.argv[2]
    threshold = float(sys.argv[3]) if len(sys.argv) > 3 else 60
    rims = json.load(open(os.path.join(DATA, "rims.json")))
    ring = {**rims["rims"], **rims.get("flowRims", {})}[way]
    lats, lons = [p[0] for p in ring], [p[1] for p in ring]
    north, west = max(lats) + PAD_DEG, min(lons) - PAD_DEG
    shape = (int((north - min(lats) + PAD_DEG) / STEP_DEG), int((max(lons) + PAD_DEG - west) / STEP_DEG))
    rgb, source, tiles = composite_of(work, way, from_origin(west, north, STEP_DEG, STEP_DEG), shape)
    red, green, blue = rgb.astype(np.float32)
    seen = rgb.sum(0) > 0

    mask = Image.new("L", shape[::-1])
    ImageDraw.Draw(mask).polygon([((lon - west) / STEP_DEG, (north - lat) / STEP_DEG) for lat, lon in ring], fill=1)
    within = np.asarray(mask) > 0
    # Metres inside the outline, negative outside.
    inside = np.where(within, nd.distance_transform_edt(within), -nd.distance_transform_edt(~within)) * 10

    sea = seen & (inside < -400) & (inside > -2500)
    base = np.full(shape, np.median(red[sea]), np.float32)
    for index in range(1, tiles + 1):
        own = sea & (source == index)
        if own.sum() > 5000:
            base[source == index] = np.median(red[own])
    unseen = 100 * np.mean(~seen[np.abs(inside) < 500])
    if unseen >= 0.05:
        print(f"{way}: no imagery on {unseen:.1f} % of the rim, not searched", file=sys.stderr)
    shoal = np.clip(red - base, 0, None) + 1.5 * np.clip(green - 1.1 * blue, 0, None)
    shoal[~seen] = 255
    shoal[~seen & (inside < -300)] = 0

    # The lagoon to flood from: large deep water well inside the outline.
    pools, count = nd.label((shoal < 35) & (inside > 500))
    sizes = nd.sum_labels(np.ones(shape), pools, range(1, count + 1))
    depths = nd.maximum(inside, pools, range(1, count + 1))
    widest = inside.max()
    lagoon = [i + 1 for i in range(count) if sizes[i] > 4000 and depths[i] > min(1500, 0.6 * widest)]
    marks = np.zeros(shape, np.int32)
    marks[inside < -500] = 1
    marks[np.isin(pools, lagoon) & (inside > (900 if widest > 1800 else 500))] = 2
    if not lagoon:
        sys.exit(f"{way}: no lagoon found to flood from")
    side = watershed(np.clip(shoal, 0, 255).astype(np.uint8), marks, connectivity=2, mask=inside > -900)

    # The crest: where the two floods touch, at the higher of the two pixels, the lowest such touch of each pixel.
    rows, cols = shape
    crest = np.full(shape, 999, np.float32)
    for dy, dx in ((0, 1), (1, 0), (1, 1), (1, -1)):
        here = (slice(0, rows - dy), slice(max(0, -dx), cols - max(0, dx)))
        there = (slice(dy, rows), slice(max(0, dx), cols + min(0, dx)))
        meet = (side[here] > 0) & (side[there] > 0) & (side[here] != side[there])
        crest[here] = np.minimum(crest[here], np.where(meet, np.maximum(shoal[here], shoal[there]), 999))

    openings = json.load(open(os.path.join(DATA, "openings.json")))["openings"]
    ys, xs = np.nonzero(crest < threshold)
    lat, lon = north - (ys + 0.5) * STEP_DEG, west + (xs + 0.5) * STEP_DEG
    clear = np.full(len(ys), np.inf)
    for gap in openings:
        if gap["wayId"] == way and not gap.get("reefFlatBridges"):
            metres = np.hypot((lat - gap["lat"]) * M_PER_DEG,
                              (lon - gap["lon"]) * M_PER_DEG * math.cos(math.radians(gap["lat"])))
            clear = np.minimum(clear, metres - gap["widthM"] / 2)
    free = np.zeros(shape, bool)
    away = np.zeros(shape, np.float32)
    keep = clear > GAP_CLEAR_M
    free[ys[keep], xs[keep]] = True
    away[ys, xs] = clear
    found = []
    for yy, xx in dips(np.where(free, crest, np.inf), threshold):
        level = crest[yy, xx]
        # The middle of its lowest part.
        low = level <= level.min() + 8
        middle = np.where(low, np.hypot(yy - yy[low].mean(), xx - xx[low].mean()), np.inf).argmin()
        y, x = yy[middle], xx[middle]
        near = shoal[max(0, y - 25): y + 26, max(0, x - 25): x + 26]
        found.append({
            "shoal": round(float(level.min())),
            "lat": round(north - (y + 0.5) * STEP_DEG, 5),
            "lon": round(west + (x + 0.5) * STEP_DEG, 5),
            "runsM": int(max(np.ptp(yy), np.ptp(xx)) * 10 + 10),
            "gapM": round(float(away[y, x])) if np.isfinite(away[y, x]) else None,
            "insideM": round(float(inside[y, x])),
            "around": round(float(np.percentile(near, 75))),
        })
    for row in sorted(found, key=lambda row: row["shoal"]):
        print(json.dumps(row))


if __name__ == "__main__":
    main()
