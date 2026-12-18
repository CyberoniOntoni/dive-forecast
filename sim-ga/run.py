"""Run the Huvadhoo simulation (swe.c) over the forcing window and keep site series and hourly fields.

Usage: python3 run.py [hours]. Writes out/run.npz: 10-minute u, v, eta at every Huvadhoo dive site (nearest cell at
least 3 m deep within 3 cells of the pin), hourly fields (float16) and the mean current after spin-up.
"""
import ctypes, json, math, os, sys, time
import numpy as np
from domain import ATOLLS, SPINUP_H
from grid import cell_of, lonlat_of

ROOT = os.path.dirname(os.path.abspath(__file__)); REPO = os.path.dirname(ROOT); OUT = os.path.join(ROOT, "out")
DT = float(os.environ.get("SIM_DT", 2.0))  # c = sqrt(9.81 * 250) = 50 m/s on 200 m cells
NU = 5.0
MANNING_REEF, MANNING = 0.035, 0.025
SPONGE_CELLS, SPONGE_TAU_S, CLAMP_CELLS, SPONGE_MIN_DEPTH = 15, 120.0, 3, 20.0
SAMPLE_S = 600
TAB_DT = 600.0
TAG = os.environ.get("SIM_TAG", "base")

lib = ctypes.CDLL(os.path.join(ROOT, "swe.so"))
P = ctypes.POINTER(ctypes.c_double); PI = ctypes.POINTER(ctypes.c_int)
lib.run_steps.restype = ctypes.c_double
lib.run_steps.argtypes = [ctypes.c_int, ctypes.c_int, P, P, P, P, P, P, PI, P, P, ctypes.c_double, ctypes.c_int,
                          ctypes.c_double, ctypes.c_double, ctypes.c_double, ctypes.c_double, ctypes.c_double,
                          ctypes.c_double, ctypes.c_int, P, P, P, P, P, P, P, P]
ptr = lambda a: a.ctypes.data_as(PI if a.dtype == np.int32 else P)


def catmull(th, y, tq):
    """Cubic (Catmull-Rom) interpolation in time of hourly rows y (times, n) at tq."""
    k = np.clip(np.floor(tq / 3600).astype(int), 0, len(th) - 2)
    s = (tq - th[k]) / 3600
    y0 = y[np.maximum(k - 1, 0)]; y1 = y[k]; y2 = y[k + 1]; y3 = y[np.minimum(k + 2, len(th) - 1)]
    s = s[:, None]
    return 0.5 * ((2 * y1) + (-y0 + y2) * s + (2 * y0 - 5 * y1 + 4 * y2 - y3) * s**2 + (-y0 + 3 * y1 - 3 * y2 + y3) * s**3)


def sites_in_domain():
    data = json.load(open(os.path.join(REPO, "data", "sites.json")))
    return [s for s in data["sites"] if s["atollId"] in ATOLLS]


def site_cells(h, sites):
    ny, nx = h.shape; out = []
    for s in sites:
        fi, fj = cell_of(s["lat"], s["lon"]); best = None
        for di in range(-3, 4):
            for dj in range(-3, 4):
                i, j = int(round(fi)) + di, int(round(fj)) + dj
                if 0 <= i < ny and 0 <= j < nx and h[i, j] >= 3.0:
                    d = math.hypot(i - fi, j - fj)
                    if best is None or d < best[0]: best = (d, i, j)
        out.append(best or (0.0, int(round(fi)), int(round(fj))))
    return out


def main(hours):
    g = np.load(os.path.join(OUT, "grid.npz"))
    h = np.ascontiguousarray(g["h"], dtype=np.float64); zone = g["zone"]; dx = float(g["dx"])
    classes = list(g["classes"]); ny, nx = h.shape
    reef = [classes.index(n) for n in ("Reef Crest", "Outer Reef Flat", "Inner Reef Flat")]
    n2 = np.ascontiguousarray(np.where(np.isin(zone, reef), MANNING_REEF**2, MANNING**2), dtype=np.float64)
    f = 2 * 7.2921e-5 * math.sin(math.radians(0.55))

    F = json.load(open(os.path.join(OUT, "forcing.json"))); fh = F["hours"]
    th = np.arange(len(fh)) * 3600.0; tq = np.arange(0, th[-1] + 1, TAB_DT)
    row_lat = np.array([lonlat_of(i, 0)[1] for i in range(ny)]); col_lon = np.array([lonlat_of(0, j)[0] for j in range(nx)])

    def tab(key, along, pts):
        at = catmull(th, np.array([x[key] for x in fh]), tq)
        return np.ascontiguousarray([np.interp(along, pts, r) for r in at], dtype=np.float64)
    tw, te = tab("eta_w", row_lat, F["lats"]), tab("eta_e", row_lat, F["lats"])
    ts, tn = tab("eta_s", col_lon, F["lons"]), tab("eta_n", col_lon, F["lons"])

    I = np.arange(ny)[:, None] + 0 * np.arange(nx)[None]; J = 0 * np.arange(ny)[:, None] + np.arange(nx)[None]
    dists = np.stack([J, nx - 1 - J, I, ny - 1 - I]); edge = np.ascontiguousarray(np.argmin(dists, 0), dtype=np.int32)
    d = dists.min(0)
    w = np.where(d < CLAMP_CELLS, SPONGE_TAU_S / DT, np.clip(1 - (d - CLAMP_CELLS) / SPONGE_CELLS, 0, 1) ** 2)
    sponge = np.ascontiguousarray(np.where(h > SPONGE_MIN_DEPTH, w, 0.0))

    sites = sites_in_domain(); cells = site_cells(h, sites)
    ci = np.array([c[1] for c in cells]); cj = np.array([c[2] for c in cells])
    eta = np.maximum(np.full((ny, nx), 0.25 * (tw[0].mean() + te[0].mean() + ts[0].mean() + tn[0].mean())), -np.maximum(h, 0))
    eta[h < 0] = 0; eta = np.ascontiguousarray(eta)
    u = np.zeros((ny, nx + 1)); v = np.zeros((ny + 1, nx)); un = np.zeros_like(u); vn = np.zeros_like(v)
    bw, be, bs, bn = np.zeros(ny), np.zeros(ny), np.zeros(nx), np.zeros(nx)
    per_h = int(3600 / SAMPLE_S); ns = hours * per_h + 1; steps = int(round(SAMPLE_S / DT))
    s_eta = np.zeros((ns, len(sites)), np.float32); s_u = np.zeros_like(s_eta); s_v = np.zeros_like(s_eta)
    f_eta = np.zeros((hours + 1, ny, nx), np.float16); f_u = np.zeros_like(f_eta); f_v = np.zeros_like(f_eta)
    mu = np.zeros((ny, nx)); mv = np.zeros((ny, nx)); mn = 0

    def centred():
        return 0.5 * (u[:, :-1] + u[:, 1:]), 0.5 * (v[:-1] + v[1:])

    def record(k):
        nonlocal mn
        uc, vc = centred()
        s_eta[k] = eta[ci, cj]; s_u[k] = uc[ci, cj]; s_v[k] = vc[ci, cj]
        if k % per_h == 0:
            hk = k // per_h
            f_eta[hk] = eta; f_u[hk] = uc; f_v[hk] = vc
            if hk > SPINUP_H:
                mu[:] += uc; mv[:] += vc; mn += 1
    record(0); t = 0.0; wall = time.time()
    for k in range(1, ns):
        t = lib.run_steps(ny, nx, ptr(eta), ptr(u), ptr(v), ptr(h), ptr(n2), ptr(sponge), ptr(edge), ptr(un), ptr(vn),
                          t, steps, DT, dx, f, NU, DT / SPONGE_TAU_S, TAB_DT, len(tq), ptr(tw), ptr(te), ptr(ts), ptr(tn),
                          ptr(bw), ptr(be), ptr(bs), ptr(bn))
        record(k)
        if k % per_h == 0:
            if not np.isfinite(eta).all(): raise SystemExit(f"blew up at hour {k // per_h}")
            uc, vc = centred()
            print(f"hour {k // per_h}/{hours} {fh[k // per_h]['time']} max speed {np.hypot(uc, vc).max():.2f} m/s ({time.time() - wall:.0f} s)",
                  file=sys.stderr, flush=True)
    np.savez_compressed(os.path.join(OUT, f"run-{TAG}.npz"), start=F["start"], sample_s=SAMPLE_S,
                        site_ids=np.array([s["id"] for s in sites]), site_cells=np.array(cells),
                        s_eta=s_eta, s_u=s_u, s_v=s_v, f_eta=f_eta, f_u=f_u, f_v=f_v,
                        mean_u=(mu / max(mn, 1)).astype(np.float32), mean_v=(mv / max(mn, 1)).astype(np.float32))
    print(f"{hours} h in {time.time() - wall:.0f} s, {len(sites)} sites")


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 77)
