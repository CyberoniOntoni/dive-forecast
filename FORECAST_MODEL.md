# Forecast model

How the current forecast works today: model version `tide+throughflow+head+alongreef+lagoon+strait/29`. This is the reference for what the code does. `HYDRODYNAMICS_PLAN.md` holds the reasoning, the calibration runs and the history behind each choice (§4.5–4.10), and `ROADMAP.md` holds what is planned.

Nothing here is fitted to real dive observations yet. The constants were set from the ocean model's own data and the owner's experience of how Maldivian channels run. Diver reports are saved with the prediction they were made against so they can correct it later (see "Reports and scoring").

## The data

For every point it needs, the app fetches hourly **sea level** and **ocean current** from the Open-Meteo marine API (`lib/marine.ts`). The current is Mercator SMOC: ocean model drift, Stokes drift and the FES2014 tide, on a grid of about 8 km.

- **Window:** one past day and seven forecast days. The last 12 hours have no 25-hour mean, so the slider shows about six and a half days ahead.
- **Cache:** `data/marine-cache/`, one file per point, keyed by coordinates (on Cloudflare: the same names under `marine-cache/` in the R2 bucket, plus an in-memory copy per isolate; `CLOUDFLARE.md`). A cached series is served at once. If it is older than 6 hours, a refresh runs in the background. A failed fetch keeps the old series, and the page shows its age. At most 4 requests run at once (on Cloudflare, 4 per request), and the map never waits for a point it has not fetched yet (`{ wait: false }`). Such a site shows as unavailable until its own point arrives; once a fetch for it has really failed, it falls back to the atoll's ocean point as when the page waits. A ring or set of lagoon openings with points still waiting is not kept, so the next load picks them up.
- **Where a site samples:** seaward of the pin, opposite its inward bearing (`seawardPoint`). The usual distance is 3 km. GEBCO 2026 (`data/seaward-floor.json`) checks the cell under that point. Open water is an elevation of −50 m or deeper. A shallower cell, including land, steps out to the first open cell at 6, 9, 12, or 15 km. If none of those is open, the sample stays at 3 km. The 15-arc-second grid is not a channel cross-section. Its type-identifier value is stored so a gravity-predicted cell is not later treated as a sounding. Ring points stay at 3 km outside the outline. The 8 km ocean grid cannot see a channel, so the point has to be in open water outside it.
- **Ring points:** for each atoll, 12 points spaced evenly round its outline (`data/rims.json`, from OpenStreetMap), each 3 km outside it (`lib/atoll-ring.ts`). Their mean level stands for the lagoon level. Their series can cover different hours (one fetched on another Maldives date, or kept from an older fetch after a failed one); at an hour with points missing, the mean of all of them is predicted from the points present, by least squares over the hours where every point has data (since model 27). With fewer than 48 such hours, a fit that fails, or weights whose absolute values sum past 3 (real rings sum to 1.0 to 1.2), that hour is still the plain mean of the points present. A plain mean of whichever points an hour has stepped by up to 3.7 cm where the set changed, 0.15 m/h of head at τ 0.25 h; the prediction holds to under 0.5 cm (all 20 atolls, 23 Nov 2026, 1 to 3 neighbouring points missing). A point with no series, or under 48 hours of one (a partial response), is left out.

**Residual sea level** is the level less its 25-hour mean (`residualLevels`). The mean removes the daily average and the slow non-tidal changes, and leaves the tide. A **slope** is the change in residual from the hour before to this one, in metres per hour.

**Timing against tide gauges (model 21).** Open-Meteo's sea level runs about half an hour ahead of the real tide. Against the UHSLC tide gauges at Malé (station 108), Gan (109) and Hanimaadhoo (117), August to September 2026, its levels match the gauges 30 to 40 minutes later, at the same size (gauge ÷ model 0.97 to 1.02). So the change from the hour before to this one is the real slope centred on this hour. Up to model 20 the slope was the change over the next hour, and the forecast ran about an hour early: its slope at hour t matched the gauges' slope at t + 1 (r 0.99, the same direction in 99 % of moving hours) and only loosely at t (r 0.86, 86 to 88 %). Model 21 matches the gauges at the same hour (r 0.99 to 1.00, 99 to 100 %). The head across the atoll is moved the same half hour (the mean of this hour's and the last hour's level difference). The ocean current is not shifted: no gauge measures it, so walls along the reef keep the feed's hours.

**Drift** is the 25-hour vector mean of the current, which removes the tidal stream. At the series ends the window slides inward so it always covers a full tidal cycle. An hour with too few current samples takes the drift of the nearest hour that has one. Only a series with no current at all falls back to the monsoon climatology (`lib/seasonal.ts`), scaled by 0.4 to the measured drift (`SEASONAL_DRIFT_SCALE`).

## Which model a site gets

Every site has a type (`lib/site-type.ts`, `ADDING_SITES.md` §5): rim pass, channel thila, channel corner, outer reef, lagoon, or strait wall. The type and position pick one of four models:

| Site | Model | What it shows |
|---|---|---|
| Pass, channel thila, channel corner, and an outer wall within 0.8 km of a pass in the same atoll (the channel's funnel) unless marked `alongReef` | **Across the rim** | Incoming / outgoing, along the inward bearing |
| Any other outer-reef site: a wall with land or unbroken reef behind it, or one marked `alongReef` (`flowsAlongReef`). The type decides, not the name | **Along the reef** | A compass direction ("Running NE"), along the reef |
| Lagoon (pin more than 0.8 km inside the outline) | **Lagoon flow** | A compass direction along the site's main flow axis, or its `flowAxisDeg` |
| Strait wall, set by hand: the walls of Vaadhoo Kandu, the strait between North and South Malé | **Through the strait** | East or west ("Running E") |

A site's **inward bearing** comes from, in order:
- an explicit `inwardBearingDeg`;
- the normal to the atoll outline, if the pin is within 0.8 km of it;
- a fallback heuristic.

The fallback heuristic draws a dashed arrow and an estimate note. See `lib/bearing.ts` and `lib/rim.ts`.

**Sites set by hand as channels.** A site typed by hand (`siteTypeSource: "manual"`) as a pass, channel thila or corner takes the outline's normal from up to 3 km away. That covers channel pins the coarse outline places inside the lagoon, such as Cave Corner, Sundune and Maaddoo Giri.

**Pins added in the app.** Their site type is worked out each time the store is read (`withCurrentPlace` in `lib/store.ts`), from where the pin sits: more than 0.8 km inside the outline is lagoon; on or outside the rim, a pin within 0.3 km of an open reef gap in `data/openings.json` (not one a reef flat bridges) is a pass, a name with "kandu" or "express" is a pass, and anything else is an outer wall. Within 0.8 km of the rim, where that is unsure, the kind the diver picked wins. A thila or giri (an underwater pinnacle or shoal) counts as a channel thila only within 0.8 km of a catalog pass. Checked against the catalog's own pins, the reef gaps find under half of the channel sites and flag about one wall in five as a channel, which is why the diver's pick wins on the rim. Catalog sites never take app-added pins as mates, so a pin changes only its own forecast, and the boat route opens the reef only at catalog passes.

**The owner's word on how a site runs.** Three catalog fields override what position and type would give:
- `alongReef: true` on an outer wall keeps it on the along-reef model even within 0.8 km of a pass: a wall outside an island ridge next to a channel, off its draw (Dhandhoo Caves; Gemanafushi Canyon carries it too, as the owner's word, though its channel pin is 1.7 km off and it already ran along the reef).
- `flowAxisDeg` on a lagoon site fixes the line its flow is shown along, in place of the modelled main axis (Mahadhoo, along the island's inner reef).
- `flowFromSiteId` makes a site show another catalog site's forecast: a pin on a channel's wall that the coarse outline puts in the lagoon (Coral Garden in Kondey Channel). It runs on that site's place, bearing and section, with every report at it or the channel read in and out along that bearing (both pins show the same forecast), and it is neither a drift lender, a lagoon opening nor a second gap for the boat route, so the channel counts once. An id that does not name a catalog site in the same atoll showing its own forecast is ignored: the pin keeps its own forecast and role (`followTarget`).

**Curved channels.** A channel that bends can set `outgoingBearingDeg`, so the outgoing arrow points where the water actually leaves. HP Reef runs in toward 10 o'clock and out toward 5. The model itself keeps the inward axis.

**The owner's classification (3 Oct 2026).** The owner set the kind of every site in North Malé, South Malé, Baa, South Ari and Faafu that names and distances got wrong. The list is pinned in `lib/site-classes.test.ts`.

## Across the rim: channels

`forecastHours` in `lib/forecast.ts`. A channel runs from the higher water to the lower. The net flow at each hour, in residual metres per hour, positive running in:

    S_net = S_tide + K · F_inward + H / τ

- **`S_tide`:** the residual slope at the site's sample point. The rising tide fills the lagoon.
- **`K · F_inward`, through-flow:**
  - `F_inward` is the drift at the sample point along the inward bearing (`monsoonInwardFlux`). It is positive when the ocean current pushes into the channel.
  - The drift is shared with nearby channels (`lib/drift-smoothing.ts`): each hour's current at the sample point is averaged, as a vector, with the current at the sample points of the atoll's other catalog sites on the across-rim model (passes, channel thilas, corners, and outer walls within 0.8 km of a pass, the funnel walls: everything `crossesRim` lets through) within 8 km, weighted by a Gaussian of distance (σ 3 km). The ocean model's current comes on a grid of about 8 km, so pins a few hundred metres apart can fall in different cells and get very different drift; sharing it keeps neighbours together. Each neighbour's series is the one fetched at its own sample point; one that is stale (fetched over 12 h ago or its newest hour over 12 h old), failed or still on its first fetch lends nothing. Pins added in the app borrow but never lend, so a new pin never shifts the catalog's forecasts. Pins within 0.5 km of each other are one channel (`channelWeights`, the site's own pin included) and split one weight among the pins that loaded, so a channel with four dive sites lends as much as one with a single pin, and a pin that cannot lend leaves its channel's weight to the others. Lenders are fetched as the caller fetches: the map never waits, so there a lender with no cache yet lends nothing until the warm-up or the next request has it; a site page, the prediction saved with a report and the warm-up wait for it, so a report saves the forecast the page shows. A lender with no cache whose last fetch failed is not waited on again (it retries in the background), so an Open-Meteo outage never holds a page through one timeout per lender. A lender whose series ends earlier or starts later than the site's (series refresh at different times) lends the mean of its 25 hours at that end for up to 48 h past it, so the last day of the week stays shared; an hour inside its series with no current lends nothing. A site whose own hours came from the atoll's ocean point, not its seaward point, shares nothing. An hour where the site's own cell has no current (masked near the reef) takes the neighbours' mean alone instead of the seasonal curve. A site with no neighbour that close keeps its own drift. The tide, sea level and head stay the site's own. The lagoon model's channel openings go through the same step (`sharedDriftHours` in `lib/load-site.ts`), so each opening's drift is its channel's forecast drift.
  - `K = THROUGHFLOW_SLOPE_PER_MS = 0.7`.
  - In the monsoon, channels facing the current run in most of the day and the far side runs out. The NE monsoon (about Dec–Apr) runs east-side channels in; the SW monsoon (about May–Nov) the reverse.
- **`H / τ`, the head across the atoll:**
  - `H` is the site's residual level less the atoll's ring level. The tide reaches opposite sides of an atoll at slightly different times, so one side stands higher than the lagoon while the other stands lower.
  - `τ = ATOLL_HEAD_TAU_HOURS = 0.25 h` is how fast the lagoon follows the ocean.
  - With no ring level (no outline, or fewer than 9 of 12 points with data), `H = 0`.

**Direction** is the sign of `S_net`. An hour with exactly zero takes the next signed hour.

**Strength** is graded in two steps:

1. **The day's envelope.** It comes from the residual range over the 25 hours around the hour, plus the range a tide would need to give the extra slope that through-flow and head add (`extra slope × 12.42 / π`). This is multiplied by the channel's constriction factor:
   - The factor is `(31,500 m² / (width × depth))^0.35`, held between 1.0 and 2.5.
   - A channel uses a published section width and depth only, and only when the depth is hydraulic. Every section stores what its depth is (`channelDepthKind`: `mean`, `typical`, `max`, `least`, `range`, `sounding`), and `sectionInput` passes width and depth to the factor only for `mean` or `typical`. A stated maximum, a least depth over a sill, or the deep end of a range is not the section depth. A GEBCO cell is not a section either. A channel with no hydraulic published section is sized from its grid crossing instead (gap width and mean depth), but only when the crossing is `ok` (since model 24: 18 sites, of which 14 come out narrower than the reference and get a factor of 1.06–1.30; model 18 sized 27). A missing or non-positive width or depth leaves the factor at 1.
   - Atoll lagoon means (`lagoonMeanDepthM` on South Malé, Vaavu, and Addu) are catalog data. They are not a model input.
   - Atlas channel widths (`atlasWidthM` on 44 sites) are catalog data too. They are the gap between reef-crest and reef-flat polygons on the Allen Coral Atlas geomorphic map, measured across the channel at the pin (`npm run channel-widths`), and reviewed on the Atlas satellite mosaic: 39 `checked`, 5 `low`. They are not a model input. The Atlas bathymetry saturates near 15 m, so it gives no channel depth, and a width without a depth sets no factor.
   - Grid channel depths (`gridWidthM`, `gridDepthMeanM`, `gridDepthMaxM` on 70 sites) are catalog data too. They come from the Maldives bathymetry grid of Rasheed, Warder, Plancherel and Piggott (2021), [doi:10.1029/2020EA001207](https://doi.org/10.1029/2020EA001207): about 10 m cells built from Sentinel-2 depths above 20 m, about 13,000 depths digitised from Navionics charts between 20 and 200 m, and GEBCO below. `npm run channel-depths` crosses each channel the way `channel-widths` does (narrowest gap deeper than 5 m within 60° of square to the inward bearing) and reports the gap's mean and deepest depth. 19 are `ok`; 51 are `low`, mostly because the floor sits at the satellite limit (under 20 m deepest, or divers going 5 m or more below the deepest point: Nenge Kandu reads 17 m where divers go to 30 m), or because the crossing ran onto the ocean slope, across open lagoon, or more than 35% off the Atlas width. Since model 18 the `ok` crossings size channels that have no published hydraulic section (see above); `low` ones never do. Only the grid's few chart soundings reach a channel floor, so even an `ok` depth is an interpolation.
   - Channel records (`channels` in `data/sites.json`) hold each source's statement about a named channel once: width, depth, depth kind and source. A site's `channelLeads` point at records that bear on it but are not its section, each with a reason: matched to the site by position only (`position`), a depth with no width (`depth-only`), or disagreeing with the site's stored section (`conflict`). 23 sites point at 22 records. The factor ignores them. The main sources are the Malé harbour sailing directions, NGA Sailing Directions Pub. 173 (an archived edition with surveys from 1917 to 1987), IUCN shark and ray area factsheets, and dive-site pages.
   - 31,500 m² was the median of the channel sections stored before model 16. Six of them (Kandooma, Miyaru, Fotteyo, Kuredu, Devana, Rasdhoo Madivaru) turned out not to be in their cited sources and were removed, and Embudhoo was corrected to its IUCN factsheet. The reference was kept. The sections now are Vaadhoo (Ocean Science paper, about 400 m maximum) and seven from IUCN Important Shark and Ray Area factsheets: Embudhoo Express and Embudhu Thila (450 m, 5–30 m range), Gangehi (500 m inner width, 25 m maximum), Fushifaru Thila and Corner (700 m, the narrow end of 0.7–1 km, 30 m floor), Maa Kandu (600 m inner) and Maa Kandu Beyru (900 m mouth), both 30 m maximum. Only the two Fushifaru sites have a typical depth, so they are the only sections the factor sizes.
   - The envelope bands (`RANGE_BANDS_M`) on that effective range are:

     | Band | Effective range |
     |---|---|
     | slack | below 0.25 m |
     | mild | below 0.6 m |
     | strong | below 2.0 m |
     | very strong | 2.0 m and above |

     A spring tide alone (up to about 1.1 m) tops out at strong. Very strong takes a monsoon push, a strong head, or a narrow channel on top. Very strong is stored as `too_strong`.
2. **Each hour within that envelope** (`hourlyStrength`):
   - Below 0.02 m/h is slack.
   - The steepest hour of the 25 takes the envelope band.
   - The other hours ramp up to it with their own `|S_net|`.
   - So a run eases in from slack, peaks and eases out.

Over 99 days of ocean data (1 Jul – 7 Oct 2026):
- Channel hours are slack 9 %, mild 46 %, strong 44 %, very strong 1 %.
- 3 % of channel-days reach very strong, mostly at channels facing the monsoon current.

**Reports pull** the channel forecast (see below). **Confidence** can reach high only at channels.

## Along the reef: outer walls

`alongReefHours`. Water cannot cross an island or an unbroken reef, so at an outer wall it runs along the reef.

- **The reef heading** is the inward bearing turned 90° clockwise (`alongReefHeading`). "incoming" means toward that heading, "outgoing" the other way. The UI shows the compass point.
- **The current along the reef** is the hourly current at the sample point projected on that heading. It is split into its tidal part (the hour less the 25-hour drift) and the drift:

      v = g · (v_hour − v_drift) + v_drift      (g = ALONG_REEF_TIDE_GAIN = 3, or less: see below)

  The 8 km grid smooths the tidal stream along the walls, so taken as is the drift would hold half the walls one way all day. Scaled by 3, most walls turn with the tide, and a strong monsoon still holds some one way. The tidal part follows the sea level and runs as one stream along a whole flank, with no split between channels.
  Where the cell already carries a strong tidal stream, the gain is cut (`alongTideGain`, since model 26): never more than keeps the gained tidal spread (the tidal part's standard deviation over the series) within `ALONG_REEF_TIDE_SPREAD_MS = 0.75` m/s, and never below 1. That is what the strongest other walls reach at ×3 (South Ari, Raa, Baa: about 0.25 m/s before the gain), so only Kudarah changes: its cell, the one sea cell in the gap between South Malé and Vaavu, runs a tidal stream of up to 1.3 m/s on its own (spread 0.59 m/s against a median 0.07), and ×3 made it very strong half the week.
- **Strength** comes from `|v|` (`ALONG_REEF_BANDS_MS`):

  | Band | `\|v\|` |
  |---|---|
  | slack | below 0.15 |
  | mild | below 0.5 |
  | strong | below 1.3 |
  | very strong | 1.3 and above |

  Very strong is reached on 4 % of wall-days.
- **Confidence** is low, or medium with reports (see "Reports at walls, the strait and the lagoon").

## Through the strait: Vaadhoo Kandu walls

`straitHours` in `lib/forecast.ts`. Vaadhoo Kandu is an ocean strait between North and South Malé, not a pass into a lagoon: about 5 km wide and 300–400 m deep between shallow rims, carrying the ocean from east to west or back.

Seven walls are strait walls, set by hand from the owner's knowledge:
- **South Malé's north rim:** Vaadhoo Caves, Velassaru Caves, Embudhoo Canyon, Cathedral.
- **North Malé's south rim:** Lions Head, Old Shark Point, Hans Hass Place.

Coral Garden and Vaadhoo House Reef sit inside their own channels, so they are passes. Velassaru Caves also feels its neighbouring channel, but it shows the strait.

How the strait runs, per the owner:
- **The monsoon sets the main direction:** west in the NE monsoon (about Dec–Apr), east in the SW (about May–Nov).
- **The tide pushes and pulls:** the semi-diurnal tide crosses the archipelago eastward, so the rising tide pushes east and the falling tide pulls west.
- **The strait funnels both like a venturi.**

The flow at a wall, in m/s toward the east along the strait's axis:

    v = 2.5 · tide slope (m/h) + 3.5 · 25-hour drift along the strait (m/s)      (STRAIT_TIDE_GAIN, STRAIT_DRIFT_GAIN)

- **SW monsoon:** a spring flood rips east, and on the ebb the eastward drift slackens or briefly turns west. In the NE monsoon the ebb supercharges the westward set and the flood brakes it.
- **Strength:** real speeds in m/s (`STRAIT_BANDS_MS`):

  | Band | Speed |
  |---|---|
  | slack | below 0.2 m/s |
  | mild | below 0.6 m/s |
  | strong | below 1.3 m/s |
  | very strong | 1.3 m/s and above (about 2.5 kn) |

- **Over 99 days of the SW monsoon:**
  - The walls run east 93 % of hours, and west on 23 % of mid-ebb hours.
  - Neap days peak at about 0.76 m/s and spring days at 1.19 m/s (p90 1.39).
  - 16 % of days reach very strong.
- **Confidence** is low, or medium with reports (see "Reports at walls, the strait and the lagoon").

## Lagoon flow

`lib/lagoon-flow.ts`. Inside the lagoon the current is the water moving in and out through the rim's openings.

- **Openings:**
  - The porous rim: the 12 ring points on the outline plus the midpoints between them, each standing for its share of the perimeter. Each opening's flow `q` is the channel model's `S_net` there, along the outline's inward normal.
  - Islands close the rim (`openRimSources`, `lib/rim-land.ts`, since model 26). Each rim opening's weight is scaled by the share of its stretch of outline (the outline walked every 100 m, each step counted toward its nearest opening) with no island from `data/islands.json` within `LAND_BACK_KM = 1` km inward of the edge. Water crosses the rim over reef flats and through gaps, not through land. The share of outline backed by land is 60 % at Addu (the Hithadhoo–Maradhoo–Feydhoo–Gan chain), 31–37 % at North and South Malé, Lhaviyani, Laamu and Huvadhoo, and under 25 % elsewhere. An opening that is all land keeps its place with no weight. Channel dive sites are not scaled: they are the gaps.
  - Each across-rim dive site in the atoll, with its own `S_net` and a weight of `CHANNEL_WEIGHT_KM = 2` km per channel. Dive sites chained within `SAME_CHANNEL_KM = 0.5` km of each other, and all within 0.8 km of one another, are one channel and split its 2 km evenly among the pins whose data loaded (`channelWeights`, since model 22), so a channel with a pass, a thila and a corner pinned in it counts once. In the catalog that is 14 pins in 6 channels: Kandooma (Thila, Caves, Cocoa Corner), Embudhoo (Express, Thila), Guraidhoo (Lhosfushi Kandu, Medhu Faru, Guraidhoo Corner), Furana (North, Thila) and the Fushifaru pairs. Every catalog pair within 0.5 km is in one channel; from about 0.8 km neighbouring kandus start to pair up (Felidhoo and Keyodhoo, 0.99 km).
  - `data/openings.json`, when present, is a catalog of mouths walked around the reef crest of each atoll, including mouths with no dive site. The outline is only used to assign crest to an atoll. The width is the straight distance between crest shoulders, measured on the Atlas GeoPackage, except rows tagged `fromTiles` (Thaa, Laamu, Huvadhoo), which were walked on the map's simplified Atlas tiles and are coarser until the GeoPackage walk is rerun. A mouth that reef flat still bridges is marked and kept. The lagoon model does not read the file. A mouth has no depth and is not a channel section.
- **The current at a site** is each opening's exchange spreading from it (running in) or drawing toward it (running out), as a 2-D source:

      u = Σ q · w · (site − opening) / (2π |site − opening|²)  +  sink

  The sink is the same water rising or falling evenly over the lagoon, from a grid of cells inside the outline. Without it, openings spread evenly round a closed rim would give no flow inside, and the flood would never spread inward.
- **What comes out:**
  - On the flood, water spreads inward from the rim and drains back on the ebb.
  - Water crosses the lagoon from channels running in to channels running out. In the SW monsoon, that is eastward in 12 of 13 atolls.
  - A thila near a channel follows that channel.
- **Display:** each site's flow is projected on its main axis (the principal axis of its hourly flow, `mainAxisDeg`) and shown as a compass direction, like a wall.
- **Strength** comes from that projection (`LAGOON_BANDS`):

  | Band | Projected flow |
  |---|---|
  | slack | below 0.02 |
  | mild | below 0.2 |
  | strong | below 0.55 |
  | very strong | 0.55 and above |

  Lagoon hours are 18 % strong, against 44 % for channels, and 2 % of lagoon-days reach very strong (the 99-day calibration, before model 26 closed the island-backed rim; the week of 20 Nov went from 20 % to 13 % strong with it).
- **Confidence** is low, or medium with reports (see "Reports at walls, the strait and the lagoon").
- **Fallback:** an atoll with no outline or ring data keeps the channel model. On the fallback, a report filed on the lagoon axis is read against the inward bearing: kept, or flipped when its axis pointed more than 90° from it.

## The map's current-flow animation

The map's "Current flow" overlay (on by default) animates this hour's forecast as particles with fading trails. It draws from the model and changes nothing in it (`lib/flow-field.ts` and `lib/flow-gaps.ts` on the server, `lib/flow-raster.ts` and `lib/flow-layer.ts` in the browser). It is about places, not pins: every reef gap shows its flow whether or not a dive site is in it, and the water crosses a gap across its whole width. It keeps three physical rules: water never crosses a reef top or an island, only open water and gaps; what a gap carries is drawn in from a wide fan upstream and leaves as a jet that widens and slows; and the lagoon's own currents are as slow as the gaps' water spread over it makes them.

- **Where the reef is.** The outline in `data/rims.json` is the atoll's edge, not its wall: it runs straight over gaps wider than 3 km (`openCoast` in `data/openings.json`, North Ari's north-east, much of the north) that are open water. So the walls are the Allen Coral Atlas reef tops near the outline: Reef Crest, Outer Reef Flat and Inner Reef Flat shapes of 0.5 ha or more within 1 km of an outline, with their pools of 2 ha or more left as water (on the ~200 m raster a pool shows where it holds a cell's centre), taken from the map's reef-zone tiles (`npm run rim-reefs` writes `data/rim-reefs.json`, about 1 MB, 8,900 shapes on 22 outlines, simplified to ~40 m and delta-coded; rerun it after rims or the reef-zone tiles change), plus every island over the raster's whole sea margin and a one-cell fringe round any island within 1 km of the outline, where the Atlas is patchy (the north-east atolls). Everywhere else water crosses the outline. Each gap cuts a passage through the reef along its axis, both ways and across its width (at least 0.3 km): then through every reef cell to open water beyond (a pool of up to 0.4 km with reef beyond it does not end it), at most 3 km of reef; it skips up to 0.4 km of open water from its point first (half its width for a wider gap), no farther, so a gap already open cuts no unrelated reef inside the lagoon; so a gap a thick reef flat bridges stays open on the ebb as on the flood; an island on its axis still stops it. A particle's step is checked cell by cell for land (both corner cells on a diagonal), so at low zoom it never steps over a thin reef. Patch reefs well inside a lagoon are not walls. The turn along the reef (below) applies only where reef or an island lies within 0.4 km of the outline (in 0.25 km pieces), and fades out over about one piece where an open stretch is nearer than the reef, so a current runs straight in through open water. A particle on one atoll's sea margin that runs into a neighbour's lagoon across the neighbour's open rim goes on, on the neighbour's raster. The north (Thiladhunmathi and Miladhunmadulu, Haa Alif to Noonu, as one OSM ring; Ihavandhippolhu; Maamakunudhoo) and Vattaru have outlines (`flowRims` in `data/rims.json`) and ring points for this layer only (`flowOnly` in `data/sites.json`). `allRims` leaves them out, so the sea state, the sheltered-water layer, the boat route and its current see no change (they read every outline as reef away from a listed gap, and these have wide open coasts); `atollForPin` skips them, so a pin added there stays unseeded with no forecast, as before (Thiladhunmathi's ring spans four natural atolls, too wide for the head term, so on this layer their gaps and lagoons run with no head across the atoll). Their gaps are left out of the boat route, and the sheltered-water shapes endpoint does not serve them. Their 48 ring points are the one Open-Meteo cost of this layer beyond the forecast's own, about 250 calls a day. A reef top within 1 km of two outlines walls both. An outline with no reef tops on file (or no file) is walled whole but for the gaps, as before.
- **Every reef gap** in `data/openings.json` (647 from the satellite outlines) gets the channel model (`forecastHours`, the same tide slope, through-flow and head as a pass) on the sea level and current of the two ring points nearest it, blended by inverse distance, at the gap's width and inward normal: flood along the normal, ebb out along it, at its band speed (slack 0.1, mild 0.8, strong 1.6, very strong 2.5 knots: the boat route's, except slack, which the route takes as still water but the map shows as a slow drift). A gap a reef flat bridges carries 40 % of that. A gap with a catalog channel site within 0.6 km of its edge (each site with its nearest gap only, so a pin on the side of a wide gap never opens a second gate beside it) takes that site's own forecast (with its reports) for its speed and its flood or ebb, along the gap's axis and across its width; a catalog channel in no gap keeps its pin's arrow and width (published section, else the Atlas width, else 400 m), as before. Widths are held to 100 m to 2 km. Upstream, a sink fan: toward the mouth at speed × (width / 2) / r out to 2 km, added to whatever runs past, so a current along the reef bends toward the mouth only close to it. Downstream, a plane jet: half-width growing 0.11 per km, speed falling to keep momentum (speed² × width), blended out by 4 km. Gaps only show where the outline has one, so a channel the outlines missed has no jet or fan, though water still crosses it if no reef top is mapped there.
- **Along the outer reef:** the along-reef model (`alongReefHours`, tidal part × the wall gain plus drift) on each ring point's own series, as a signed speed along the reef (the same way round the whole outline), blended between ring points by distance. Within 2.5 km outside the reef the ocean current turns to it: the part running at the reef fades out smoothly to nothing at the reef, and the part along it becomes the along-reef model's. Wall dive sites no longer steer it: the water along a reef does not know where the pins are.
- **The open sea between the atolls:** the ocean model's surface current at every atoll's 12 ring points (3 km off the outline, the series the forecast already fetches, so the open sea costs no extra Open-Meteo calls), blended in the browser by inverse distance (weight 1/(d² + 25 km²)) on its own ~2 km raster reaching 30 km past the outermost points. Islands outside every outline, and the islands of an outline the field leaves out that hour (its series not cached yet, or it failed), are sent with the field as boxes; they and the box of each outline in the field are land on it. So water stops there and never crosses an atoll whose own raster is not built yet. An atoll left out of the field is not boxed: the sea runs over its lagoon until it joins, but not through its islands. Neighbouring atolls' rasters overlap in their sea margins: a particle on one stops where the other has reef, lagoon or land, and leaving one's edge it moves onto the neighbour's raster when that one has open sea there. A particle on it passes onto an atoll's raster where one covers it (onto that raster's sea only), and back off its edge, so the ocean current runs between the atolls, along their reefs and into the gaps that are flooding. Each atoll's own raster takes its sea from the same blend (its own and its neighbours' ring points within 80 km), so the two agree where a particle passes between them. Between atolls far apart the blend is an interpolation, not a model value; it shows the set of the current, not its detail.
- **Inside the lagoon** (indicative only, as the legend says): the lagoon model's pattern (`lagoonVelocity` on a ~1 km grid, same openings and sink as the lagoon sites), scaled per atoll so that, at the point 2 km inside each running gap along its heading, the model's own flow (before the gap's fan or jet is laid over it) matches that gap's water spread over a half circle, speed × width / (π r): the median over the gaps running at 0.4 knots or more (a reef-flat sill's 0.32 is left out, or hundreds of slow sills would slow every lagoon), skipping one whose inside point is not in the lagoon. That puts the middle of a big lagoon at a few hundredths of a knot, as continuity says it must be. Approaching the reef the part running at it fades out, smoothly over the last 0.8 km, to nothing at the reef.

A quarter of new particles start in the upstream fan of a running gate in view (at 0.3 knots or more, so a reef-flat gap on a mild stream counts), the gate picked by its width, so every gap gets particles for its size whether or not a dive site names it. On screen, particles move at 22 pixels a second × knots^0.6 at every zoom from 7 in, so the slow lagoon still creeps while a gap runs several times faster; colour gives the band. A particle stopped by the reef or an island fades out where it is. With reduced motion the layer draws still streamlines instead. On Cloudflare the field is kept in R2 per hour and built by the warm-up next to the map's nowcasts (`lib/flow-field-cache.ts`).

## Sea state

Separate from the current: it never changes the current forecast or `FORECAST_MODEL_VERSION`. Code in `lib/waves.ts`, `lib/wind.ts`, `lib/islands.ts`, `lib/shoals.ts`, `lib/wave-exposure.ts`, `lib/sea-state.ts` and, for the map layer, `lib/shelter-grid.ts`.

- **Offshore waves.** Open-Meteo's wave model (best match here is Météo-France MFWAM, about 9 km): swell, secondary swell and wind waves, each with height, the direction it comes from and period, for the same hours as the current. It is sampled at eight points round each atoll outline, 12 km past its far edge on each side and snapped to the model grid, and cached through the same per-point fetcher as the marine series (`pointFetcher` in `lib/marine.ts`), except that a wave point whose last fetch failed is not waited on again: it retries in the background. For each component and hour the side used is the one that sea comes from, or a neighbouring side; a side more than 67.5° off is in the atoll's lee and is never used. A component that exists only on lee sides where no upwind side has that hour (its fetch failed) is unknown. Extra sea can only raise the felt height, so an hour whose known components already make it rough is shown as rough; any other hour with an unknown component is left out and shows as unavailable, rather than banded from what is left. An upwind side that has the hour but no such component means the model has none there.
- **Why the shelter is ours.** The wave model sees an atoll as one soft barrier. Across North Malé on 13 Oct 2026 it gave 0.98 m in the open sea east, 0.55 m in the middle of the lagoon and 0.53 m in open water west: it barely shelters the lagoon. So offshore waves are taken outside the atoll and the shelter comes from geometry.
- **Exposure.** For every 5° a ray runs from the site toward where the sea comes from, out to 60 km, across every atoll outline in `data/rims.json`. Crossing an outline is crossing reef and keeps 15 % of the swell height. Crossing it through a reef-crest gap of that same outline in `data/openings.json` (matched by OSM way id) keeps it all, spread out behind the gap as √(2 × gap width ÷ distance), halved for a gap with a reef-flat bridge. Wind waves grow again behind the reef, so their share is at least √(fetch to the first reef ÷ 60 km). A rim site skips crossings of its own atoll's outline only, out to its distance from that outline plus `RIM_NEAR_KM` (0.8 km), never past `CHANNEL_RIM_REACH_KM` (3 km). Every other atoll's reef counts however close it is: a strait wall or pass is often nearer the neighbour's outline than its own. A missing `data/openings.json` means no gaps; a corrupt one throws (as `data/rims.json` does), so the page shows the sea state as unavailable instead of sheltering every pass. An outer reef or strait wall is sheltered by its own reef for seas from the lagoon side. The shares are averaged over ±45° (cos² weights). `npm run wave-exposure [-- <site-id>…]` prints the table.
- **Islands.** `data/islands.json` holds 1,373 island outlines from OpenStreetMap's land polygons (osmdata.openstreetmap.de; `npm run islands -- <land_polygons.shp>`). Islands are not traced along the 5° rays, which would miss a small one sitting between two of them; instead each island blocks the arc of horizon it fills, in 0.5° steps, and each ray keeps the swell of the share of its 5° that no island fills. So a 60 m islet 300 m away casts a real shadow, and the same islet 5 km off fills a sliver of sky and barely matters; what wraps round an island comes from the ±45° spread. Islands of 1 ha or more are taken to carry trees (OSM's land polygons say nothing of cover; the smallest are mostly bare sand): over the arc they fill they also end the wind's fetch, at the island's shore along each 0.5° bearing (not its nearest point, so a grazing bearing past a long island keeps its longer fetch), less a 0.2 km calm patch just downwind of the trees. Where islands overlap in one arc, the nearest shore takes the share it fills and a farther one only the share left open, each at its own fetch. A ray's fetch is the shortest of its arcs', so an islet's lee that straddles two rays still shortens both. Bare islands block swell but not wind. A corrupt islands file throws, like rims and openings.
- **Lagoon shoals.** `data/shoals.json` holds 9,095 shoals inside atoll lagoons, taken from the Allen Coral Atlas reef zones the map already shows (`npm run shoals`): reef tops (Reef Crest, Outer and Inner Reef Flat, awash or a metre or two down at low tide) and sand shallows (Shallow Lagoon, a few metres down). The rim's own reef is left out (any shoal within 100 m of the outline, and every shoal joined to one), since a ray already pays for the rim where it crosses the outline. Like islands, each shoal is read by the arc of sky it fills, out to 10 km (a small shoal's lee fills in again within a few of its widths). Swell crossing a reef top keeps 0.15 of its height, as over the rim; over sand, half (a first guess). Shoals beyond the first reef crossing are skipped, as are those within a rim site's own-reef reach, the same reach as its own outline (the reef a pass cuts through, or a wall stands on, runs on inside the outline; a wall's lagoon-side rays are its own reef's lee and skip shoals altogether), and the wind blows on over all of them, so they change swell only: fetch, local chop and the wind-sea share stay as without them. A corrupt shoals file throws, like islands; a missing one means no shoals. A cell sitting on a shoal reads the swell that crossed the shoals round it. Faros are taken as solid (their outer ring), so a faro's own little lagoon gets no shelter from it.
- **Local wind chop.** The wave model's grid is too coarse to grow chop inside a lagoon (its wind sea there was a few centimetres on 17 Oct 2026). So Open-Meteo's 10 m wind forecast is fetched once per atoll, at the middle of its outline, through the same per-point cache (`lib/wind.ts`, `wind_` files; a failed point is not waited on). Each ray also records its fetch: the open water from the site to the first reef crossing (0.5 km on a wall's lagoon side), or none when it runs out to sea. Chop from the wind = 0.0016 × wind speed × √(fetch ÷ g) (Shore Protection Manual, deep water), capped at the fully developed sea for that wind, averaged (by wave energy, cos² weights) over 45° each side of the wind's direction, since the wind's bearing wanders and a single ray gives sharp jumps between neighbouring spots. 10 m/s over 20 km gives about 0.7 m. The site's wind chop is the bigger of that and the wave model's wind sea through the reef; rays that run out to sea leave it to the wave model. An hour with no wind is treated like an unknown wave component (shown only if already rough) where there is sheltered water upwind: some ray within 45° of the wave model's wind-sea direction (any ray, when it has none) has a finite fetch and keeps under 90% of the open-sea wind on that ray alone, before the ±45° spread (an islet that fills a sliver of a ray leaves the wave model's wind sea standing). Where the water upwind is all open sea, the wave model's band stands. The site page shows the wind beside the waves.
- **Sheltered-water map layer.** "Sheltered water" on the map shades each atoll's lagoon and the sea for 5 km outside its outline by felt wave height at a chosen hour (now by default, stepping hour by hour for three days), from zoom 8 in. The colour runs continuously from green (calm) through yellow and orange at the band limits to red (rough), so it shows how much calmer one spot is than the next. Each cell's exposure is worked out once with the same ray tracing as a lagoon site, on 500 m cells everywhere and 125 m cells within 400 m of any island, where a small island's lee lives (`npm run shelter-grid` writes `data/shelter-grid.json`, about 8.6 MB: 112k cells and 66k fine cells, 24 directions per cell, each the mean swell and wind shares of the three 5° rays it spans, the shortest of their fetches (so an islet's lee on one ray survives) and the lowest unspread wind share of the rays with a fetch (for the missing-wind rule), one byte each, delta-coded and brotli-packed; it builds atolls in parallel in about seven minutes; rerun it after rims, openings, islands or shoals change). Sea outside an outline belongs to the nearest atoll; within about a kilometre of where two atolls' seas meet it blends the two atolls' sea states, so there is no step (`blendSeaState`: each side's swell as its felt height holds it (every swell component) and its wind chop are averaged by share and felt height recomputed from them, and that one swell height is what the tap shows; swell direction and period come from the heavier side; the wind is kept only when both sides have it within 45°; if one side is unknown, the other shows only when already rough). That rule (`seaOwner` in `lib/shelter-grid.ts`) is shared by the grid build and the tap readout, so a tap on the seam blends exactly as its cell does. At view time the server works out each cell's felt height from the atoll's cached offshore waves and wind with the same `seaStateHours` as a site (`getShelter`) and sends one byte per cell, adding the 125 m cells for the view once it is about 0.6° across or less (zoom 12 on a laptop). The browser smooths between cells and cuts the shading to the water: the lagoon and the sea are drawn apart so the reef stays a sharp line, every island is left clear (`getShelterShapes`), the sea fades out over the band's last 2 km, and the 125 m cells fade into the 500 m field over their last cell. Tapping the water (the map's one click handler: placing a new site's pin comes first, then, while the Navigate tab lists destinations, heading the boat for that point, then dismissing a spotlit site, then this) traces that exact spot afresh and shows its band, felt height, swell, chop and wind (`getShelterPoint`). Cells whose sea state is unknown that hour stay clear. An atoll whose waves aren't loaded yet is left out until they are.
- **Bands.** Felt height = √(swell² + secondary swell² + (1.4 × wind waves)²) at the site. Calm under 0.5 m, moderate under 1.0 m, choppy under 1.5 m, rough above. These limits are first guesses to tune from reports.
- **Swell against the current.** At a channel, an hour is flagged when the current runs out at strong or very strong and a swell of at least 0.8 m reaches the site from within 60° of straight in through the channel: it stands up into steep, breaking waves at the mouth.
- **Limits.** Only seeded atolls shelter (atolls with no outline, such as Haa Alif or Noonu, do not). Thaa, Laamu and Huvadhoo's reef gaps were walked on the map's simplified Atlas tiles (`fromTiles` in `data/openings.json`), not the GeoPackage, so a narrow gap there can be missing. Pins are within a few hundred metres, so a wall just round a corner can read as open. Whether an island has trees is guessed from its size. Wind is one sample per atoll, so a big atoll's two ends share it. The chop formula ignores how long the wind has blown and the lagoon's depth.

## Reports and scoring

Divers report direction and strength after a dive (`components/ReportForm.tsx`, `lib/actions.ts`). Each report saves:

- the residual slopes from 6 hours before to 6 after (`slopeWindowM`), the day's range (`rangeM`), the through-flow (`throughflowM`) and the head (`headWindowM`) at that hour, so it can still be graded once its hour has left the series;
- at walls, the strait and lagoon sites, the compass heading "incoming" meant when it was filed (`alongHeadingDeg`), so it keeps its meaning if the site's bearing or axis changes (`alongReportDirection`);
- the prediction the page showed and the model's own call, with the model version and bearing (`predicted`, `lib/forecast-log.ts`).

The week's series holds one past day, and its residual starts 12 hours in, so a dive from before about 7 PM yesterday (the slope window reaches 6 hours back) has no tide there, or only part of its window. Such a report reads all of the above from the long past window instead: the same points fetched with 16 past days and 2 ahead (`REPORT_PAST_DAYS`, cached apart under `past_`, refreshed before use when the copy is over 6 h old, since nothing warms it; not tried when the week's own fetch failed, or when the window's start is there and only a gap in the series is missing; a report waits at most 15 s on it in all, for its tide and its prediction, then is saved with what the week's series knew while the fetches finish in the background), whose past hours are the same values the week's series held (identical at all 61 points checked, 23 Nov 2026). Its prediction is then the model's call for that hour from that window, marked `hindcast`, and `npm run verify` scores hindcasts apart from predictions made before the dive. The site page's recent reports show no forecast beside a hindcast, and `/moderation` labels it one. Without it a report filed two days after the dive saved no tide and no prediction, so it never taught the forecast and could not be scored.

At channels, reports teach the forecast (`lib/forecast.ts`):

- **One vote per diver** (since model 23). A diver's reports together weigh as much as their heaviest one (`sharedByDiver`), so one account filing many reports cannot outvote other divers or train the fits alone. The fits and confidence share across all the diver's reports at the site; the 6-hour pull shares only among the diver's reports pulling that hour, so a regular's reports on earlier days never thin out today's. Reports with no account (older and fixture reports) each count as their own diver. Reports can be filed up to 14 days after the dive (`REPORT_MAX_AGE_DAYS`, `lib/actions.ts`).
- **Phase lag.** The forecast is shifted by up to ±6 hours if earlier reports agree better with it shifted. This needs reports from at least 2 different divers, agreeing at the shift, with a penalty of 0.05 per hour of shift.
- **Speed factor.** Strength is scaled by between 0.5 and 2 if reports from at least 2 different divers run consistently stronger or weaker than the model at their own hours.
- **Pull.** A report pulls 6 hours toward what it saw, the hour it is about and the five after it, fading over them, and stops at the next turn. Direction needs 60 % agreement. Inside the series the hours count from the model hour the report's minute rounds to, as at walls (since model 27), so 10:20 pulls 10:00; where the series lacks that hour, from the report's own minute; before, they counted from 10:20 and the pull began at 11:00.
- **Decay.** Every report is weighted by 2^(−age / 90 days). A slack report says how strong but casts no direction vote.
- **No saved tide.** A report whose tide could not be fetched when it was filed has no slopes. Inside the current series it still pulls and can block high confidence, but it never trains the phase lag or speed factor. Outside the series it is ignored.

**Reports at walls, the strait and the lagoon** (`lib/axis-reports.ts`, since model 22). These forecasts are a signed stream along an axis, not the channel's tide slope, so the channel's phase and speed fits, which read stored slope windows, do not apply. Each report is read along today's axis (`alongReportDirection`: a wall's by its saved heading or, failing that, the bearing saved by models 8 to 20, before wall reports saved a heading; a strait or lagoon report by its saved heading only). On the channel model, a report with a saved heading (filed while the site was a wall, strait or lagoon site) is read against the inward bearing, like a lagoon site falling back to the channel model. Only reports inside the current series count, since the stream at a report's hour is not saved with it.

- **Pull.** As at channels: the next 6 hours, fading, one vote per diver, 60 % of the weight for direction, stopping where the model turns; strength moves by how far the report was from the model's band at its own hour, so a report that agrees changes nothing. A slack report pulls strength but casts no direction vote.
- **Confidence.** Never high. Medium when at least two directional reports from two different divers fall on hours the model ran the same way as this hour (slack reports don't count), at least 80 % of their weight saw the direction the model gave at their own hour, and no report within 3 hours says otherwise (across a turn, a nearby report counts against the hour only if it disagreed with the model at its own hour). A report pulls the hour it was filed in, so 10:20 pulls 10:00.
- The replay reads wall reports the same way, each against the earlier ones.

**Confidence** at channels (`confidenceFor`):

| Confidence | Requires |
|---|---|
| high | at least 4 reports from at least 2 divers on the same phase of the tide, all agreeing on direction, at least 60 % agreeing on strength at their own hours, and no contradicting report within 3 hours, or within 7 days on the same tide phase |
| medium | at least 80 % direction agreement, from reports on the same phase by at least 2 divers |
| low | anything else |

High is also blocked:
- inside the lagoon, at walls and at strait walls;
- while the benchmark replay fails (`data/replay.json` `ok: false`).

**Scoring.** `npm run verify` scores saved predictions against reports, grouped by model version. Past predictions are never recomputed. `npm run replay` replays the curated fixtures in `data/benchmark-reports.json` as a regression check: currently 30 reports at 86.7 % direction. It is not an accuracy measure, because the fixtures are scenarios, not dives. Walls are replayed with the along-reef model. Lagoon sites and pre-axis reports are left out.

Bump `FORECAST_MODEL_VERSION` whenever a change alters what the forecast says for the same inputs.

## Constants

| Constant | Value | Where | Set by |
|---|---|---|---|
| Sample point offset | 3 km seaward | `marine.ts` | design |
| Forecast window | 1 past + 7 forecast days | `marine.ts` | review §4.7 |
| Slack slope | 0.02 m/h | `forecast.ts` | original model |
| `THROUGHFLOW_SLOPE_PER_MS` (K) | 0.7 m/h per m/s | `forecast.ts` | owner, §4.5 |
| `ATOLL_HEAD_TAU_HOURS` (τ) | 0.25 h | `forecast.ts` | owner, §4.8 |
| `RANGE_BANDS_M` | 0.25 / 0.6 / 2.0 m | `forecast.ts` | owner + 99-day climatology, §4.9 |
| Constriction | ref 31,500 m², exponent 0.35, 1.0–2.5 | `forecast.ts` | channel sections before model 16 |
| `SEASONAL_DRIFT_SCALE` | 0.4 | `forecast.ts` | measured drift, §4.7 |
| `ALONG_REEF_TIDE_GAIN` | 3 | `forecast.ts` | owner, §4.6 |
| `ALONG_REEF_TIDE_SPREAD_MS` | 0.75 m/s | `forecast.ts` | anomaly sweep, 20 Nov |
| `ALONG_REEF_BANDS_MS` | 0.15 / 0.5 / 1.3 | `forecast.ts` | §4.6, §4.9 |
| `CHANNEL_FUNNEL_KM` | 0.8 km | `site-type.ts` | owner, §4.6 |
| Ring points | 12, at least 9 for a level | `atoll-ring.ts` | §4.8 |
| `CHANNEL_WEIGHT_KM` | 2 km | `lagoon-flow.ts` | §4.10 |
| `LAGOON_BANDS` | 0.02 / 0.2 / 0.55 | `lagoon-flow.ts` | owner + 99 days, §4.10 |
| `STRAIT_TIDE_GAIN`, `STRAIT_DRIFT_GAIN` | 2.5 m/s per m/h, 3.5 | `forecast.ts` | owner + 99 days, §4.11 |
| `STRAIT_BANDS_MS` | 0.2 / 0.6 / 1.3 m/s | `forecast.ts` | owner's dive speeds, §4.11 |
| `DRIFT_SMOOTHING_SIGMA_KM`, `DRIFT_SMOOTHING_MAX_KM`, `DRIFT_EDGE_HOLD_HOURS` | 3 km, 8 km, 48 h | `drift-smoothing.ts` | one ocean-model cell, model 25 |
| Report half-life | 90 days | `forecast.ts` | original model |

**Calibration scripts** (all `npm run <name>`):

| Script | What it does | Data |
|---|---|---|
| `throughflow-calibrate` | sweeps K | local marine cache |
| `along-reef-calibrate` | checks the wall stream and its bands | local marine cache |
| `atoll-head-calibrate` | checks the head and sweeps τ | point `MARINE_CACHE_DIR` at a fresh directory, so all series come from one model run |
| `strength-calibrate` | sweeps the channel and wall bands | 99 days, cached under the OS temp directory by `scripts/long-series.ts` |
| `lagoon-calibrate` | checks the lagoon flow and sweeps the channel weight | same 99-day cache |
| `strait-calibrate` | sweeps the strait gains | same 99-day cache |

The calibrations ran before model 25 and read each site's own sample-point drift, not the drift shared with nearby channels. K, τ and the bands were set on that; a rerun that should match the forecast has to build each site's hours the way `sharedDriftHours` in `lib/load-site.ts` does (the `driftLenders` neighbour set, stale lenders left out, then `driftShares` over the lenders that loaded, no sharing for a fallback series), not just call `smoothedDriftHours`.

## Model versions

| Version | Date | Change |
|---|---|---|
| `tide-slope+drift-nudge/1`–`/6` | 29–30 Sep 2026 | Tide slope decides direction, drift only nudges strength. Predictions are saved with reports (/1). Graded hourly strength (/2). Slack reports cast no direction vote (/3). Narrowing applies to the envelope only (/4). Strength agreement is judged at each report's own hour (/5). Site types, with no high confidence in the lagoon (/6). |
| `tide+throughflow/7` | 1 Oct | Monsoon through-flow decides direction with the tide (§4.5). |
| `…+alongreef/8` | 1 Oct | Outer walls run along the reef (§4.6). |
| `…/9` | 1 Oct | Drift gaps, a week ahead, wall reports keep their meaning (§4.7). |
| `…+head…/10` | 1 Oct | Head across the atoll (§4.8). |
| `…/11` | 1 Oct | Strength bands from the range climatology, "very strong" (§4.9). |
| `…+lagoon/12` | 1 Oct | Lagoon flow (§4.10). |
| `…+strait/13` | 1 Oct | Vaadhoo Kandu walls run through the strait (§4.11). |
| `…/14` | 3 Oct | The owner's site classification: channel corners, channel dives inside the outline, the strait walls revised, curved HP Reef. |
| `…/15` | 4 Oct | Seaward samples step out past the reef using GEBCO 2026. |
| `…/16` | 4 Oct | Channel sections only from sources that state them. |
| `…/17` | 6 Oct | Pending samples, null-slope reports and lagoon fallback reports no longer skew the forecast. |
| `…/18` | 13 Oct | Channels with no published section sized from `ok` grid crossings. |
| `…/19` | 31 Oct | Catalog: Moofushi, Himendhoo Dhekunu, Fushifaru and Maamigili Kandu set as passes and Fushifaru Giri as a channel thila by hand, so they take the rim's direction and the across-rim model (they were lagoon sites on a centroid bearing up to 84° off), and they now count as channel openings in their atolls' lagoon flow. New atolls and sites are new inputs, not a change. |
| `…/20` | 3 Nov | Pins added in the app get a site type from their position (lagoon well inside the outline, pass in an open reef gap, else outer wall) or, on the rim band, from the kind their diver picked, instead of none (which ran every one as a channel). Thila and giri names no longer make a rim site a channel thila away from a pass. Catalog sites are unchanged. |
| `…/21` | 3 Nov | The tide slope is the change from the hour before instead of the hour after, and the head is moved half an hour later, so the tide matches the Malé, Gan and Hanimaadhoo gauges at the same hour. Turns and slack at channels, strait walls and in the lagoon come about an hour later than in model 20. Replay: 26 of 30 (was 24 of 30). |
| `…/22` | 4 Nov | Reports pull walls, strait walls and lagoon sites and can lift them to medium confidence (`lib/axis-reports.ts`). Dive sites within 0.5 km of each other count as one channel opening in the lagoon flow and split its weight, instead of counting once per pin (South Malé, North Malé and Lhaviyani lagoon sites). |
| `…/23` | 9 Nov | One vote per diver: a diver's reports together weigh as much as their heaviest one (across the site for the fits and confidence, among those pulling an hour for the pull), and the phase lag, the speed factor and channel confidence above low need reports from 2 different divers. Only changes forecasts where one account filed several reports at a site; the replay (fixture reports, one per diver) is unchanged. |
| `…/24` | 16 Nov | Grid crossings whose deepest point is under 20 m, or 5 m or more above the depth divers reach, are `low` (the satellite limit) and no longer size the channel: Nenge Kandu, Vaagili Caves, Cave Corner, Embudhu Thila, Kanuhuraa Corner, Kandooma Thila, Kandooma Caves, Bodu Thila and Cocoa Corner lose their factor (1.06–1.76). Only the dive-depth test reads one way: a thila dived shallower than its channel floor says nothing. Week of 16 Nov: Nenge Kandu 75 very strong hours → 0, like Thuvarudhekunu and Kurali Kandu next to it. |
| `…/25` | 20 Nov | Channel sites share the monsoon drift with catalog channel sites whose sample points are within 8 km (Gaussian, σ 3 km; pins of one channel split one weight), instead of each reading its own ocean-model cell. Prisca Head and Prisca Corner (North Malé, 0.9 km apart, same bearing) drew from different 8 km cells, 0.3 m/s inward against almost none, and ran opposite ways 41 of 168 hours in the week of 20 Nov (20 of them with one side strong); now 12, all near a turn and only one with a side strong. Over the 63 catalog channel pairs within 2 km with bearings within 60°, opposite hours fall from 4.0% to 3.1% on average; of the 4 pairs opposite at least a fifth of the time, the three with Prisca Corner (with Prisca Head, Cave Corner, Meeru Corner) drop to 7–10%, and HP Reef with Middle Point stays at about 22%: their bearings differ by 29° on the curved reef, so the shared drift still projects differently on each. 71 of 118 channel sites show the same directions all week; the incoming share of a site's hours moves 1 point on average (Prisca Corner 63% → 86%, the most). K is unchanged. |
| `…/26` | 20 Nov | Lagoon flow: the porous rim no longer leaks through islands. Each rim opening's weight is scaled by the open share of its stretch of outline (no island within 1 km inward of the edge). At Addu the equatorial jet (about 0.85 m/s east that week) had "entered" through the west rim (Hithadhoo, Maradhoo, Feydhoo, all island and causeway) and held Gan Inside, Viligili Inside, Kanandhou Kaleyge Galha and British Loyalty strong and one way all week (Gan Inside strong 88 % of hours, no turn); now they are mild, and British Loyalty turns twice a day. Week of 20 Nov, all 109 lagoon sites: strong 20 % → 13 % of hours (North Malé 25 % → 16 %), very strong unchanged at 0.3 %; outside Addu, 0–5 % of a site's hours change direction (Dhaalu and Rasdhoo, one site each, 13–14 %). Along the reef, the ×3 tide gain is cut where the cell's own tidal stream is already strong (gained tidal spread at most 0.75 m/s): Kudarah (South Malé), very strong 51 % → 11 % of hours, strong or above 84 % → 45 %, like the strongest South Ari walls; Ariyadhoo and Maamunagau move by a point, every other wall is unchanged. Channels and strait walls are unchanged. `CHANNEL_WEIGHT_KM` and the bands were not recalibrated. |
| `…/27` | 23 Nov | A channel report pulls the model hour it is about (10:20 pulls 10:00, as at walls), not only the hours after its minute. The ring level at an hour where some ring points have no data is predicted from the others (least squares over the hours with all of them) instead of averaged over fewer, so it no longer steps by up to 3.7 cm where series cover different hours (given at least 48 hours with every point; else the plain mean as before). Week of 23 Nov, no reports, one model run: all 52,752 site hours unchanged. Late reports save their tide from a 16-day past window and a prediction marked `hindcast` (not a model change). |
| `…/28` | 23 Nov | Catalog change, no forecast-logic change (bumped, as at `…/19`, because existing sites' forecasts change for the same marine data): 32 new sites (24 Gaafu Alif, 2 Gaafu Dhaalu, 6 Raa), mostly from a Gaafu Alif dive guide's own pins; Nilandhoo Channel (was Nilandhoo Kandu) moved to the gap north of Nilandhoo (the old pin is now Dhandhoo Channel), Kondey Channel and Kaadedhdhoo Kandu re-pinned from sources; Gaafu Alif sites take the names local divers use (Viligili, Nilandhoo, Kondey Channel). Existing sites keep their stored types. What changes for existing sites in Gaafu Alif, Gaafu Dhaalu and Raa: the new channel sites join the shared drift (within 8 km) and the lagoon flow's openings, and the new sites join the atoll mates that fallback bearings point at. That moves the four Raa lagoon sites on a fallback bearing (Beriyan Faru Thila 268° → 333°, Fenfushi Giri 37° → 11°, Kudathuilaadhoo Thila 72° → 17°, Kukulhudhoo Faru 122° → 41°); their seaward sample points stay in open ocean, and their lagoon direction comes from the openings, not the bearing. |
| `…/29` | 25 Nov | The owner's corrections in Gaafu Alif, with three new catalog fields (§ Which model a site gets): Mahadhoo is a lagoon site whose flow runs along the island's inner reef (`flowAxisDeg` 125, was a channel corner); Dhandhoo Caves runs along the outer reef (`alongReef`, was a funnel wall of Dhandhoo Channel; Gemanafushi Canyon carries the flag too but already ran along the reef); Coral Garden shows Kondey Channel's forecast (`flowFromSiteId`, was a lagoon site), and reports at either pin teach both. Mahadhoo and Dhandhoo Caves no longer cross the rim, so they stop lending drift to channel sites within 8 km and stop being openings of Gaafu Alif's lagoon flow: those neighbours and Gaafu Alif's lagoon sites change too. Reports that change meaning when a site changes model: on the channel model a report with a saved heading (filed at a wall, the strait or the lagoon) is read against the inward bearing, not taken as in or out; at a wall, a report with no saved heading is read along the reef from its prediction's bearing only if that model is 8 to 20 (from 21 a wall report saves its heading, so one without was filed while the site was a channel). |

## Known limits

- **No ground truth yet.** K, τ, the gains and every band come from the ocean model and the owner's experience. They should be refitted once real reports exist (Stage C, `HYDRODYNAMICS_PLAN.md` §5).
- **January to March is not checked.** The marine API gives at most 92 past days, so the NE monsoon has not been in any calibration.
- **The ocean model barely sees the atolls.** At 8 km it treats them almost as open sea. Its tidal stream along the walls is smoothed (hence the ×3 gain), and its head across an atoll is the open ocean's gradient, likely smaller than the real one (hence the short τ).
- **Surface current, not current at dive depth.** It includes Stokes drift. There is no wind forcing beyond what the ocean model carries.
- **Passes are only width × depth.** Opposite flows between neighbouring channels, eddies and reef-flat pumping are not modelled.
- **Lagoon flow is a 2-D picture.** It has no reefs inside the lagoon, no depth, and the dive sites cluster near one rim in several atolls.
- **Lagoon sites react the same way in both directions.** Some don't. Kings Corner is pushed deeper by two channels on the flood, and slows and splits on the ebb. Kudadhoo Etheru Faru is pulled toward its channel when outgoing and sheltered when incoming. The model shows neither.
