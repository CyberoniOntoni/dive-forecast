"""Ready-built atoll models: the depth grid of each run, built once from all the data in the repo and shipped in
models/, so a PC only runs the simulation. A model holds the still-water depth of every cell (land negative), the
reef-flat mask (rougher bed), the lagoon mask, and the record of every input and assumption it was built from.
"""
import hashlib
import json
import os

import numpy as np
from PIL import Image, ImageDraw

from . import data, grid

DIR = os.path.join(data.TOOL, "models")


def path(run, dx):
    return os.path.join(DIR, f"{run}_{int(dx)}m.npz")


# The repo's own data files a model reads (the Atlas tile folders are left out: thousands of files that rarely change).
REPO_FILES = ("data/sites.json", "data/openings.json", "data/rims.json", "data/islands.json", "data/rim-reefs.json",
              "data/shoals.json", "data/seaward-floor.json")


def inputs(run):
    """A fingerprint of the files a model is built from: the depth tables, the grid extract, the repo's data files and
    the build code. A model whose fingerprint differs is rebuilt before a run, so an edit to channel_depths.json (or a
    newer catalog merged in) takes effect."""
    h = hashlib.sha256()
    files = [os.path.join(data.TOOL, rel) for rel in (
        "channel_depths.json", "looked_up.json", "pub173.json", "grid_sills.json", os.path.join("bathy", f"{run}.npz"),
        os.path.join("flowsim", "grid.py"), os.path.join("flowsim", "data.py"), os.path.join("flowsim", "bathy.py"))]
    files += [os.path.join(data.REPO, *rel.split("/")) for rel in REPO_FILES]
    for p in files:
        rel = os.path.relpath(p, data.REPO)
        h.update(rel.replace(os.sep, "/").encode())
        if os.path.exists(p):
            with open(p, "rb") as f:
                h.update(f.read().replace(b"\r\n", b"\n"))  # same on a Windows checkout with CRLF
    return h.hexdigest()[:16]


def save(run, g, arr, rec):
    rec["inputs"] = inputs(run)
    os.makedirs(DIR, exist_ok=True)
    np.savez_compressed(path(run, g.dx), h=np.round(arr["h"] * 10).astype(np.int16), rough=arr["rough"], inside=arr["inside"],
                        n=np.round(arr["n"] * 1e4).astype(np.uint16),
                        record=json.dumps(rec))
    preview(run, g, arr, rec)


def load(run, dx):
    p = path(run, dx)
    if not os.path.exists(p):
        return None
    z = np.load(p)
    rec = json.loads(str(z["record"]))
    g = grid.Grid(rec["domain"], dx)
    assert (g.ny, g.nx) == tuple(rec["cells"]), "model file does not match its grid"
    return g, {"h": z["h"].astype(np.float32) / 10, "rough": z["rough"], "inside": z["inside"],
                "n": z["n"].astype(np.float32) / 1e4 if "n" in z else np.where(z["rough"], 0.035, 0.025).astype(np.float32)}, rec


def preview(run, g, arr, rec):
    """A picture of the model: land dark green, reef flats sand, water blue by depth, rim openings red with their sill."""
    h = arr["h"]
    rgb = np.zeros(h.shape + (3,), np.uint8)
    t = np.clip(np.log1p(np.maximum(h, 0)) / np.log1p(250), 0, 1)[..., None]
    rgb[:] = (np.array([180, 225, 245]) * (1 - t) + np.array([10, 40, 110]) * t).astype(np.uint8)
    rgb[arr["rough"] & (h >= 0)] = (235, 220, 170)
    rgb[h < 0] = (40, 110, 50)
    img = Image.fromarray(rgb[::-1])
    scale = max(1, 1200 // max(g.nx, g.ny))
    img = img.resize((g.nx * scale, g.ny * scale), Image.NEAREST)
    draw = ImageDraw.Draw(img)
    for o in rec["mouths"]:
        fi, fj = g.cell(o["lat"], o["lon"])
        x, y = (fj + 0.5) * scale, (g.ny - 1 - fi + 0.5) * scale
        col = (230, 30, 30) if not o["source"].startswith("default") else (255, 150, 150)
        draw.ellipse([x - 3, y - 3, x + 3, y + 3], outline=col, width=2)
        if not o["source"].startswith("default"):
            draw.text((x + 5, y - 6), f"{o['sillM']:.0f} m", fill=(200, 0, 0))
    draw.text((6, 6), f"{run}  {int(g.dx)} m cells  {g.ny} x {g.nx}", fill=(0, 0, 0))
    img.save(os.path.join(DIR, f"{run}_{int(g.dx)}m.png"))


def build_all(dx, cache, names=None, log=print):
    runs = data.runs()
    index_path = os.path.join(DIR, "index.json")
    index = json.load(open(index_path)) if os.path.exists(index_path) else {}
    for key, r in runs.items():
        if names and key not in names and not set(names) & set(r["atolls"]):
            continue
        g, arr, rec = grid.build(r, dx, cache, log=log)
        save(key, g, arr, rec)
        src = {}
        for o in rec["mouths"]:
            k = o["source"].split(" (")[0]
            src[k] = src.get(k, 0) + 1
        index[f"{key}_{int(dx)}m"] = {"run": key, "atolls": r["atolls"], "dxM": dx, "cells": rec["cells"],
                                      "islands": rec["islands"], "rimOpenings": len(rec["mouths"]), "sillSources": src,
                                      "lagoons": rec["lagoons"], "lagoonAreaKm2": rec["lagoonAreaKm2"]}
        with open(index_path, "w", encoding="utf-8") as f:
            json.dump(index, f, indent=1)
