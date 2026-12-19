"""What each atoll's run is built from, and where it falls back on a default."""
from collections import Counter

from . import data


def rows():
    cat = data.catalog(); cfg = data.config()
    by_id = {s["id"]: s for s in cat["sites"]}
    ops = data.openings()
    out = []
    for key, r in data.runs().items():
        atolls = set(r["atolls"])
        mine = [o for o in ops if atolls & set(o["atollIds"])]
        src = Counter(data.sill_for(o["sites"], by_id, cfg, o)[1].split(" (")[0] for o in mine)
        named = [o for o in mine if o["sites"]]
        lag = [data.lagoon_depth(a, cat, cfg) for a in r["atolls"]]
        sites = [s for s in cat["sites"] if s["atollId"] in atolls]
        out.append({"run": key, "sites": len(sites),
                    "passes": sum(s.get("siteType") in ("pass", "channel-thila", "corner") for s in sites),
                    "openings": len(mine), "openingsWithSites": len(named), "sills": dict(src),
                    "lagoonM": max(x[0] for x in lag), "lagoonSource": max(lag)[1]})
    return out


def report():
    rs = rows()
    print(f"{'run':38s} sites passes openings  your  pub chart grid  sat  dive  default  lagoon")
    for x in rs:
        s = x["sills"]
        print(f"{x['run']:38s} {x['sites']:5d} {x['passes']:6d} {x['openings']:8d} {s.get('owner', 0):5d} {s.get('published section', 0):4d}"
              f" {s.get('chart Pub. 173', 0):5d} {s.get('bathymetry grid', 0):4d}"
              f" {s.get('satellite grid crossing', 0):4d} {s.get('dive max depth', 0):5d} {s.get('default', 0):8d}  {x['lagoonM']:.0f} m ({x['lagoonSource'][:40]})")
    tot = Counter()
    for x in rs:
        tot.update(x["sills"])
    print(f"\nrim openings by sill source: {dict(tot)}")
    print("Openings on the default sill and lagoons on the default depth are the gaps: a measured depth for any of them"
          " goes in channel_depths.json and is used on the next run.")
