"""2-D depth-averaged nonlinear shallow-water solver, written once for NumPy (CPU) and CuPy (NVIDIA GPU).

Same physics as the October Male sim (C-grid, forward-backward explicit step, upwind advection, implicit Manning
friction, wetting and drying), plus what a whole-atoll run needs:
  * open boundaries on all four edges: Flather radiation with the ocean's own current (u = u_ocean + c/H (eta - eta_ocean)),
    so the open-ocean drift flows past and through the atoll, not only the tide;
  * a sponge a few km wide that relaxes level and current toward the ocean values, so waves leave cleanly;
  * wind stress (bulk formula) when wind is available;
  * single precision (float32) fields, which halves memory and doubles GPU speed with no visible change at these scales.
"""
import math

import numpy as np

from .xp import xp, to_host

G = 9.81
H_DRY = 0.05
RHO_AIR_OVER_WATER = 1.2 / 1025.0
CD_WIND = 1.3e-3
NU = 5.0  # m2/s horizontal eddy viscosity
MANNING_REEF, MANNING = 0.05, 0.025  # reef-flat value used only when a model has no Manning field
SPONGE_CELLS, SPONGE_TAU_S, CLAMP_CELLS, SPONGE_MIN_DEPTH = 15, 120.0, 3, 20.0
F32 = np.float32


def stable_dt(h, dx, cfl=0.5, divides=600.0):
    c = math.sqrt(G * max(float(np.max(h)), 1.0))
    dt = cfl * dx / c
    n = math.ceil(divides / dt)
    return divides / n


class Model:
    def __init__(self, h, rough, dx, lat0, edge_tables, wind_table=None, tab_dt=600.0):
        """h: still depth (m, land < 0); rough: Manning n per cell (or a reef-flat mask); edge_tables: dict edge -> (eta, u, v) arrays
        [ntab, n_along] on the 600 s table; wind_table: (lat_weights [ny, n], lon_weights [n, nx], wu, wv [ntab, n, n]) or None."""
        ny, nx = h.shape
        self.ny, self.nx, self.dx = ny, nx, F32(dx)
        self.dt = F32(stable_dt(h, dx))
        self.f = F32(2 * 7.2921e-5 * math.sin(math.radians(lat0)))
        self.h = xp.asarray(h, dtype=F32)
        self.land = self.h < 0
        rough = np.asarray(rough)
        n = np.where(rough, MANNING_REEF, MANNING) if rough.dtype == bool else rough
        self.n2 = xp.asarray(n.astype(np.float32) ** 2, dtype=F32)
        self.tab_dt, self.tabs = tab_dt, {k: tuple(xp.asarray(a, dtype=F32) for a in v) for k, v in edge_tables.items()}
        self.ntab = next(iter(edge_tables.values()))[0].shape[0]
        self.wind = None if wind_table is None else tuple(xp.asarray(a, dtype=F32) for a in wind_table)
        # Sponge weights and which edge each cell belongs to.
        I, J = np.mgrid[0:ny, 0:nx]
        dists = np.stack([J, nx - 1 - J, I, ny - 1 - I])
        d = dists.min(0)
        w = np.where(d < CLAMP_CELLS, 1.0, np.clip(1 - (d - CLAMP_CELLS) / SPONGE_CELLS, 0, 1) ** 2 * float(self.dt) / SPONGE_TAU_S)
        sponge = np.where(h > SPONGE_MIN_DEPTH, w, 0.0).astype(F32)
        idx = np.flatnonzero(sponge > 0)
        si, sj = np.unravel_index(idx, (ny, nx)); se = np.argmin(dists, 0).ravel()[idx]
        self.sp_idx, self.sp_w = xp.asarray(idx), xp.asarray(sponge.ravel()[idx])
        # Along-edge position of each sponge cell: its row on the west/east edges, its column on the south/north ones.
        self.sp_sel = [(xp.asarray(np.flatnonzero(se == k)), xp.asarray(si[se == k] if k < 2 else sj[se == k])) for k in range(4)]
        # Faces relaxed toward the ocean current: the west (u) and south (v) face of each sponge cell, not next to land.
        land = h < 0
        uok = (sj > 0) & ~land[si, np.maximum(sj - 1, 0)]
        vok = (si > 0) & ~land[np.maximum(si - 1, 0), sj]
        self.sp_u = (xp.asarray(np.flatnonzero(uok)), xp.asarray(si[uok] * (nx + 1) + sj[uok]))
        self.sp_v = (xp.asarray(np.flatnonzero(vok)), xp.asarray(si[vok] * nx + sj[vok]))
        e0 = self.edges_at(0.0)
        start = float(0.25 * sum(float(e0[k][0].mean()) for k in e0))
        self.eta = xp.maximum(xp.full((ny, nx), start, dtype=F32), -xp.maximum(self.h, 0))
        self.eta[self.land] = 0
        self.u = xp.zeros((ny, nx + 1), F32); self.v = xp.zeros((ny + 1, nx), F32)
        self.t = 0.0

    def edges_at(self, t):
        kf = t / self.tab_dt
        k0 = min(max(int(kf), 0), self.ntab - 2); a = F32(min(max(kf - k0, 0.0), 1.0))
        return {k: tuple(x[k0] * (1 - a) + x[k0 + 1] * a for x in v) for k, v in self.tabs.items()}

    def wind_at(self, t):
        """Wind on the grid: the coarse lattice interpolated in time, then bilinearly in space (two small matmuls)."""
        if self.wind is None:
            return None
        lat_w, lon_w, wu, wv = self.wind  # weights [ny, n], [n, nx]; lattice [ntab, n, n]
        kf = t / self.tab_dt
        k0 = min(max(int(kf), 0), self.ntab - 2); a = F32(min(max(kf - k0, 0.0), 1.0))
        return tuple(lat_w @ (x[k0] * (1 - a) + x[k0 + 1] * a) @ lon_w for x in (wu, wv))

    def step(self):
        h, eta, u, v, dx, dt, f, n2 = self.h, self.eta, self.u, self.v, self.dx, self.dt, self.f, self.n2
        ny, nx = self.ny, self.nx
        E = self.edges_at(self.t); W = self.wind_at(self.t)
        H = h + eta
        un = xp.zeros_like(u); vn = xp.zeros_like(v)

        # x faces j = 1..nx-1
        hl, hr = h[:, :-1], h[:, 1:]; Hl, Hr = H[:, :-1], H[:, 1:]
        grad = (eta[:, 1:] - eta[:, :-1]) / dx
        uu = u[:, 1:-1]
        vb = 0.25 * (v[:-1, :-1] + v[:-1, 1:] + v[1:, :-1] + v[1:, 1:])
        ax = xp.where(uu > 0, uu * (uu - u[:, :-2]), uu * (u[:, 2:] - uu)) / dx
        uS = xp.concatenate([uu[:1], uu[:-1]], 0); uN = xp.concatenate([uu[1:], uu[-1:]], 0)
        ay = xp.where(vb > 0, vb * (uu - uS), vb * (uN - uu)) / dx
        lap = (u[:, :-2] + u[:, 2:] + uS + uN - 4 * uu) / (dx * dx)
        Hf = xp.maximum(0.5 * (Hl + Hr), H_DRY)
        acc = -G * grad - ax - ay + f * vb + NU * lap
        if W is not None:
            wu = 0.5 * (W[0][:, :-1] + W[0][:, 1:]); wv = 0.5 * (W[1][:, :-1] + W[1][:, 1:])
            acc = acc + RHO_AIR_OVER_WATER * CD_WIND * xp.sqrt(wu * wu + wv * wv) * wu / Hf
        us = uu + dt * acc
        sp = xp.sqrt(uu * uu + vb * vb)
        nf = 0.5 * (n2[:, :-1] + n2[:, 1:])
        val = us / (1 + dt * G * nf * sp / Hf ** F32(4 / 3))
        dry = (hl < 0) | (hr < 0) | ((Hl < H_DRY) & (Hr < H_DRY)) | ((grad > 0) & (Hr < H_DRY)) | ((grad < 0) & (Hl < H_DRY))
        un[:, 1:-1] = xp.where(dry, 0, val)

        # y faces i = 1..ny-1
        hs, hn = h[:-1], h[1:]; Hs, Hn = H[:-1], H[1:]
        grad = (eta[1:] - eta[:-1]) / dx
        vv = v[1:-1]
        ub = 0.25 * (u[:-1, :-1] + u[:-1, 1:] + u[1:, :-1] + u[1:, 1:])
        ay = xp.where(vv > 0, vv * (vv - v[:-2]), vv * (v[2:] - vv)) / dx
        vW = xp.concatenate([vv[:, :1], vv[:, :-1]], 1); vE = xp.concatenate([vv[:, 1:], vv[:, -1:]], 1)
        ax = xp.where(ub > 0, ub * (vv - vW), ub * (vE - vv)) / dx
        lap = (v[:-2] + v[2:] + vW + vE - 4 * vv) / (dx * dx)
        Hf = xp.maximum(0.5 * (Hs + Hn), H_DRY)
        acc = -G * grad - ax - ay - f * ub + NU * lap
        if W is not None:
            wu = 0.5 * (W[0][:-1] + W[0][1:]); wv = 0.5 * (W[1][:-1] + W[1][1:])
            acc = acc + RHO_AIR_OVER_WATER * CD_WIND * xp.sqrt(wu * wu + wv * wv) * wv / Hf
        vs = vv + dt * acc
        sp = xp.sqrt(vv * vv + ub * ub)
        nf = 0.5 * (n2[:-1] + n2[1:])
        val = vs / (1 + dt * G * nf * sp / Hf ** F32(4 / 3))
        dry = (hs < 0) | (hn < 0) | ((Hs < H_DRY) & (Hn < H_DRY)) | ((grad > 0) & (Hn < H_DRY)) | ((grad < 0) & (Hs < H_DRY))
        vn[1:-1] = xp.where(dry, 0, val)

        # Open edges: Flather with the ocean current.
        def flather(hc, ec, ext_eta, ext_un, sgn):
            Hc = xp.maximum(hc + ec, H_DRY)
            return xp.where(hc < 0, 0, ext_un + sgn * xp.sqrt(G / Hc) * (ec - ext_eta))
        un[:, 0] = flather(h[:, 0], eta[:, 0], E["w"][0], E["w"][1], -1)
        un[:, -1] = flather(h[:, -1], eta[:, -1], E["e"][0], E["e"][1], 1)
        vn[0] = flather(h[0], eta[0], E["s"][0], E["s"][2], -1)
        vn[-1] = flather(h[-1], eta[-1], E["n"][0], E["n"][2], 1)
        self.u, self.v = un, vn

        # Continuity: upwind depth on each face.
        Hp = xp.where(self.land, 0, xp.maximum(H, 0))
        Hx = xp.concatenate([Hp[:, :1], Hp, Hp[:, -1:]], 1)  # padded so face j has cells j-1 (left) and j (right)
        qx = xp.where(un > 0, un * Hx[:, :-1], un * Hx[:, 1:])
        Hy = xp.concatenate([Hp[:1], Hp, Hp[-1:]], 0)
        qy = xp.where(vn > 0, vn * Hy[:-1], vn * Hy[1:])
        e = eta - dt / dx * (qx[:, 1:] - qx[:, :-1] + qy[1:] - qy[:-1])
        e = xp.maximum(e, -h)
        e = xp.where(self.land, 0, e)

        # Sponge toward the ocean level and current, on the sponge cells only.
        te, tu, tv = self._targets(E)
        w = self.sp_w
        ef = e.ravel()
        ef[self.sp_idx] += w * (te - ef[self.sp_idx])
        k, f_ = self.sp_u; uf = self.u.ravel(); uf[f_] += w[k] * (tu[k] - uf[f_])
        k, f_ = self.sp_v; vf = self.v.ravel(); vf[f_] += w[k] * (tv[k] - vf[f_])
        self.eta = e
        self.t += float(dt)

    def _targets(self, E):
        n = self.sp_idx.size
        out = [xp.empty(n, F32) for _ in range(3)]
        for k, name in enumerate("wesn"):
            sel, along = self.sp_sel[k]
            for q in range(3):
                out[q][sel] = E[name][q][along]
        return out

    def centred(self):
        return 0.5 * (self.u[:, :-1] + self.u[:, 1:]), 0.5 * (self.v[:-1] + self.v[1:])

    def finite(self):
        return bool(to_host(xp.isfinite(self.eta).all()))
