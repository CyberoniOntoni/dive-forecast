"""The app's own tide (lib/tide.ts), in Python: harmonic constants fitted to the Male, Gan and Hanimaadhoo gauges
(data/tide-constants.json), carried across the chain by the ocean model's tidal shape, with nodal corrections.
A line-for-line port, so the simulation's boundary tide is the tide the forecast uses, not the feed's (which runs
30 to 40 minutes early)."""
import datetime as dt
import math

import numpy as np

from . import data

DEFS = [  # name, Doodson numbers, offset (deg), nodal kind
    ("Sa", (0, 0, 1, 0, 0, 0), 0, "none"), ("Ssa", (0, 0, 2, 0, 0, 0), 0, "none"), ("Mm", (0, 1, 0, -1, 0, 0), 0, "Mm"),
    ("MSf", (0, 2, -2, 0, 0, 0), 0, "MSf"), ("Mf", (0, 2, 0, 0, 0, 0), 0, "Mf"), ("Q1", (1, -2, 0, 1, 0, 0), -90, "O1"),
    ("rho1", (1, -2, 2, -1, 0, 0), -90, "O1"), ("O1", (1, -1, 0, 0, 0, 0), -90, "O1"), ("M1", (1, 0, 0, 0, 0, 0), 90, "M1"),
    ("P1", (1, 1, -2, 0, 0, 0), -90, "none"), ("S1", (1, 1, -1, 0, 0, 0), 180, "none"), ("K1", (1, 1, 0, 0, 0, 0), 90, "K1"),
    ("J1", (1, 2, 0, -1, 0, 0), 90, "J1"), ("OO1", (1, 3, 0, 0, 0, 0), 90, "OO1"), ("2N2", (2, -2, 0, 2, 0, 0), 0, "M2"),
    ("mu2", (2, -2, 2, 0, 0, 0), 0, "M2"), ("N2", (2, -1, 0, 1, 0, 0), 0, "M2"), ("nu2", (2, -1, 2, -1, 0, 0), 0, "M2"),
    ("M2", (2, 0, 0, 0, 0, 0), 0, "M2"), ("lambda2", (2, 1, -2, 1, 0, 0), 180, "M2"), ("L2", (2, 1, 0, -1, 0, 0), 180, "L2"),
    ("T2", (2, 2, -3, 0, 0, 1), 0, "none"), ("S2", (2, 2, -2, 0, 0, 0), 0, "none"), ("K2", (2, 2, 0, 0, 0, 0), 0, "K2"),
    ("M3", (3, 0, 0, 0, 0, 0), 180, "M3"), ("MK3", (3, 1, 0, 0, 0, 0), 90, "MK3"), ("MN4", (4, -1, 0, 1, 0, 0), 0, "M4"),
    ("M4", (4, 0, 0, 0, 0, 0), 0, "M4"), ("MS4", (4, 2, -2, 0, 0, 0), 0, "M2"), ("S4", (4, 4, -4, 0, 0, 0), 0, "none"),
    ("M6", (6, 0, 0, 0, 0, 0), 0, "M6"),
]
BY = {d[0]: d for d in DEFS}
LONG = {"Sa", "Ssa", "Mm", "MSf", "Mf"}
DEG = math.pi / 180
J2000 = dt.datetime(2000, 1, 1, 12, tzinfo=dt.timezone.utc)


def astronomy(hours):
    """hours since J2000 (array) -> args [6, n], node, perigee (deg)."""
    T = hours / (24 * 36525)
    s = 218.3164477 + 481267.88123421 * T
    h = 280.4664567 + 36000.7698278 * T
    p = 83.3532465 + 4069.0137287 * T
    N = 125.0445479 - 1934.1362891 * T
    p1 = 282.9373481 + 1.7195366 * T
    tau = 15 * hours + h - s
    return np.array([tau, s, h, p, -N, p1]), N, p


def speed(name):
    a = astronomy(np.array([0.0, 1.0]))[0]
    d = BY[name]
    return float(np.dot(d[1], a[:, 1]) - np.dot(d[1], a[:, 0]))


def nodal(kind, N, p):
    n, p = N * DEG, p * DEG
    c1, c2, c3, s1, s2, s3 = np.cos(n), np.cos(2 * n), np.cos(3 * n), np.sin(n), np.sin(2 * n), np.sin(3 * n)
    m2 = (1.0004 - 0.0373 * c1 + 0.0002 * c2, -2.14 * s1)
    k1 = (1.006 + 0.115 * c1 - 0.0088 * c2 + 0.0006 * c3, -8.86 * s1 + 0.68 * s2 - 0.07 * s3)
    polar = lambda c, s: (np.hypot(c, s), np.arctan2(s, c) / DEG)
    return {
        "none": lambda: (np.ones_like(n), np.zeros_like(n)), "M2": lambda: m2, "K1": lambda: k1,
        "K2": lambda: (1.0241 + 0.2863 * c1 + 0.0083 * c2 - 0.0015 * c3, -17.74 * s1 + 0.68 * s2 - 0.04 * s3),
        "O1": lambda: (1.0089 + 0.1871 * c1 - 0.0147 * c2 + 0.0014 * c3, 10.8 * s1 - 1.34 * s2 + 0.19 * s3),
        "J1": lambda: (1.0129 + 0.1676 * c1 - 0.017 * c2 + 0.0016 * c3, -12.94 * s1 + 1.34 * s2 - 0.19 * s3),
        "OO1": lambda: (1.1027 + 0.6504 * c1 + 0.0317 * c2 - 0.0014 * c3, -36.68 * s1 + 4.02 * s2 - 0.57 * s3),
        "Mm": lambda: (1.0 - 0.13 * c1 + 0.0013 * c2, np.zeros_like(n)),
        "Mf": lambda: (1.0429 + 0.4135 * c1 - 0.004 * c2, -23.74 * s1 + 2.68 * s2 - 0.38 * s3),
        "M4": lambda: (m2[0] ** 2, 2 * m2[1]), "M3": lambda: (m2[0] ** 1.5, 1.5 * m2[1]),
        "MK3": lambda: (m2[0] * k1[0], m2[1] + k1[1]), "M6": lambda: (m2[0] ** 3, 3 * m2[1]), "MSf": lambda: (m2[0], -m2[1]),
        "M1": lambda: polar(2 * np.cos(p) + 0.4 * np.cos(p - n), np.sin(p) + 0.2 * np.sin(p - n)),
        "L2": lambda: polar(1 - 0.2505 * np.cos(2 * p) - 0.1102 * np.cos(2 * p - n) - 0.0156 * np.cos(2 * p - 2 * n) - 0.037 * c1,
                            -0.2505 * np.sin(2 * p) - 0.1102 * np.sin(2 * p - n) - 0.0156 * np.sin(2 * p - 2 * n) - 0.037 * s1),
    }[kind]()


def predict(names, amp, pha, utc):
    """Tide (m about the mean) at UTC datetimes: sum f A cos(V + u - g)."""
    hours = np.array([(t - J2000).total_seconds() / 3600 for t in utc])
    args, N, p = astronomy(hours)
    out = np.zeros(len(hours))
    for name, A, g in zip(names, amp, pha):
        d = BY[name]
        f, u = nodal(d[3], N, p)
        V = np.tensordot(d[1], args, 1) + d[2]
        out += f * A * np.cos((V + u - g) * DEG)
    return out


class Table:
    def __init__(self):
        t = data.load("data/tide-constants.json")
        self.t = t
        g = t["grid"]
        self.lats, self.lons = np.array(g["lats"]), np.array(g["lons"])
        self.refs = g["refs"]
        self.cgrid = np.array(g["amplitudeM"]) * np.exp(1j * np.radians(np.array(g["phaseDeg"])))  # [ref, lat, lon]
        self.names = [n for n in t["constituents"] if n not in LONG]
        self.cols = [t["constituents"].index(n) for n in self.names]
        self.refidx = []
        for n in self.names:
            r = self.ref_of(n)
            self.refidx.append(self.refs.index(r) if r is not None and r in self.refs else -1)
        self.gauges = sorted(t["gauges"], key=lambda x: x["lat"])

    @staticmethod
    def ref_of(name):
        if name in ("M3", "MK3", "M6"):
            return None
        s = speed(name)
        if s > 50: return "M4"
        if s > 25: return "S2" if name in ("S2", "K2", "T2") else "M2"
        if s > 10: return "K1" if s > 14.5 else "O1"
        return None

    def grid_value(self, lat, lon):
        def cell(v, ax):
            if len(ax) == 1: return 0, 0.0
            v = min(max(v, ax[0]), ax[-1]); i = 0
            while i < len(ax) - 2 and v > ax[i + 1]: i += 1
            return i, (v - ax[i]) / (ax[i + 1] - ax[i])
        i, u = cell(lat, self.lats); k, w = cell(lon, self.lons)
        I1, K1 = min(i + 1, len(self.lats) - 1), min(k + 1, len(self.lons) - 1)
        c = self.cgrid
        return (1 - u) * ((1 - w) * c[:, i, k] + w * c[:, i, K1]) + u * ((1 - w) * c[:, I1, k] + w * c[:, I1, K1])

    def constants_at(self, lat, lon):
        gs = self.gauges
        if len(gs) == 1 or lat <= gs[0]["lat"]: wts = [(gs[0], 1.0)]
        elif lat >= gs[-1]["lat"]: wts = [(gs[-1], 1.0)]
        else:
            i = 0
            while lat > gs[i + 1]["lat"]: i += 1
            sh = (lat - gs[i]["lat"]) / (gs[i + 1]["lat"] - gs[i]["lat"])
            wts = [(gs[i], 1 - sh), (gs[i + 1], sh)]
        here = self.grid_value(lat, lon)
        sums = np.zeros(len(self.names), complex)
        for gauge, w in wts:
            there = self.grid_value(gauge["lat"], gauge["lon"])
            for q, (col, ref) in enumerate(zip(self.cols, self.refidx)):
                v = gauge["amplitudeM"][col] * np.exp(1j * math.radians(gauge["phaseDeg"][col]))
                if ref >= 0: v = v * here[ref] / there[ref]
                sums[q] += w * v
        return self.names, np.abs(sums), np.degrees(np.angle(sums)) % 360

    def tide(self, lat, lon, utc):
        """The short-period tide less its 25-hour mean (as the app's tideResiduals), at hourly UTC datetimes."""
        names, amp, pha = self.constants_at(lat, lon)
        ext = [utc[0] - dt.timedelta(hours=12 - k) for k in range(12)] + list(utc) + [utc[-1] + dt.timedelta(hours=k + 1) for k in range(12)]
        lev = predict(names, amp, pha, ext)
        mean = np.convolve(lev, np.ones(25) / 25, mode="valid")
        return lev[12:-12] - mean
