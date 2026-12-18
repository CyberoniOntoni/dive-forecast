# Copernicus currents test (experiment branch, not for main)

`fixtures-drift-only/`: the benchmark fixtures with the tidal current taken out of `ocean_current_*`. The tide is a
harmonic fit (19 constituents) of Open-Meteo's SMOC current at each fixture's cell, fitted on 1 Jan to 14 Sep 2026 and
applied to the fixtures' hours (22 Sep to 1 Oct), so it is out of sample. That is the drift Copernicus's own split
(uo/vo + Stokes) would hand the through-flow. `.github/workflows/copernicus-test.yml` replays both.
