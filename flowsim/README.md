# flowsim: whole-atoll tidal flow simulation for 50Bar

Simulates how water fills and leaves each Maldives atoll: the whole lagoon, every rim opening, inner islands, faros and
lagoon reefs, and the open sea round it, driven by the tide and the open-ocean current. It writes one results file per
atoll that the forecast can be checked against. Research tool: nothing here changes the live forecast.

## Setup (Windows 11, once)

1. Install Python 3.11 or newer from python.org (tick "Add python.exe to PATH").
2. In this `flowsim` folder, double-click `setup.bat` (or run it in a terminal). It makes a private `.venv`, installs
   NumPy and Pillow, and CuPy with its CUDA libraries if it finds an NVIDIA GPU (no CUDA Toolkit needed). At the end
   it prints which device it will use. Your RTX 4070 should show by name. If it says CPU, the reason is printed beside
   it: usually Python older than 3.11 or an old NVIDIA driver. Fix that and run setup again. On the CPU a run takes many
   hours instead of minutes.

## Run

```
run.bat gaafu-alif
```

That simulates Gaafu Alifu with Gaafu Dhaalu (one lagoon) for two days from tomorrow at 100 m cells, after two days of
spin-up. The first run downloads map tiles and ocean data (a few minutes) and caches them. Options:

```
run.bat gaafu-alif --start 2026-12-18 --days 2 --dx 50
run.bat all --dx 100
run.bat inventory
```

`--dx` is the cell size: 200 m for a quick look, 100 m for normal use, 50 m to resolve narrow passes (4 times the
cells and twice the steps, so about 8 times longer). Results go to `out\<run>_<start>_<days>d_<dx>m.json`; send
that file back to Claude. A `_maps.npz` beside it holds hourly maps of the whole domain at 200 m.

## What it uses

Every hydrographic dataset in this repo. Each model's record (inside the results file and `models\index.json`) lists
what it took from each one.

* Land and inner islands: OSM island outlines (`data/islands.json`) plus terrain tiles (downloaded once).
* Reefs: Allen Coral Atlas zones (`public/overlays/reef-zones`, each zone a typical depth), the rim reefs including
  the hand-traced ones (`data/rim-reefs.json`), and mapped shoals (`data/shoals.json`, reef shoals as reef flat,
  shallow shoals at 3 m).
* Bathymetry: the Rasheed et al. (2021) 10 m Maldives grid (doi:10.1029/2020EA001207: satellite depths to about 20 m,
  chart soundings from 20 to 200 m, GEBCO deeper), read once into `bathy/<run>.npz` (about 50 m) and
  `grid_sills.json` by `run.bat bathy` where the 3 GB `data/sources/rasheed-2021/Surface0_35s.nc` is; both are
  committed for all 22 atoll runs (17 MB), so your PC doesn't need the big file. Where it is 20 m or deeper it is the floor of the open sea, the
  lagoon and the rim. Shallower readings come from satellite depths, which stop short of floors deeper than about
  15 to 20 m, so they aren't used for the floor.
* Atoll outlines and lagoon floor elsewhere: `data/rims.json`, terrain tiles (GEBCO class), held at least the lagoon
  depth in `channel_depths.json` or `data/sites.json`.
* Rim openings (`data/openings.json`): sill depth from your depths first (`channel_depths.json`, then the depths you gave that
  `data/sites.json` keeps as a pass's dive max with no source link, such as Vodamula, Mobula and Viligili), then a published
  section (on the site, or the channel table in `data/sites.json`), a least depth from the old NGA Pub. 173 sailing
  directions (`pub173.json`: 39 passes tied by hand to a gap, the passes it couldn't place listed with why), the
  bathymetry grid's sill where it is 20 m or deeper (the deepest way across the rim within the gap, `grid_sills.json`;
  capped at 60 m: checked against 19 known depths it reads a median 9 m deep, worst in wide gaps),
  a satellite crossing rated ok, a depth looked up
  on the web (`looked_up.json`, with its source), a pass's dive max depth, the grid's sill when it is under 10 m (a
  reef-top gap the satellite sees clearly), else 30 m. Grid sills between 10 and 20 m are left out: that is where the
  satellite depths stop, and your Kondey, Dhandhoo, Gemanafushi and Kooddoo read 14 to 17 m on the grid against your
  27 to 33 m. Channels drive the flow and
  dive-site pins never add an opening: a channel pin that no opening lists only lends the open water round it your
  depth for it, where you gave one (never cutting reef). The 30 m you gave outer walls is display only here too. Where the chart's least depth and another measured depth for the same pass differ (Kooddoo
  24 m and 33 m, Embudu 20 m and 30 m, Addu's Maa Kandu 12.2 m and a 20 m dive), both are kept: the shallower is the
  crest where the fairway crosses the rim, the floor drops to the deeper one along the channel over half the
  opening's width, and rises back to the crest depth at the gap's edges.
* Every dive site (`data/sites.json`) is a depth point: thilas and giris rise to their top depth (dive top, then
  looked up, then 10 m for a thila and 3 m for a giri), walls and corners reach their dive max depth.
* Open sea: outer slope model, then the GEBCO 2026 seaward profiles (`data/seaward-floor.json`) where they exist.
* Bed roughness: Allen Coral Atlas bottom types (`public/overlays/bottom-types`), a Manning value per type.
* Tide: the app's own gauge-fitted harmonic tide (`data/tide-constants.json`), ported line for line from
  `lib/tide.ts`. On top of it, the slow sea level and the ocean current along all four edges from Open-Meteo's marine
  API (Meteo-France SMOC, the feed the app uses). Wind from Open-Meteo's forecast API when reachable.
  That current is the feed's surface drift, applied to the whole water column, so it may push harder than the real
  depth-mean flow. `--current-scale 0.5` halves it and `--current-scale 0` leaves the tide (and wind) alone; the
  results file name then ends in `_current0.5` or `_current0`. Rerunning the same days with these shows how much of
  each channel's flow is the push and how much the tide.

`run.bat inventory` lists which atolls still rest on defaults. Add a depth to `channel_depths.json` and the next
run uses it: a run rebuilds the ready model when the depth tables or the build code have changed since it was made
(that downloads the map tiles once).

## Solver, and why

2-D depth-averaged nonlinear shallow-water equations on a uniform grid over the whole atoll and 13 km of sea round it:
C-grid, explicit forward-backward stepping, upwind advection, Manning friction (rougher on reef flats), Coriolis,
wetting and drying, Flather open boundaries carrying the ocean's level and current, and a sponge. It is the same
physics as the October Male test, vectorised so one code runs on the GPU (CuPy) or the CPU (NumPy), in single
precision.

Why this and not a big package (Delft3D, MIKE, ROMS, ADCIRC): the flow through atoll passes is mostly a barotropic
tide and drift problem, which a depth-averaged model captures; the big packages need Linux builds, mesh tools and days
of setup, and the uncertainty here is the sill and lagoon depths, not the solver. A uniform grid over the whole atoll
(instead of nesting) keeps every lagoon reef and inner island in the same model. Check a result by running at 200 m
and 100 m: if the pass speeds barely change, the coarser grid is enough.

## Results file

`.json`, format 2: run, atolls, device, cell size, time step, clock (Maldives local time, as in the app), the
forcing summary, every input assumption (each lagoon's depth and source, each rim opening's sill and source), then
for every dive site 10-minute east and north current and level after spin-up, its main flow axis and summary
(peak, mean, share of time over 1 and 1.5 kn), current at each rim opening, and the lagoon's net inflow in m3/s.
Each rim opening is one of the app's channels: it carries the app's channel `id` (`gap:<way>:<lat>,<lon>`, as in
`data/channels.json`), its `inwardDeg` (the same bearing the app forecasts it on), the app's width and depth for it
(`app`), and the flow through its section: `inMs` (section-mean speed along `inwardDeg`, + into the lagoon) and
`transportM3s` every 10 minutes, with `inPeakKn`, `outPeakKn` and `inShare`. That is what each channel's forecast is
tuned against. Gaps a reef flat bridges are not channels in the app and get no sill here either.
