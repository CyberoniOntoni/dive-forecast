"""Compare the Huvadhoo run with the live app forecast for the four passes, Dec 18 00:00 to Dec 19 23:00 (Maldives time).

Sim current is projected on the app's inward bearing (positive = incoming). "Strong" in the sim is taken as 1 kn
(0.51 m/s) or more, slack under 0.3 kn: a stated assumption, the app's channel bands are on an index, not knots.
Usage: python3 compare.py [tag] [main_dir]
"""
import json, math, os, sys
import numpy as np

ROOT = os.path.dirname(os.path.abspath(__file__))
TAG = sys.argv[1] if len(sys.argv) > 1 else "base"
MAIN = sys.argv[2] if len(sys.argv) > 2 else "/home/claude/ga/main"
SITES = {"kooddoo-kandu": "Kooddoo", "kondey-kandu": "Kondey", "gemanafushi-channel": "Gemanafushi", "dhandhoo-channel": "Dhandhoo"}
KN = 1.943844
r = np.load(os.path.join(ROOT, "out", f"run-{TAG}.npz"))
ids = list(r["site_ids"]); per_h = 6
H0, H1 = 24, 71  # forcing hours: Dec 17 00:00 + k

def turns(sig):
    return [k for k in range(1, len(sig)) if sig[k] != 0 and sig[k - 1] != 0 and sig[k] != sig[k - 1]]

out = {}
for sid, name in SITES.items():
    m = json.load(open(os.path.join(MAIN, f"{sid}.json")))
    hrs = {x["time"]: x for x in m["hours"]}
    b = math.radians(m["inwardBearingDeg"])
    k = ids.index(sid)
    u = r["s_u"][:, k]; v = r["s_v"][:, k]
    along = u * math.sin(b) + v * math.cos(b)  # + incoming
    times = [f"2026-12-{17 + h // 24:02d}T{h % 24:02d}:00" for h in range(H0, H1 + 1)]
    sim = np.array([along[h * per_h] for h in range(H0, H1 + 1)])
    fine = along[H0 * per_h:H1 * per_h + 1]
    sp = np.abs(sim) * KN
    s_dir = "".join("I" if x > 0 else "O" for x in sim)
    s_str = "".join("S" if a >= 1.0 else ("-" if a < 0.3 else "m") for a in sp)
    m_dir = "".join({"incoming": "I", "outgoing": "O"}.get(hrs[t]["direction"], ".") if t in hrs else "?" for t in times)
    m_str = "".join({"strong": "S", "slack": "-", "mild": "m"}.get(hrs[t]["strength"], "?") if t in hrs else "?" for t in times)
    agree = np.mean([a == b for a, b in zip(s_dir, m_dir) if b in "IO"])
    sig = np.sign(fine)
    tt = [times[0][:11] + "" for _ in []]
    sim_turns = [f"{17 + (H0 * per_h + q) // (24 * per_h)}d{((H0 * per_h + q) % (24 * per_h)) / per_h:04.1f}" for q in turns(sig)]
    out[sid] = {"peakKn": float(np.abs(fine).max() * KN), "simStrongH": s_str.count("S"), "mainStrongH": m_str.count("S"),
                "dirAgree": float(agree), "simIn": s_dir.count("I"), "mainIn": m_dir.count("I"),
                "meanAlongKn": float(fine.mean() * KN), "tideAmpKn": float((np.percentile(fine, 95) - np.percentile(fine, 5)) / 2 * KN),
                "cellDepth": None, "simTurns": sim_turns, "series": sim.tolist()}
    print(f"\n{name}: peak {out[sid]['peakKn']:.1f} kn, mean {out[sid]['meanAlongKn']:+.2f} kn (in +), tidal swing ±{out[sid]['tideAmpKn']:.2f} kn,"
          f" strong h sim {out[sid]['simStrongH']} vs app {out[sid]['mainStrongH']}, same way {agree:.0%}")
    print("  sim dir ", s_dir); print("  app dir ", m_dir); print("  sim str ", s_str); print("  app str ", m_str)
    print("  sim turns", " ".join(sim_turns))
a, b = np.array(out["kondey-kandu"]["series"]), np.array(out["gemanafushi-channel"]["series"])
print(f"\nKondey vs Gemanafushi: corr {np.corrcoef(a, b)[0, 1]:.2f}, mean |diff| {np.abs(a - b).mean() * KN:.2f} kn, peaks {np.abs(a).max() * KN:.1f} vs {np.abs(b).max() * KN:.1f} kn")
json.dump(out, open(os.path.join(ROOT, "out", f"compare-{TAG}.json"), "w"), indent=1)
