"""One simulation run: grid, forcing, time stepping, results file."""
import datetime as dt
import json
import math
import os
import sys
import time

import numpy as np

from . import data, forcing, grid, models, solver
from .xp import GPU, device_name, to_host, xp

SAMPLE_S = 600  # site series every 10 minutes
TAB_DT = 600.0
# Two days from rest: the tide settles within hours, but the slow circulation of a deep lagoon (friction time H / (Cd U),
# about 60 m / (0.0025 x 0.1 m/s), a few days) needs longer; one day left it still moving toward its mean state.
SPINUP_H = 48
KN = 1.943844


def catmull(y, n_out, per):
    """Cubic (Catmull-Rom) interpolation of hourly rows y [hours, ...] onto n_out rows every 1/per hour."""
    tq = np.arange(n_out) / per
    k = np.clip(np.floor(tq).astype(int), 0, len(y) - 2); s = (tq - k).reshape((-1,) + (1,) * (y.ndim - 1))
    y0 = y[np.maximum(k - 1, 0)]; y1 = y[k]; y2 = y[k + 1]; y3 = y[np.minimum(k + 2, len(y) - 1)]
    return 0.5 * (2 * y1 + (-y0 + y2) * s + (2 * y0 - 5 * y1 + 4 * y2 - y3) * s**2 + (-y0 + 3 * y1 - 3 * y2 + y3) * s**3)


def interp_rows(table, along, pts):
    return np.array([np.interp(along, pts, r) for r in table], dtype=np.float32)


def bilinear_weights(q, pts):
    """Weights [len(q), len(pts)] for linear interpolation of a lattice axis."""
    w = np.zeros((len(q), len(pts)), np.float32)
    for k, x in enumerate(np.clip(q, pts[0], pts[-1])):
        j = min(np.searchsorted(pts, x, side="right") - 1, len(pts) - 2)
        a = (x - pts[j]) / (pts[j + 1] - pts[j]); w[k, j] = 1 - a; w[k, j + 1] = a
    return w


def site_cells(g, h, sites):
    reach = max(3, int(round(600 / g.dx)))
    out = []
    for s in sites:
        fi, fj = g.cell(s["lat"], s["lon"]); best = None
        for di in range(-reach, reach + 1):
            for dj in range(-reach, reach + 1):
                i, j = int(round(fi)) + di, int(round(fj)) + dj
                if 0 <= i < g.ny and 0 <= j < g.nx and h[i, j] >= 3.0:
                    d = math.hypot(i - fi, j - fj)
                    if best is None or d < best[0]:
                        best = (d, i, j)
        out.append(best)
    return out


def principal_axis(u, v):
    """Bearing (deg, 0-180) of the major axis of the flow, and the share of variance along it."""
    c = np.cov(np.vstack([u, v]))
    w, vec = np.linalg.eigh(c)
    major = vec[:, 1]
    return math.degrees(math.atan2(major[0], major[1])) % 180, float(w[1] / max(w.sum(), 1e-12))


def run(name, start, days, dx, out_dir, cache, wind=True, log=print, max_hours=None, current_scale=1.0):
    key, r = data.find_run(name)
    t_start = dt.date.fromisoformat(start)
    spin_from = t_start - dt.timedelta(hours=SPINUP_H)
    end = t_start + dt.timedelta(days=days)  # last day fetched; runs to 00:00 of it
    log(f"run {key}: {start} for {days} days at {dx:.0f} m on {device_name()}")

    built = models.load(key, dx)
    if built and built[2].get("inputs") != models.inputs(key):
        log("the depth tables or build code changed since the ready model was made: rebuilding it")
        built = None
    if built:
        g, arr, rec = built
        log(f"atoll model {os.path.basename(models.path(key, dx))}: {g.ny} x {g.nx} cells, {len(rec['mouths'])} rim openings")
    else:
        log(f"building the {key} model at {dx:.0f} m from the repo data (downloads map tiles once)")
        g, arr, rec = grid.build(r, dx, os.path.join(cache, "terrain"), log=log)
        if os.access(models.DIR, os.W_OK):
            models.save(key, g, arr, rec)
    h = arr["h"]
    F = forcing.build(g.domain, spin_from.isoformat(), end.isoformat(), cache, wind=wind)
    if current_scale != 1.0:
        # The feed's drift is a surface current; spread over the whole water column it may push too hard. Scaling it
        # tests how much of each channel's flow is the push and how much the tide.
        for e in F["edges"].values():
            e["u"] = e["u"] * current_scale; e["v"] = e["v"] * current_scale
        F["summary"] = {**F["summary"], "oceanCurrentScale": current_scale}
    hours = (end - spin_from).days * 24  # forcing has 24 more hours (the last fetched day); we stop at its 00:00
    if max_hours:
        hours = min(hours, max_hours)
    per = int(3600 / TAB_DT); ntab = hours * per + 1
    row_lat = g.lonlat(np.arange(g.ny), 0)[1]; col_lon = g.lonlat(0, np.arange(g.nx))[0]
    tabs = {}
    for edge, along, pts in (("w", row_lat, F["lats"]), ("e", row_lat, F["lats"]), ("s", col_lon, F["lons"]), ("n", col_lon, F["lons"])):
        e = F["edges"][edge]
        tabs[edge] = tuple(interp_rows(catmull(e[q][:hours + 1], ntab, per), along, pts) for q in ("eta", "u", "v"))
    wind_table = None
    if F["wind"] is not None:
        wl, wo, wu, wv = F["wind"]
        wind_table = (bilinear_weights(row_lat, wl), bilinear_weights(col_lon, wo).T,
                      catmull(wu[:hours + 1], ntab, per).astype(np.float32), catmull(wv[:hours + 1], ntab, per).astype(np.float32))

    m = solver.Model(h, arr["n"], dx, g.lat0, tabs, wind_table, TAB_DT)
    cat = data.catalog()
    sites = [s for s in cat["sites"] if s["atollId"] in r["atolls"]]
    cells = site_cells(g, h, sites)
    keep = [k for k, c in enumerate(cells) if c is not None]
    sites = [sites[k] for k in keep]; cells = [cells[k] for k in keep]
    # Each site records a small window round its pin and keeps the cell with the most tidal swing, so a pin a cell off
    # a channel's main stream still reads the stream. The window is about 400 m for a pass, corner or channel thila,
    # and about 150 m for a wall, lagoon or other site, so those read their own spot and not a gap next door.
    win = []
    for s, (_, i0, j0) in zip(sites, cells):
        reach = 400 if s.get("siteType") in ("pass", "corner", "channel-thila") else 150
        rad = max(1, int(round(reach / dx)))
        win.append([(i, j) for i in range(i0 - rad, i0 + rad + 1) for j in range(j0 - rad, j0 + rad + 1)
                    if 0 <= i < g.ny and 0 <= j < g.nx and h[i, j] >= 3.0 and math.hypot(i - i0, j - j0) <= rad + 0.5])
    flat = [c for w in win for c in w]
    ci = xp.asarray([c[0] for c in flat]); cj = xp.asarray([c[1] for c in flat])
    mouths = rec["mouths"]
    # Each rim opening is read at the water cell nearest its centre that is at least about as deep as its sill
    # (80 %, at least 1 m), within its half width (at least 150 m): the centre of a gap often falls on a reef flat
    # or bank, where the current is near nil, while the deepest cell nearby is often open sea or another channel.
    mcell = []
    for o in mouths:
        fi, fj = g.cell(o["lat"], o["lon"]); i0, j0 = int(round(fi)), int(round(fj))
        rad = max(1, int(round(max(o["widthM"] / 2, 150) / dx))); need = max(1.0, 0.8 * float(o["sillM"])); best = None
        for i in range(max(i0 - rad, 0), min(i0 + rad + 1, g.ny)):
            for j in range(max(j0 - rad, 0), min(j0 + rad + 1, g.nx)):
                r_ = math.hypot(i - fi, j - fj)
                if r_ <= rad + 0.5 and h[i, j] >= need and (best is None or r_ < best[0]):
                    best = (r_, i, j)
        mcell.append(best[1:] if best else (min(max(i0, 0), g.ny - 1), min(max(j0, 0), g.nx - 1)))
    mi = xp.asarray([c[0] for c in mcell]); mj = xp.asarray([c[1] for c in mcell])
    # Each opening's section: a line through the gap's middle, square to its inward axis (the app's, data.inward_deg),
    # its width across; the water cells on it (1 m deep or more) carry the flow. Each cell stands for the line's length
    # over the cells it crosses, so a line at 45 degrees is not counted 1.4 times. The flow through it along the axis is
    # what a channel model carries in or out, so it is what each gap's forecast is tuned against.
    # Only cells inside the outline count, where the sill is laid: a cell outside it is already on the outer wall, which
    # falls 2 m per m, so where the outline bends away from the straight line its ends would add 200 m deep water and
    # dilute the crest's flow.
    rimside = np.asarray(arr["inside"], dtype=bool)
    sec_cells, sec_of, sec_n, sec_ds = [], [], [], []
    for k, o in enumerate(mouths):
        b = o.get("inwardDeg")
        if b is None:
            continue
        ne, nn = math.sin(math.radians(b)), math.cos(math.radians(b))
        fi, fj = g.cell(o["lat"], o["lon"])
        half = max(o["widthM"] / 2, dx) / dx; crossed = []
        for t in np.arange(-half, half + 1e-9, 0.25):
            c = (int(round(fi - t * ne)), int(round(fj + t * nn)))  # along (cos b, -sin b) in (east, north)
            if 0 <= c[0] < g.ny and 0 <= c[1] < g.nx and c not in crossed:
                crossed.append(c)
        ds = 2 * half * dx / max(len(crossed), 1)
        keep = [c for c in crossed if rimside[c]]
        if len(keep) < 2:
            keep = crossed  # the line lies off the outline altogether: take it as it is
        for i, j in keep:
            if h[i, j] >= 1.0:
                sec_cells.append((i, j)); sec_of.append(k); sec_n.append((ne, nn)); sec_ds.append(ds)
    si_ = xp.asarray([c[0] for c in sec_cells], dtype=xp.int64); sj_ = xp.asarray([c[1] for c in sec_cells], dtype=xp.int64)
    sec_of = np.asarray(sec_of, dtype=np.int64); sec_n = np.asarray(sec_n, dtype=np.float32).reshape(-1, 2)
    sec_ds = np.asarray(sec_ds, dtype=np.float32)
    inside = xp.asarray(arr["inside"])
    cell_area = dx * dx

    per_s = int(3600 / SAMPLE_S); ns = hours * per_s + 1
    steps = int(round(SAMPLE_S / float(m.dt)))
    S = {k: np.zeros((ns, len(flat)), np.float32) for k in ("eta", "u", "v")}
    M = {k: np.zeros((ns, len(mouths)), np.float32) for k in ("eta", "u", "v")}
    Q = np.zeros((ns, len(mouths)), np.float32); A = np.zeros((ns, len(mouths)), np.float32)
    h_sec = h[[c[0] for c in sec_cells], [c[1] for c in sec_cells]].astype(np.float32) if sec_cells else np.zeros(0, np.float32)
    vol = np.zeros(ns)
    co = max(1, int(round(200 / dx)))  # hourly maps kept at 200 m or coarser
    cy, cx = g.ny // co, g.nx // co
    fields = np.zeros((hours + 1, 3, cy, cx), np.float16)

    def record(k):
        uc, vc = m.centred()
        for q, a in (("eta", m.eta), ("u", uc), ("v", vc)):
            S[q][k] = to_host(a[ci, cj]); M[q][k] = to_host(a[mi, mj])
        if len(sec_of):
            D = np.maximum(h_sec + to_host(m.eta[si_, sj_]), 0)
            un = to_host(uc[si_, sj_]) * sec_n[:, 0] + to_host(vc[si_, sj_]) * sec_n[:, 1]
            Q[k] = np.bincount(sec_of, un * D * sec_ds, len(mouths)); A[k] = np.bincount(sec_of, D * sec_ds, len(mouths))
        vol[k] = float(to_host((m.eta * inside).sum())) * cell_area
        if k % per_s == 0:
            for q, a in enumerate((m.eta, uc, vc)):
                fields[k // per_s, q] = to_host(a[:cy * co, :cx * co].reshape(cy, co, cx, co).mean(axis=(1, 3)))

    log(f"time step {float(m.dt):.2f} s, {steps} steps per 10 minutes, {hours} hours incl. {SPINUP_H} h spin-up")
    record(0); wall = time.time()
    for k in range(1, ns):
        for _ in range(steps):
            m.step()
        record(k)
        if k % per_s == 0:
            hk = k // per_s
            if not m.finite():
                raise SystemExit(f"the run became unstable at hour {hk}; try a larger --dx or report it")
            done = time.time() - wall
            log(f"  hour {hk}/{hours} {F['times'][hk]}  fastest site {float(np.hypot(S['u'][k], S['v'][k]).max() if len(sites) else 0):.2f} m/s"
                f"  ({done:.0f} s, about {done / hk * (hours - hk) / 60:.0f} min left)")
    took = time.time() - wall

    # Results
    s0 = min(SPINUP_H, hours - 1) * per_s
    times = F["times"][s0 // per_s:hours + 1]
    site_out = []
    pos = 0
    for k, s in enumerate(sites):
        n = len(win[k])
        sd = np.hypot(S["u"][s0:, pos:pos + n].std(0), S["v"][s0:, pos:pos + n].std(0))
        q = pos + int(sd.argmax()); cells[k] = (0, *flat[q]); pos += n
        u, v, e = S["u"][s0:, q], S["v"][s0:, q], S["eta"][s0:, q]
        sp = np.hypot(u, v) * KN
        axis, share = principal_axis(u, v)
        site_out.append({
            "id": s["id"], "name": s.get("name"), "siteType": s.get("siteType"), "lat": s["lat"], "lon": s["lon"],
            "cell": [cells[k][1], cells[k][2]], "cellDepthM": round(float(h[cells[k][1], cells[k][2]]), 1),
            "axisDeg": round(axis), "axisShare": round(share, 2),
            "peakKn": round(float(sp.max()), 2), "meanKn": round(float(sp.mean()), 2),
            "shareOver1Kn": round(float((sp > 1).mean()), 3), "shareOver1_5Kn": round(float((sp > 1.5).mean()), 3),
            "u": [round(float(x), 3) for x in u], "v": [round(float(x), 3) for x in v], "eta": [round(float(x), 3) for x in e]})
    app = data.channels()
    mouth_out = []
    for k, o in enumerate(mouths):
        rec_k = {**o, "cell": list(mcell[k]), "cellDepthM": round(float(h[mcell[k]]), 1), "cellsAcross": round(o["widthM"] / dx, 1),
                 "u": [round(float(x), 3) for x in M["u"][s0:, k]], "v": [round(float(x), 3) for x in M["v"][s0:, k]]}
        a_ = app.get(o.get("id"))
        if a_:
            rec_k["app"] = {q: a_[q] for q in ("widthM", "widthFrom", "depthM", "depthFrom") if q in a_}
        n_k = int((sec_of == k).sum())
        if n_k:
            wet_m = float(sec_ds[sec_of == k].sum())
            qk = Q[s0:, k]; ak = A[s0:, k]; vin = np.where(ak > 0, qk / np.maximum(ak, 1e-6), 0)
            rec_k.update(sectionCells=n_k, sectionAreaM2=round(float(ak.mean())), sectionWetM=round(wet_m), sectionDepthM=round(float(ak.mean() / wet_m), 1),
                         inMs=[round(float(x), 3) for x in vin], transportM3s=[round(float(x)) for x in qk],
                         inPeakKn=round(float(vin.max() * KN), 2), outPeakKn=round(float(-vin.min() * KN), 2),
                         inShare=round(float((vin > 0).mean()), 3), meanInMs=round(float(vin.mean()), 3))
        mouth_out.append(rec_k)
    dv = np.gradient(vol[s0:], SAMPLE_S)
    res = {
        "tool": "flowsim", "format": 2, "run": key, "atolls": r["atolls"],
        "created": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "device": device_name(), "seconds": round(took), "dxM": dx, "timeStepS": round(float(m.dt), 3),
        "clock": "Maldives local time (UTC+5), as in the app", "from": times[0], "sampleMinutes": SAMPLE_S // 60,
        "samples": len(site_out[0]["u"]) if site_out else 0, "spinupHours": SPINUP_H,
        "units": {"u": "m/s toward east", "v": "m/s toward north", "eta": "m", "axisDeg": "bearing of the main flow axis, 0-180",
                  "inMs": "an opening's section-mean flow along its inwardDeg, m/s, + into the lagoon",
                  "transportM3s": "flow through the opening's section, m3/s, + into the lagoon"},
        "grid": rec, "forcing": F["summary"],
        "physics": {"equations": "2-D depth-averaged nonlinear shallow water", "manningReef": solver.MANNING_REEF,
                    "manning": solver.MANNING, "eddyViscosity": solver.NU, "windDrag": solver.CD_WIND if F["wind"] is not None else None,
                    "boundaries": "Flather with ocean level and current on all four edges, plus a sponge"},
        "sites": site_out, "mouths": mouth_out,
        "lagoon": {"netInflowM3s": [round(float(x)) for x in dv]},
    }
    os.makedirs(out_dir, exist_ok=True)
    stem = f"{key}_{start}_{days}d_{int(dx)}m" + (f"_current{current_scale:g}" if current_scale != 1.0 else "")
    path = os.path.join(out_dir, stem + ".json")  # plain JSON so it can be sent from the phone app as is
    with open(path, "w", encoding="utf-8") as f:
        json.dump(res, f, separators=(",", ":"))
    np.savez_compressed(os.path.join(out_dir, stem + "_maps.npz"), fields=fields[s0 // per_s:], coarsen=co, dx=dx,
                        domain=json.dumps(g.domain), h=h[:cy * co, :cx * co].reshape(cy, co, cx, co).mean(axis=(1, 3)))
    log(f"done in {took / 60:.1f} min: {path}")
    return path
