# 50Bar (dive-current)

Maldives dive-site current forecast for guides and liveaboard crews, live at [50bar.app](https://50bar.app) and on [Google Play](https://play.google.com/store/apps/details?id=app.fiftybar) as **50Bar: Maldives Dive Currents** (Android; the iPhone app is coming soon). The brand is spelled 50Bar; the domain stays lowercase. The repository and npm package keep the older name `dive-current`. Open a site, move the time slider (about a week ahead), and read which way the current runs, how strong it is (slack, mild, strong, very strong), and how much to trust the call before the site goes on the board. The catalog holds 344 sites across the atolls (75 passes, 43 channel thilas, 24 corners, 78 outer walls, 7 strait walls and 117 lagoon sites), and divers can add more.

The forecast uses [Open-Meteo](https://open-meteo.com/) sea level and ocean current (the Mercator SMOC ocean model, tide included), sampled about 3 km seaward of each pin and round each atoll's outline. What it shows depends on where the site is:

- **Channels** (passes, channel thilas, corners): incoming or outgoing. The tide fills and empties the lagoon, the monsoon current pushes through the atoll (channels facing it run in, the far side out), and the level difference across the atoll lets opposite sides run opposite ways.
- **Outer walls** with land or solid reef behind them: a compass direction along the reef, turning with the tide, with the monsoon drift making one way stronger or longer.
- **Lagoon sites**: a compass direction from the water moving in and out through the rim and channels: inward on the flood, back out on the ebb, across the lagoon with the monsoon.

Strength follows the flow hour by hour, so each run eases in from slack, peaks and eases out. A dive report can pull the next few hours at a channel, and it stores what the model said so the forecast can be scored and corrected later. A site rating does not change the current. The model in full, with its constants and limits, is in [FORECAST_MODEL.md](FORECAST_MODEL.md); the version the site shows and every saved report records is `FORECAST_MODEL_VERSION` in `lib/forecast.ts` (now 45).

The forecast is a planning aid. Every site forecast carries "A forecast to plan with, not a guarantee", the boat route always says it is not for navigation, and a first visit opens a welcome card on how to read the forecast, its limits, and to check with a dive guide or local operator before diving. The wording lives in `lib/safety-copy.ts` (the app's `SafetyCopy.kt` keeps a copy) and must stay true to `/terms`.

## Run

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Widen the window past about 1024 px for the side list. Narrower widths use the phone drawer.

Signing in needs `AUTH_SECRET` and an email route (Mailgun keys); without them the site still reads, but nobody can sign in. The full list of variables and secrets, and how to set them, is in [CLOUDFLARE.md](CLOUDFLARE.md) § Sign-in. On Node, `SITE_PHOTO_DIR` and `IMAGERY_DIR` move the diver-photo and Sentinel-2 folders from their defaults under `data/`.

CI (`.github/workflows/ci.yml`) runs these four on every push and pull request; run them before pushing:

```bash
npm test          # vitest, offline (no network, throwaway marine cache)
npm run lint
npm run build
npm run replay    # benchmark replay of past reports (writes data/replay.json)
```

A separate CI job builds the Android app. The other maintenance and calibration scripts (`audit-sites`, `tide-check`, `shelter-grid`, `rim-reefs`, `outline-gaps` and more) are listed in [CLAUDE.md](CLAUDE.md#commands).

## What the site does

- **Map**: an arrow on every pin for this hour, the side list (or phone drawer) of sites in view, and the current-flow animation (see [Map](#map)).
- **Map time**: the row above the site list picks another hour of the week; the map, its flow and the list all follow it, and a site opened from them starts on it.
- **Site page**: the hour slider over a chart of the picked day (current and tide), with a button per day for about a week, the direction arrow, sea state (swell and wind chop, with a warning when swell runs against the current), the forecast's confidence, the dive report form and the diver reviews.
- **Site texts, wiki style**: any signed-in diver can propose a change to a site's "About the site" or "How to dive it". A moderator approves it with a word diff; credits go to the divers whose text still stands, and `/sites/<id>/history` shows each revision (`lib/site-wiki.ts`). The forecast never reads these texts.
- **Dive plans** (`/plans`): a guide or liveaboard crew lays out days of dives, each read against the forecast (very strong, wrong way at a channel, rough sea) with a suggested window, and shares the plan by link.
- **Route** tab: a boat route between sites or points round islands, shoals and mapped reef, crossing reef outlines only at mapped gaps, with the forecast current along it for a steer bearing and ETA. Satellite outlines, not a chart.

## Accounts and community

Reading forecasts needs no account. Filing dive reports, rating and reviewing sites, adding sites and saving dive plans need a diver signed in with an emailed six-digit code (sent through Cloudflare Email Sending, Mailgun as fallback). Only nicknames are ever shown. Reports, site texts, pin fixes, added sites and ratings earn points and badges on the public [scoreboard](https://50bar.app/scoreboard), and each diver has a public page with an optional "About me".

Because divers post reviews, photos, sites and profiles, the app follows Google Play's user-generated content rules:

- **[/terms](https://50bar.app/terms)**: the content rules. A diver agrees to them at sign-in before posting anything others see.
- **Report and Block**, on the web and in the app: Report sends a review, site or diver to the moderators (by email, and on `/moderation`); Block hides a diver's reviews and site notes from the one who blocked them.
- **`/moderation`**, for the addresses in the `MODERATOR_EMAILS` secret: remove content, ban a diver, or dismiss a report; approve or reject proposed site texts; and a feed of the last 30 days of activity (dive reports, reviews, ratings, added sites, plans, sign-ups) with Remove and Ban on each item. A moderator can also hide a dive report, or all of one diver's reports: a hidden report stops teaching the forecast and drops out of scoring, points and the site page.
- **Delete account**, on `/account` or the app's You tab (`DELETE /api/v1/me`): the account, codes, plans, ratings, reviews and photos go at once; dive reports stay without a name so they keep teaching the forecast.

**[/privacy](https://50bar.app/privacy)** (`app/privacy/page.tsx`) is the policy Google Play links to. It describes what the code collects and keeps, so change it with any change to that. Privacy questions go to privacy@50bar.app and help with the site or app to support@50bar.app (both Cloudflare Email Routing). `/terms`, `/account` and the app's You tab link support.

A store-review account (`lib/review-account.ts`) lets Google's reviewers sign in with a fixed code and no email. Its address and code are worker secrets (`REVIEW_EMAIL`, `REVIEW_CODE`; `CLOUDFLARE.md` § Sign-in) and are never written in the repository. What it posts is shown only to itself, never teaches the forecast and earns no points.

User data lives in Cloudflare D1 and photos in R2; see [CLOUDFLARE.md](CLOUDFLARE.md) for the Workers deployment.

## Android app

The Kotlin/Compose app is in [`android/`](android/README.md), built over the same JSON API (`app/api/v1/*`, [API.md](API.md)), so the forecast model lives only on the server. Package `app.fiftybar` (permanent once published).

- **Current flow**: the map's particle animation is native: the app fetches the same ingredients from `GET /api/v1/flow` and `/api/v1/flow/shapes/<wayId>` and builds the field with a Kotlin port of `lib/flow-raster.ts` (`domain/FlowField.kt`). A golden file written by `scripts/flow-golden.ts` and checked by `tests/flow-golden.test.ts` keeps the two in step, so change both together.
- **Saved atolls**: save an atoll for use without signal: every site's page, week of forecast and recent reports, the Allen Coral Atlas tiles, and our own Sentinel-2 imagery (Esri and OpenStreetMap tiles are never downloaded ahead, as their terms forbid it).
- **Release**: `.github/workflows/android-release.yml` builds a signed `.aab` with the upload key from four repository secrets (run it from the Actions tab or push a tag `android-v1.0.1`); the `versionCode` is the run number. The release build is shrunk by R8, and its mapping file ships in the bundle.
- **Edge to edge** comes from the theme XML, not `enableEdgeToEdge()`, so Play does not flag deprecated window APIs; `android/scripts/check-window-apis.sh` fails CI if any shipped code uses them again.

Details, secrets and the release steps: [android/README.md](android/README.md) § Releasing to Google Play.

## Map

Seeded sites are in `data/sites.json`, with a source for each coordinate. See `ADDING_SITES.md` before adding one. Dive depths come from a page that printed them or from the owner (`depthSourceUrl` empty); outer walls on the along-reef model with neither show 30 m, a dive depth only, since those walls drop past 100 m and the model never reads it. Channel width and depth are stored only for a named channel with a printed measurement.

The map's layer button switches the base and each overlay on or off, and remembers the choice in the browser. Bases: Esri World Imagery (default), OpenStreetMap, or none. Overlays: seamarks from [OpenSeaMap](https://www.openseamap.org/) under CC BY-SA 2.0 (on by default), the Allen Coral Atlas reef outline, zones and bottom types, the coordinate grid drawn by the app (on by default), and two name layers, each on by default and switched on its own: atoll names zoomed out, and island names from zoom 11, the bigger atolls and islands first, with a name left out where it would crowd another or sit under a dive pin. Island names are from OpenStreetMap (© OpenStreetMap contributors, ODbL, credited on the map while they show), each island's own name rather than a resort's brand (hand fixes in `data/sources/island-names.json`); atoll names are from the app's catalog. `npm run place-names` rewrites `public/overlays/place-names.json`. Each layer's credit shows while it is on. On a phone the overlay legends and the credits sit behind the "i" button under the layer button, so they take no room on the map until opened; on a wider screen the legends stay in the right-hand column. The app's own "Current flow" overlay (on by default) animates this hour's current as particles: in and out through the channels and the other reef gaps, along the outer walls, across the lagoon, where it is indicative only, and across the open sea between the atolls (`FORECAST_MODEL.md`, The map's current-flow animation). Its walls are the Atlas reef tops near each outline (`data/rim-reefs.json`, with a few hand-traced reefs where the Atlas has a hole) and the islands; water cuts through reef only at the 622 gaps in `data/openings.json`. It is display only and does not change the forecast. The "Sheltered water" overlay colours each atoll's lagoon by this hour's sea state (see `FORECAST_MODEL.md`, Sea state); island outlines are from OpenStreetMap's land polygons (© OpenStreetMap contributors, ODbL).

Three overlays come from the [Allen Coral Atlas](https://allencoralatlas.org/), CC BY 4.0, all off by default. They sit together at the end of the layer menu under the heading "Reef map (Allen Coral Atlas)" (`OVERLAY_GROUPS` in `lib/map-layers.ts`; the app's `REEF_MAP_HEADING`):

- **Reef outline** (from zoom 10): the edge of every mapped reef.
- **Reef zones** (from zoom 11): the geomorphic map, reef crest, reef flats, reef slopes, plateau and lagoon.
- **Bottom types** (from zoom 12): the benthic map, coral/algae, rock, rubble, sand, seagrass and microalgal mats. Patches under 600 m² are left out; most are single-pixel specks from the satellite classification.

They are served from static tiles in `public/overlays/`, built from the Atlas region download:

1. Sign in at allencoralatlas.org, download the Maldives area (Geomorphic map, Benthic map and Reef extent, as GeoPackage) and unzip it into `data/sources/aca/` (gitignored).
2. `npm run atlas-overlays` rewrites the tiles and their indexes (`-- reefZones`, `bottomTypes` or `reefOutline` for one).

The Atlas maps only the shallow reef tops, so it does not decide a site's type (see `ADDING_SITES.md`). Whether Esri's terms allow this public map is still open (roadmap item 6).

The app's saved-atoll satellite imagery is made from Copernicus Sentinel-2 data (2023–2026; `scripts/imagery/sentinel2.py`), free for any use with credit, as the app's map shows it: "Contains modified Copernicus Sentinel data 2023–2026" (`IMAGERY_ATTRIBUTION` in `lib/imagery.ts`; a rebuild with other years changes it there, in `SENTINEL2_CREDIT` in the Android `SiteMapView.kt` and here).

Channel depths in `data/sites.json` (`gridDepthMeanM`, `gridDepthMaxM`) are measured on the Maldives bathymetry grid by Shuaib Rasheed, Simon C. Warder, Yves Plancherel and Matthew D. Piggott: *An Improved Gridded Bathymetric Data Set and Tidal Model for the Maldives Archipelago*, Earth and Space Science 8 (2021), [doi:10.1029/2020EA001207](https://doi.org/10.1029/2020EA001207). The paper is CC BY-NC 4.0. The forecast uses the crossings marked `ok` to size channels that have no published section.

Dive site positions in `data/sites.json` come mostly from the Maldives dive guide on SeaSketch; others from OpenStreetMap (© OpenStreetMap contributors, ODbL), [Wannadive](https://www.wannadive.net/), [Dive Planner Pro](https://diveplannerpro.com/) and PADI, each named in the site's `sourceUrl`. 25 Gaafu Alif and Raa sites come from the owner's own guiding (an empty `sourceUrl`; see `data/sources/gaafu-alif-divesites.json`). Sites marked `pinPlacement: "imagery"` are named by their source but placed on the channel by hand from satellite imagery; the site page says "position approximate".

The seaward sample point is checked against the GEBCO 2026 grid (GEBCO Compilation Group, doi:[10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa](https://doi.org/10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa); `data/seaward-floor.json`, rebuilt by `npm run sample-floors`) so it falls in open water outside the reef. The model's tide is fitted to the University of Hawaii Sea Level Center (UHSLC) tide gauges (`npm run tide-fit`, `data/tide-constants.json`) and its timing checked against them (`npm run tide-check`).

`data/marine-cache` holds fetched Open-Meteo hours and is not part of the repo. `data/store.json` holds reports, ratings, and sites added in the app.

## Deployment

Production is Cloudflare Workers at [50bar.app](https://50bar.app), built by Workers Builds from `main` through OpenNext. Read-only data files ship as static assets, user data is in D1, photos and the Open-Meteo cache in R2, and an hourly cron (`:50`) refreshes the forecast series and the next hour's map before anyone asks. Pull request branches get a preview worker with its own D1 database and bucket. Setup, secrets and the sign-in email: [CLOUDFLARE.md](CLOUDFLARE.md).

The same code still runs as a Node server (`output: "standalone"`; `Dockerfile` and `docker-compose.yml`, which bind-mount `./data` for the store and cache). The old self-hosted LXC server has been retired.

## Checking the forecast

Each diver report saves the prediction the app made for that hour: what the site page showed, what the model said on its own, the model version, and the bearing used. Nothing is recomputed later, so a change to the model cannot rewrite past results. Score them against what divers reported:

```bash
npm run verify
```

It groups results by model version and warns while there are too few reports to mean anything. Reports from the store-review account and hidden reports are left out. The reports in `data/benchmark-reports.json` are curated test scenarios with no saved prediction, so they are not scored. `npm run replay` replays them as a regression check (CI runs it), not as an accuracy measure.

The model's constants were set from the ocean model's own data and the owner's experience, not yet from dives. The calibration scripts that produced them (`throughflow-calibrate`, `along-reef-calibrate`, `atoll-head-calibrate`, `strength-calibrate`, `lagoon-calibrate`) print the tables behind each choice; see [FORECAST_MODEL.md](FORECAST_MODEL.md#constants) and `HYDRODYNAMICS_PLAN.md` §4.5–4.10.

`npm run tide-check` times the model's tide against the UHSLC gauges at Hanimaadhoo, Malé and Gan (best lag should be 0), `npm run tide-fit` refits the tide's constants to them, and `npm run audit-sites` flags pins that disagree with the outlines, the islands or each other.

## More documentation

- [FORECAST_MODEL.md](FORECAST_MODEL.md): how the forecast works today, its constants and limits.
- [HYDRODYNAMICS_PLAN.md](HYDRODYNAMICS_PLAN.md): the reasoning, calibration runs and findings log.
- [ADDING_SITES.md](ADDING_SITES.md): read before adding or moving a site.
- [API.md](API.md): the JSON API the Android app uses, and its versioning rules.
- [CLOUDFLARE.md](CLOUDFLARE.md): the Workers deployment.
- [android/README.md](android/README.md): building and releasing the app.
- [ROADMAP.md](ROADMAP.md): what is shipped, what comes next, and what stays out of this version.
