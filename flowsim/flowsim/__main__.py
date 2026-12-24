"""python -m flowsim <command>

  run ATOLL [--start YYYY-MM-DD] [--days N] [--dx METRES] [--no-wind]
      Simulate one atoll (with its shared-lagoon partner) and write out/<run>_<start>_<days>d_<dx>m.json.
  all [--start ...] [--days N] [--dx METRES]
      Every atoll in turn.
  models [ATOLL ...] [--dx METRES]
      Build the ready atoll models in models/ (already shipped at 100 m; only needed after the data changes).
  bathy [ATOLL ...]
      Read the Rasheed 2021 bathymetry grid (data/sources/rasheed-2021/Surface0_35s.nc, 3 GB) into bathy/<run>.npz
      and grid_sills.json. Only needed where that file is; the results are committed.
  inventory
      Which atolls have which depth data, and the gaps.
  atolls
      List the runs and the atolls in each.
"""
import argparse
import datetime as dt
import os
import sys

from . import data

TOOL = data.TOOL


def main(argv=None):
    p = argparse.ArgumentParser(prog="python -m flowsim", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("run", "all"):
        q = sub.add_parser(name)
        if name == "run":
            q.add_argument("atoll")
        q.add_argument("--start", default=(dt.date.today() + dt.timedelta(days=1)).isoformat(), help="first day kept (two days of spin-up run before it)")
        q.add_argument("--days", type=int, default=2)
        q.add_argument("--current-scale", type=float, default=1.0,
                       help="multiply the ocean drift at the edges (1 = as the feed gives it; 0.5 = half; 0 = tide only)")
        q.add_argument("--dx", type=float, default=100.0, help="cell size in metres (100 is the default; 50 for detail, 200 for a quick look)")
        q.add_argument("--no-wind", action="store_true")
        q.add_argument("--hours", type=int, help=argparse.SUPPRESS)
        q.add_argument("--out", default=os.path.join(TOOL, "out"))
    sub.add_parser("inventory"); sub.add_parser("atolls")
    q = sub.add_parser("bathy"); q.add_argument("atolls", nargs="*")
    q = sub.add_parser("models"); q.add_argument("atolls", nargs="*"); q.add_argument("--dx", type=float, default=100.0)
    a = p.parse_args(argv)
    cache = os.path.join(TOOL, "cache")
    if a.cmd == "atolls":
        for k, r in data.runs().items():
            print(f"{k:40s} {', '.join(r['atolls'])}")
    elif a.cmd == "bathy":
        from .bathy import extract
        extract(a.atolls or None, log=lambda s: print(s, flush=True))
    elif a.cmd == "models":
        from .models import build_all
        build_all(a.dx, os.path.join(cache, "terrain"), a.atolls or None, log=lambda s: print(s, flush=True))
    elif a.cmd == "inventory":
        from .inventory import report
        report()
    else:
        from .run import run
        names = [a.atoll] if a.cmd == "run" else list(data.runs())
        for n in names:
            run(n, a.start, a.days, a.dx, a.out, cache, wind=not a.no_wind, log=lambda s: print(s, flush=True), max_hours=a.hours,
                current_scale=a.current_scale)


if __name__ == "__main__":
    sys.exit(main())
