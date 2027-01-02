# Hydrodynamics & Channel Physics Implementation Plan

**Target System**: `CyberoniOntoni/dive-forecast` / `dive-current`  
**Purpose**: Rigorous, phased engineering specification to upgrade the forecast engine from an uncoupled tidal breather heuristic to an oceanographically grounded channel pass model. Aligns geometric channel axes, accounts for monsoon-driven through-flow, eliminates speculative parallel physics, and grounds predictions in empirical diver calibration.


> **Status (2026-10-01):** Stages A1 and A2 are shipped. Stage B is shipped and extended (§4.5–4.10): through-flow, walls running along the reef, the head across the atoll, strength bands from the range climatology, and lagoon flow. Each step was calibrated against the ocean model's data and the owner's knowledge of how the water runs, not against reports. Stage C still needs diver reports: the reports in `data/benchmark-reports.json` are curated fixtures, so the project has no ground truth. How the model works today is summarised in `FORECAST_MODEL.md`. Section 3.9 is the findings log; section 6 is the checklist.
---

## 1. Executive Summary & Critical Reality Check

### 1.1 The Oceanographic Reality
In Maldives atolls, channel current is physically driven by two interacting mechanisms:
1. **Tidal Pumping (Barotropic Storage)**: Sea level rising/falling causes radial exchange through passes ($\vec{U}_{\text{tide}} \propto \frac{\partial \eta}{\partial t}$).
2. **Monsoon Through-Flow (Oceanic Drift & Lagoon Head)**: Strong open-ocean currents (Eastward in SW Monsoon May–Oct; Westward in NE Monsoon Dec–Mar) pile water against the windward rim. This creates a hydraulic head across the atoll, supercharging inflow on the windward rim and forcing continuous outflow on the leeward rim—even during a rising tide.
3. **1D Bathymetric Constraint**: In any reef cut (*kandu*), water cannot flow sideways through a solid coral wall. Flow is physically constrained to the channel trench axis ($\theta_{\text{axis}}$).

### 1.2 Engineering Realities & Honest Schedule
A scientifically sound model cannot be delivered as an uncalibrated "3-hour patch". Attempting to ship free hydrodynamic constants without empirical tuning creates "monsoon-shaped cartoons" that fail at the critical dive hour. Specifically:
- **Direction Contract Change**: When this plan was written, the product contract was *residual tide slope dictates direction; ocean drift only nudges strength*. Letting through-flow flip the direction of weak tides was a major behaviour change, and it rewrote test baselines and the replay benchmark when it shipped (§4.5). The old contract no longer holds.
- **Opposite Neighbor Passes**: Macro rim classification (`east`/`west`) cannot explain why two adjacent eastern channels run in opposite directions (caused by local reef-flat wave radiation stress and hydraulic return relief). That requires per-pass empirical calibration from diver reports over time.
- **No Parallel Strength Systems**: The channel model grades strength from the tidal slope, spring/neap range and constriction (`hourlyStrength`, `strengthFromRange`). Through-flow and head feed that system as extra slope; they do not add absolute velocity thresholds. Walls and lagoon sites have no channel to grade, so they band their own flow index (§4.6, §4.10). `NUDGE_BAND` was retired in §4.5.
- **Phased Approach**: We separate **high-confidence geometric corrections** (Stage A) from **complex hydrodynamics and direction flipping** (Stage B), followed by **empirical reporting calibration** (Stage C).

---

## 2. Phased Roadmap & Effort Breakdown

| Stage | Scope | Focus & Acceptance Bar | Realistic Effort |
|---|---|---|---|
| **Stage A1** | **Explicit Override + Guardrail Test.** Done. | Optional `inwardBearingDeg` on `Site`, preferred by `lib/bearing.ts`. Populate the 7 known-bad sites with measured values. Add a seeded-data sanity test so a bad bearing on any current or future site fails CI. Maintain the existing direction contract (slope = direction; ocean = nudge). | **~0.5 – 1 day** (plus measurement time) |
| **Stage A2** | **Rim-Derived Default (scales to new sites).** Done. | Replace the mate-centroid / `outside → pin` default with the normal to the nearest atoll rim segment, pointing into the lagoon. Needed because more sites, and new atolls, are coming. | **~1 – 2 days** (depends on rim data quality) |
| **Stage B** | **Monsoon Through-Flow Projection** | **Shipped, simplified (§4.5).** One calibrated constant; the owner's experience stands in for the reports gate. | Done |
| **Stage C** | **Empirical Pass Learning** | Learn local pass quirks and opposite-neighbor flow from diver reports so confidence ratings stay honest. | **Ongoing (post-launch)** |

> **Scaling note**: more dive sites will be added soon. Hand-measured per-site bearings do not scale, and the current heuristic degrades as sites are added: a new atoll's first site falls into the `outside → pin` fallback (the Kuredu / Rasdhoo failure), and every added site shifts its atoll's centroid, silently moving bearings for existing sites. Overrides (A1) are the escape hatch; the rim-derived default (A2) is the fix.

---

## 3. Stage A: Channel Geometry & Rim Verification (Immediate Phase)

### 3.1 Objective
Eliminate the severe centroid/fallback distortions discovered in the audit (where pins pointed out to sea or along the reef) by (A1) allowing sites to store an optional, verified `inwardBearingDeg`, and (A2) replacing the default heuristic with a rim-derived bearing so new sites and atolls start out correct.

> **Product-rule change**: `divesite_audit.md` §5 and §7 record "no stored bearings" and "no code fixes required" as locked rules. This plan deliberately reverses them (the audit's own Option A / Option B). Update the audit's §5 and §7 when Stage A merges so the two documents do not contradict each other.

### 3.2 Product Rule & Contract Guardrails
- **Direction Contract Preserved**: `slopeFromResidual` continues to decide incoming vs. outgoing.
- **Monsoon Nudge Preserved**: Ocean drift continues to project onto `inwardBearingDeg` to nudge strength bands via `monsoonNudge(hour, inwardBearingDeg)`.
- **Zero Risk of Wild Direction Flips**: Because the fundamental direction contract is untouched, boat crews are never presented with uncalibrated direction reversals.
- **High Visual Accuracy**: Pin arrows on the map and site headers now point along the actual physical channel cut into the lagoon.
- **User-Added Sites Asymmetry Stated**: When a user adds a custom site without azimuth data, it explicitly falls back to the existing centroid/ocean fallback heuristic.

### 3.3 Immediate Impact on `monsoonNudge` & Critical Risk Flag
In [`lib/forecast.ts`](lib/forecast.ts), `monsoonNudge` calculates:
```typescript
const inward = monsoonInwardFlux(drift, inwardBearingDeg);
return Math.max(-1, Math.min(1, inward / NUDGE_SATURATION_MS));
```
Because this uses $\cos(\theta_{\text{drift}} - \theta_{\text{inward}})$, changing `inwardBearingDeg` will immediately alter the nudge value for those 7 sites:
- **Kuredu Express** ($317^\circ \to 170^\circ$): Under SW Monsoon (drift $90^\circ$), previously $\cos(90^\circ - 317^\circ) = \cos(-227^\circ) = -0.68$ (negative nudge, weakening incoming). Now $\cos(90^\circ - 170^\circ) = \cos(-80^\circ) = +0.17$ (near zero/neutral cross-flow).
- **Vaavu Passes (CRITICAL RISK TARGET)** ($110^\circ\text{–}126^\circ \to 220^\circ\text{–}230^\circ$): Under SW Monsoon ($90^\circ$), previously $\cos(90^\circ - 120^\circ) = +0.86$ (falsely boosting flood). Now $\cos(90^\circ - 230^\circ) = -0.76$ (correctly opposing flood into the lagoon).
  > [!WARNING]
  > The Vaavu passes experience a full sign reversal on their strength nudge ($+0.86 \to -0.76$). During peak SW monsoon (June–August), this is large enough to shift strength by a full band (e.g., from `strong` to `mild`). All historical reports for Vaavu during June–August were to be checked against this shift before merging Stage A. No June–August Vaavu reports exist; the September check is in 3.9. The measured Vaavu bearings are 250° to 280°, so the real nudge is about −0.94 to −0.98, not −0.76.

### 3.4 Coupling Impact on Open-Meteo Sampling Point (`seawardPoint`)
In [`lib/marine.ts`](lib/marine.ts), the marine data sampling coordinates are calculated via `seawardPoint(site.lat, site.lon, inwardBearingDeg)`:
```typescript
const outwardBearing = ((inwardBearingDeg + 180) % 360 + 360) % 360;
return destinationKm(lat, lon, outwardBearing, 3.0); // 3 km seaward
```
**Critical Architecture Insight**:
- For a site whose inward bearing is inverted (e.g. Kuredu Express from $317^\circ$ to $170^\circ$), its outward bearing changes from $137^\circ$ (Southeast into the atoll lagoon) to $350^\circ$ (North into open ocean).
- Previously, the app was sampling marine data **inside the lagoon** because the outward vector pointed backwards! Correcting `inwardBearingDeg` now correctly places the 3 km sample point in open ocean.
- **Cache Invalidation**: Because `data/marine-cache` keys files by `lat_lon.json`, fixing the bearing will query a new coordinate. Offline test suites that mock or cache marine hours must be checked to ensure test fixtures provide coverage for the new seaward points.

### 3.4b Missing-Bearing Contract
Implemented. A site resolves in order: override, rim-derived, heuristic (`resolveBearing` in `lib/bearing.ts`), and each result carries its `BearingSource`. A heuristic heading is drawn as an outlined arrow with "direction approximate" in the tooltip and an estimate note on the site page. A pin with no atoll (an app-added pin more than 5 km from every stored outline gets `atollId: "unseeded"`) has no bearing, no forecast, and no arrow; `SiteNowcast.inwardBearingDeg` is `number | null` and the old `?? 0` is gone.

### 3.5 Data Schema Changes
In [`lib/types.ts`](lib/types.ts):
```typescript
export type RimFacing = "east" | "west" | "north" | "south" | "inside";

export type Site = {
  id: string;
  name: string;
  atollId: string;
  lat: number;
  lon: number;
  sourceUrl: string;
  diveTopM?: number;
  diveMaxM?: number;
  depthSourceUrl?: string;
  channelWidthM?: number;
  channelDepthM?: number;
  channelSourceUrl?: string;

  /**
   * True physical inward channel axis (0-359 degrees).
   * Direction water flows when entering the lagoon from the ocean.
   * If omitted, uses the rim-derived default (A2), then the legacy
   * mate-centroid / ocean fallback if the atoll has no rim data.
   */
  inwardBearingDeg?: number;

  /**
   * Rim facing relative to atoll perimeter. Stage B only; do not add until
   * Stage B is unblocked (dead data in Stage A).
   */
  rimFacing?: RimFacing;
};

/** Where a resolved bearing came from. Drives the UI trust marker. */
export type BearingSource = "override" | "rim-derived" | "fallback";

export type ForecastInput = {
  hours: MarineHour[];
  inwardBearingDeg: number;
  reports?: readonly Report[];
  allowHighConfidence?: boolean;
  channelWidthM?: number;
  channelDepthM?: number;
  /** Rim facing used for monsoon through-flow coupling. */
  rimFacing?: RimFacing;
};
```

### 3.6 Seeded Sites Geometry Table
What each seeded site resolves to today (`npm run bearings` prints the same). **Bearing** is the heading of water entering the lagoon, degrees clockwise from north. **Source** is the `BearingSource`: `override` is stored in `data/sites.json`, `rim-derived` comes from the atoll outline, `heuristic` is the old centroid fallback and is drawn as an outlined arrow. **Audit estimate** is the eyeballed figure from `divesite_audit.md`, kept for comparison only. `rimFacing` is not used by the code yet; it is kept for Stage B.

| Site ID | Atoll | Bearing | Source | Audit estimate | `rimFacing` | Basis |
|---|---|---|---|---|---|---|
| `kuredu-express` | Lhaviyani | **165°** | override | 170° | `north` | Measured on Esri imagery, ±15°. N→S pass between two reefs. |
| `miyaru-kandu` | Vaavu | **280°** | override | 230° | `east` | Measured, ±15°. Northernmost of the three Vaavu passes, runs W-WNW. |
| `devana-kandu` | Vaavu | **250°** | override | 230° | `east` | Measured, ±15°. Pin is on the reef flat between two passes; both read ~250°. |
| `alimatha-house-reef` | Vaavu | **250°** | override | 220° | `east` | Measured, ±15°. Pass south of the island. |
| `fotteyo-kandu` | Vaavu | **298°** | override | 285° | `east` | Pinned to the old heuristic output. A rim normal would move it 134°; the OSM outline is a thin spike at Vaavu's east tip. *Override removed 8 Dec 2026 (model 40):* the pin is on Vaavu's north rim, so 298° ran along the rim and sampled the reef top; the outline gives 151° into the lagoon. |
| `kandooma-thila` | South Malé | **285°** | override | 280° | `east` | Measured, ±15°, from the gap between the two reefs at low zoom. |
| `kuda-giri` | South Malé | **285°** | override | 265° | `east` | Estimate, low trust. Open lagoon water 1.9 km inside the east rim, no pass; this is the rim's inward direction. |
| `embudhoo-express` | South Malé | **216°** | override | 225° | `east` | Pinned to the old heuristic output (a rim normal would move it 28°). |
| `vaadhoo-caves` | South Malé | **171°** | rim-derived | 170° | `north` | Rim-derived. |
| `rasdhoo-madivaru` | Rasdhoo | **330°** | override | 335° | `south` | Measured, ±15°, at the reef tip and island gap. |
| `hp-reef` | North Malé | **271°** | override | 275° | `east` | Pinned to the old heuristic output (a rim normal would move it 51°). |
| `banana-reef` | North Malé | **337°** | heuristic | 340° | `east` | Heuristic. Open lagoon water 1.8 to 2.3 km inside the North Malé east rim; no pass to measure. |
| `manta-point-lankanfinolhu` | North Malé | **292°** | rim-derived | 300° | `east` | Rim-derived. |
| `nassimo-thila` | North Malé | **308°** | heuristic | 320° | `east` | Heuristic. Open lagoon water 1.8 to 2.3 km inside the North Malé east rim; no pass to measure. |
| `kuda-faru` | North Malé | **155°** | override | 160° | `north` | Pinned to the old heuristic output (a rim normal would move it 60°). *Since model 47 (21 Dec 2026) rim-derived, 100°: the pin is in the middle of Ziyaarai Thila's channel, and 155° read the monsoon push the other way from its neighbours.* |
| `kuda-haa` | North Malé | **41°** | heuristic | 30° | `west` | Heuristic. Open lagoon water 1.8 to 2.3 km inside the North Malé east rim; no pass to measure. |
| `fish-head` | North Ari | **307°** | heuristic | 315° | `inside` | Heuristic. Patch reef or thila in the middle of Ari's lagoon; no pass to measure. |
| `moofushi-kandu` | South Ari | **94°** | rim-derived | — | `west` | Set as a pass by hand (31 Oct, model 19); was a lagoon site on a 160° centroid guess. Imagery: W–E channel, ocean west. |
| `himendhoo-dhekunu-kandu` | North Ari | **90°** | rim-derived | — | `west` | Set as a pass by hand (31 Oct); was 35°. Imagery: W–E channel south of Himandhoo. |
| `fushifaru-kandu`, `fushifaru-giri` | Lhaviyani | **215°, 217°** | rim-derived | — | `east` | Set as pass / channel thila by hand (31 Oct); were 299°. Imagery: ocean NE, lagoon SW. |
| `maamigili-kandu` | South Ari | **351°** | rim-derived | — | `south` | Set as a pass by hand (31 Oct); was 346°. |
| `dhevana-thila` | Gaafu Alif | **90°** | override | — | `inside` | Estimate, low trust. Thila 3.7 km inside Huvadhoo's west rim, past the 3 km reach of a rim normal, no pass. 90° (due east, into the lagoon) is an eye estimate; the nearest stretch of rim, to the north-west, faces about 137°, so treat this one as ±45°. |
| `marcs-dream` | Addu | **155°** | override | — | `north` | Estimate, low trust. Lagoon reef 1.0 km inside the north rim, no pass of its own; takes nearby Maa Kandu's flow (rim-derived 154°). Its own rim normal within 3 km is 165°, inside the ±15° of a measurement. |
| `maaya-thila` | North Ari | **200°** | heuristic | 210° | `inside` | Heuristic. Patch reef or thila in the middle of Ari's lagoon; no pass to measure. |
| `fesdhoo` | North Ari | **90°** | heuristic | 75° | `west` | Heuristic. Patch reef or thila in the middle of Ari's lagoon; no pass to measure. |
| `fesdu-wreck` | North Ari | **90°** | heuristic | 75° | `west` | Heuristic. Patch reef or thila in the middle of Ari's lagoon; no pass to measure. |
| `himandhoo-thila` | North Ari | **90°** | override | 50° | `west` | Measured, ±15°. West-to-east gap between two reefs, ocean to the west. |
| `halaveli-wreck` | North Ari | **236°** | heuristic | 250° | `inside` | Heuristic. Patch reef or thila in the middle of Ari's lagoon; no pass to measure. |
| `kudarah-thila` | South Ari | **280°** | heuristic | 300° | `east` | Heuristic. Deep open water at a channel mouth; no pass to measure. |
| `broken-rock` | South Ari | **294°** | rim-derived | 300° | `east` | Rim-derived. Canyon in the Dhigurah pass. |
| `rangali-madivaru` | South Ari | **92°** | rim-derived | 85° | `west` | Rim-derived. |

Summary: 14 overrides (7 measured, 3 low-trust estimates, 4 pinned), 9 rim-derived (8 rows), 9 heuristic. Not in the table: the 11 Fuvahmulah pins (31 Oct) all have overrides measured on imagery, because the island coastline is their rim and its two coasts' normals cancel (see 3.8). Measured values are read by eye from Esri World Imagery, so treat them as ±15°. The nine heuristic sites have no channel axis to measure; see 3.9.

### 3.7 Stage A1 Implementation Steps (override + guardrail)
1. **Satellite Ruler Measurement**:
   - Inspect satellite imagery for the 7 discrepant channels and record exact centerline azimuths.
2. **Update `lib/bearing.ts`**:
   - Check `site.inwardBearingDeg` first. If present and finite, return it with source `override`.
   - If missing, execute the existing mate-centroid / ocean fallback heuristic (source `fallback`) until A2 lands.
3. **Update Tests (`lib/bearing.test.ts`)**:
   - Add unit tests verifying that explicit `inwardBearingDeg` is prioritized when provided.
   - Assert fallback behavior remains intact for unseeded or user-added sites.
4. **Seeded-data sanity test (new, guards future sites)**:
   - For every site in `data/sites.json`, assert the resolved bearing points from the rim into the lagoon (e.g. the point 1 km along the inward bearing is inside the atoll rim polygon, the point 1 km along the outward bearing is outside). A newly added site with a bad bearing fails CI.
   - Sites on internal thilas (`rimFacing: "inside"`) are exempt or use a looser check.
5. **Verify Replay & Backtest (`npm test`, `lib/replay.test.ts`)**:
   - Run replay evaluation, paying special attention to the Vaavu June–August reports under the $+0.86 \to -0.76$ nudge shift.

### 3.8 Stage A2 Implementation Steps (rim-derived default)
1. **Rim data**: each atoll already has a `rimSourceUrl` (OpenStreetMap way). Fetch each polygon once, simplify it, and store it in-repo (e.g. `data/rims.json`). Do not fetch at request time. Assess coverage first: confirm every current atoll has a usable closed polygon.
2. **Algorithm**: find the nearest rim segment to the site; take its normal pointing into the polygon interior. Return source `rim-derived`.
3. **Known limits**: a rim normal only approximates flow in a trench. It is poor for internal thilas and for passes that cut the rim obliquely. Those keep overrides. Compare A2 output against the 25-site audit table and use overrides wherever the difference exceeds ~30°.
4. **Cheaper stopgap** if rim data is unusable: one `lagoonLat` / `lagoonLon` per atoll (audit Option B). Wrong for elongated atolls but better than the centroid of dive pins.
5. **New-site workflow**: adding a site to an existing atoll needs no bearing work. Adding a new atoll needs its rim polygon added, and the sanity test in 3.7 step 4 will fail until it is.
6. **UI trust marker**: surface `BearingSource`; render `fallback` arrows as low-trust.

**A2 result (implemented)**: `data/rims.json` holds the six OSM outlines; `lib/rim.ts` averages inward normals of rim segments within 1.5 km of the pin and only applies when the pin is within 0.8 km of the rim. Order is now override, then rim-derived, then the legacy heuristic (`resolveBearing`). Against the measured sites the rim normal was within ~12° for Kandooma, Rasdhoo, Miyaru, Kuredu and Devana. It would have regressed four previously-fine sites (Fotteyo 134°, Kuda Faru 60°, Hp Reef 51°, Embudhoo 28°), so those are pinned to their previous heuristic output (298, 155, 271, 216) and behave exactly as before. (Kuda Faru is rim-derived since model 47, 21 Dec 2026.) Internal thilas and pins more than 0.8 km from the rim stay on the heuristic (11 sites). Kuda Giri was on the wrong heuristic value (357°) and now has an estimated override (see the 3.6 table). The seeded-data sanity test lives in `lib/rim.test.ts`; Fotteyo is exempt because the OSM outline is a thin spike at Vaavu's east tip. (Since model 40, 8 Dec 2026, Fotteyo is rim-derived (151°) and no longer exempt: the pin is on Vaavu's north rim, and 298° ran along it.) *Since then* (31 Oct, model 19): `data/rims.json` holds 18 outlines, adding Thaa, Laamu, Huvadhoo (one outline, split into Gaafu Alif and Gaafu Dhaalu) and Fuvahmulah's island coastline. `farikede-faru`, `farikede-plateau` and `kudhu-falhagando` sit 1 to 2.5 km south of the island on the Farikede reef plateau, outside the coastline ring, so a 1 km step along their bearings stays outside it; they are exempt from the sanity test (`THIN_OUTLINE_SITES` in `lib/rim.test.ts`). The UI trust marker for `BearingSource` and the removal of the `?? 0` in `lib/nowcast.ts`, open at the time, were done later (§6, Phases 1a and 1b).

---

### 3.9 Findings Log

- **Remaining fallback sites (2026-09-29)**: imagery review of the ten sites still on the heuristic found one real pass, Himandhoo Thila (now an override, 90°). The other nine have no channel axis to measure. Banana Reef, Nassimo Thila and Kuda Haa are in open lagoon water 1.8 to 2.3 km inside the North Malé east rim. Fish Head, Maaya Thila, Halaveli Wreck, Fesdhoo and Fesdu Wreck are patch reefs and thilas in the middle of Ari's lagoon. Kudarah Thila is in deep open water at a channel mouth (since 23 Dec 2026 a channel thila on the rim's normal, reading the Dhigurah opening it lies in). For these, "inward" is only the direction the atoll edge faces the lagoon, which feeds the arrow heading, the nudge sign and the seaward sample point. They stay on the heuristic with outlined arrows rather than getting numbers that look measured. The audit's ~15 degree accuracy claim for them still stands as an estimate. If one matters, a diver's knowledge of the flow beats imagery.
- **Strength bands and why most sites looked alike (2026-09-29).** Sites mostly showed only "too strong" and "slack", or "strong" and "too strong". Two mechanisms, measured over 60 days at all 25 sample points:
  - *Flat runs.* A rule gave every hour of a run the run's peak band, with only the turn as slack. Of 5,437 runs of 4+ hours, 100% showed a single non-slack band. The model already computed a natural ramp (for example `mmSTTSm`, mild to strong to too strong and back) and then discarded it.
  - *Saturated channel factor.* The narrowness factor was measured against Vaadhoo Kandu (5 km x 400 m, 2,000,000 m2), an inter-atoll channel. The seven sites with published dimensions (15,000 to 67,500 m2) all hit the 2.5 cap, so their peak band was "too strong" 93 to 98% of the time and never "strong" or "slack". The other 17 sites default to 1.0. So the band followed which sites had dimensions on file, not the physics. Any channel under about 146,000 m2 saturated.
  - *Change (branch `feat/graded-strength`).* Each hour keeps its own band. The reference area is now the median measured pass (31,500 m2), so passes are compared with each other and only the narrowest get a boost. Report pull is now relative: a report moves later hours by how far it differed from the model at its own hour, so a report that agrees changes nothing (an absolute pull would drag every hour of a ramp toward that one hour's band). Sites with dimensions went from 66% "too strong" to 15% of running hours; the average number of distinct bands per 24 h went from 1.6 to about 2.0.
  - *Not validated.* Nothing here shows the bands are right, only that they now vary as a tide does. The band thresholds (range 0.35, 0.6, 0.85 m; slope thirds) and the 0.35 exponent are unvalidated heuristics. The published dimensions themselves are unverified: several cite dive-operator pages, and the Copernicus paper cited for Kandooma, Miyaru and Fotteyo lists only Vaadhoo and Hani channels as far as could be read. Confidence still compares a report's strength with the forecast for the hour being scored; with graded hours that agreement is harder to reach, and `adversarial-stress-m3-invariants` 3.1 ("high confidence with 5 agreeing reports") already failed before this change (that script was later folded into `adversarial-stress-m3-suite`, and the stress scripts were removed in Nov 2026 with the challenger tests).
- **Benchmark reports are fixtures, not observations (2026-09-29, retracts the entry below).** `data/benchmark-reports.json` holds 51 curated scenarios (`scenarioId: SC-CANON-FLOOD`, canned notes such as "hammerhead point"); `PROJECT.md` calls it a "Benchmark Fixture Dataset". The live store has 0 real reports. So there is no ground truth for direction, strength, timing, or confidence. The "91% directional accuracy" only shows the model reproduces the curated scenarios (direction is "rising tide means incoming", and the scenarios agree with it). Nothing scored against these files, including the Vaavu comparison below, is evidence about forecast quality.
- **Ocean-current investigation (2026-09-29).** Sources and a 60-day analysis (Aug to Sep 2026, all 25 sample points, using the repo's own model code):
  - *What the variable is.* Open-Meteo's docs say `ocean_current_*` considers "Eulerian, Waves and Tides" on a 0.08 degree (about 8 km) grid, hourly, from Meteo-France SMOC. SMOC's total current is the ocean-model current plus Stokes drift plus tidal currents from FES2014. Rasheed et al. 2021 (Ocean Science 17, 319) find currents in deeper Maldivian waters mainly tide-driven, above 2 m/s in channels and rim gaps.
  - *Sea level* is almost pure tide: five constituents (M2, S2, N2, K1, O1) explain 94 to 95% of its variance at every point.
  - *The current* is very unevenly tidal. The tide explains 93% of the east-west current at the Vaavu cell and Embudhoo (M2 semi-major 0.40 to 0.48 m/s) and only 3 to 10% at Himandhoo, Kuredu and Banana Reef, where the tidal current is tiny.
  - *A real monsoon drift exists in the residual.* The 25-hour mean of the current points east (within 45 degrees) 74% of the time, matching the SW monsoon, but its median speed is about 0.17 m/s, roughly half of the seasonal curve's 0.35 to 0.43 m/s. The curve in `lib/seasonal.ts` is only a fallback for hours with no API value, so it does not run in normal operation.
  - *The deployed nudge mostly is not drift.* It projects the hourly total current, tide included, onto the inward bearing. That component is unrelated to the tide slope at zero lag (correlation averages -0.07, signs agree 48% of the time) and about -0.5 at strongly tidal cells. Effect on strength versus the nudge off, share of non-slack hours moved up / down: as deployed 8% / 12%; drift only (tide removed) 4% / 8%; the seasonal curve 27% / 40%. At the Vaavu trio the deployed nudge moves 33 to 36% of hours down and 5 to 9% up, which is a tide-phase artifact that weakens both flood and ebb.
  - *The data is coarser than the bearing work assumed.* Each request snaps to a 1/12 degree cell whose centre averages 3.5 km from the requested point, so the "3 km seaward" offset is smaller than the grid. 25 sites use 20 cells. Miyaru, Devana and Alimatha get identical series, so the model cannot separate their tide phases. The bearing fixes changed the data cell for 7 of 25 sites only.
  - *Not established.* Whether the nudge helps or hurts (no ground truth). The NE monsoon (data is Aug to Sep only). How an 8 km cell relates to a pass a few hundred metres wide. All correlations are at the cell, not in the pass.
  - *Decision (2026-09-29):* the strength nudge now uses the tide-removed drift, the 25-hour vector mean of the current (`currentForNudge` in `lib/forecast.ts`), instead of the hourly total current. Over the same 60 days and 25 sites it moves 4% of non-slack hours up and 8% down versus the nudge off, against 8% and 12% before. `NUDGE_SOURCE` (`"drift"` or `"off"`) is a one-line switch; `"off"` changes 0% of hours and would need four nudge-asserting tests updated. This is a hypothesis, not a validated improvement: with no real reports there is nothing to score it against. Revisit when real reports exist, and compare drift, off, and the old hourly current on them.
- **Vaavu monsoon-nudge check (2026-09-29). RETRACTED, see the first entry above.** Kept for the record of what was done. It compared model strength for the Vaavu passes under the old and new bearings against the curated benchmark scenarios, and it described the nudge as driven by the SW-monsoon curve. Both were wrong: the scenarios are not observations, and the nudge is fed by the hourly API current (tide included), not the curve. What still stands: moving Miyaru from 126 to 280 degrees and Alimatha from 118 to 250 degrees changes no direction (the nudge never flips direction), and lowers modelled incoming strength by one to two bands under the hourly current.

## 4. Stage B: Monsoon Through-Flow Modeling (shipped, §4.5–4.10)

§4.0–4.4 are the original, more cautious plan. What shipped is in §4.5 onwards, and the 4.0 reports gate was replaced by the owner's experience (§4.5).

### 4.0 Entry Gates (all must hold before starting)
1. **Rim sign fixed and tested** (see 4.2). As originally written the coupling was inverted. *Status: text corrected, no code or test yet.*
2. **Real drift input.** `getMaldivesMonsoonDrift` in `lib/seasonal.ts` is a hard-coded seasonal curve used only when Open-Meteo hourly current is missing. Calibrating on it means fitting to the calendar, not to an independent signal. Confirm the Open-Meteo current fields are populated and used before calibration; otherwise the "$V_{\text{ocean}} \ge 0.25$ m/s" filter selects almost every May–Oct and Dec–Mar report. *Status: not met. The API value is a total current (ocean model plus Stokes drift plus FES2014 tide), so it is not a drift signal as it stands. A drift can be recovered by taking the 25-hour mean, which shows an eastward monsoon signal of about 0.17 m/s, half the curve's speed (see 3.9). Untested: reliability inside passes, and the NE monsoon.*
3. **Enough reports.** Count reports per rim class in `data/store.json` / `data/replay.json`. Three free parameters over ~500 grid points will overfit a small set. Set a minimum (e.g. ≥ 30 reports per rim class, with a held-out split) and do not start below it. *Status: not met at all. The live store has 0 real reports. The 51 in `data/benchmark-reports.json` are curated fixtures, not observations (see 3.9).*
4. **Stage A merged**, so calibration runs on correct bearings. *Status: met.*

### 4.1 Objective
Incorporate physical open-ocean current drift ($\vec{V}_{\text{ocean}}$) and atoll hydraulic head into the existing relative strength and direction pipeline, allowing strong monsoon flow to overpower weak tidal draw in leeward passes.

### 4.2 Integration with Existing Strength Pipeline (No Conflicting Velocity Systems)
Instead of introducing arbitrary absolute velocity thresholds ($0.1 / 0.5\text{ m/s}$), through-flow is expressed as an **equivalent tidal slope contribution** ($\Delta S_{\text{throughflow}}$ in meters of residual head per hour):

$$\Delta S_{\text{throughflow}} = \beta \cdot \frac{V_{\text{ocean}}}{V_{\text{sat}}} \cdot \left[ \cos(\theta_{\text{ocean}} - \theta_{\text{axis}}) + F_{\text{rim}}(\theta_{\text{ocean}}, \text{rimFacing}) \right] \cdot S_{\text{ref}}$$

Where:
- $S_{\text{ref}}$: **Primary Calibration Parameter** (nominal reference spring tidal slope in m/hr, initial search space $[0.02, 0.08]$).
- $V_{\text{sat}} \approx 0.75\text{ m/s}$ (saturation ocean current velocity).
- $\beta \in [0.1, 0.5]$ (empirical atoll transmission coefficient).
- **Atoll Rim Coupling Function ($F_{\text{rim}}$)**:
  $\theta_{\text{ocean}}$ is the direction the water is moving **toward** (the `seasonal.ts` convention: SW monsoon = $90^\circ$, eastward). Let $\theta_{\text{normal}}$ be the outward-facing rim normal ($0^\circ$ for `north`, $90^\circ$ for `east`, $180^\circ$ for `south`, $270^\circ$ for `west`).
  > **Sign correction**: the original draft treated a rim as windward when $\cos(\theta_{\text{ocean}} - \theta_{\text{normal}}) > 0$. With a "toward" heading that is backwards: eastward water moving past an east rim is leaving the atoll, and it piles up against the **west** rim (normal $270^\circ$, cos $= -1$). A windward rim is one whose outward normal points **against** the flow, i.e. $\cos(\theta_{\text{ocean}} - \theta_{\text{normal}}) < 0$. This also matches the Stage A nudge, where SW-monsoon drift opposes flood on the east-rim Vaavu passes.
  - Windward rim ($c = \cos(\theta_{\text{ocean}} - \theta_{\text{normal}}) < 0$): $F_{\text{rim}} = +|c|$ (pushes water into lagoon).
  - Leeward rim ($c \ge 0$): $F_{\text{rim}} = -\lambda \cdot c$ (hydraulic head forces water out).
  - Add a unit test with both monsoon headings on all four rim facings before any calibration.
  - Sheltered internal thilas (`rimFacing === "inside"`): $F_{\text{rim}} = 0$.
- Net Effective Slope: $S_{\text{net}} = S_{\text{tide}} + \Delta S_{\text{throughflow}}$.

**Direction & Strength Determination**:
- If $|S_{\text{net}}| < \text{SLACK\_SLOPE\_M}$ ($0.015\text{ m}$): Current is `slack`.
- If $S_{\text{net}} \ge \text{SLACK\_SLOPE\_M}$: Direction is `incoming` (heading $\theta_{\text{axis}}$).
- If $S_{\text{net}} \le -\text{SLACK\_SLOPE\_M}$: Direction is `outgoing` (heading $\theta_{\text{axis}} + 180^\circ$).
- Strength is determined by passing $|S_{\text{net}}|$ directly into the existing `hourlyStrength` function.

### 4.3 Concrete Calibration Methodology
To avoid ungrounded free constants:
1. **Calibration Dataset**: Extract all diver reports from `data/store.json` and `data/replay.json` that occurred during peak monsoon conditions ($V_{\text{ocean}} \ge 0.25\text{ m/s}$).
2. **Multi-Parameter Grid Search Procedure**:
   - Parameter sweep:
     - $\beta \in [0.05, 0.50]$ (step $0.05$)
     - Leeward attenuation $\lambda \in [0.3, 0.8]$ (step $0.1$)
     - Reference slope $S_{\text{ref}} \in [0.02, 0.08]$ (step $0.01\text{ m/hr}$)
   - Objective function: Maximize Directional Concordance Rate ($R_{\text{dir}} = \frac{\text{correct directions}}{\text{total reports}}$) while keeping Slack Timing Error within $\pm 45\text{ min}$.
3. **Rollback & Feature Flag Strategy**:
   - Add a configuration flag in [`lib/forecast.ts`](lib/forecast.ts): `enableThroughflowReversal: boolean`.
   - If Stage B testing shows improved concordance in Vaavu/South Malé but regressions in Ari Atoll, the flag can be scoped per atoll (`enabledAtolls: string[]`).

### 4.4 Acceptance Bar for Stage B
- **Benchmark Gate**: Total directional accuracy across all report replays in `lib/replay.test.ts` must **not decrease** relative to Stage A.
- **Direction Flip Guardrail**: If through-flow reverses the tidal direction ($S_{\text{net}} \cdot S_{\text{tide}} < 0$), `confidenceFor` must cap confidence at `"medium"` unless $\ge 2$ concordant diver reports confirm the reversal.
- **Deliberate Test Retuning**: All existing test assertions that hardcoded `slope > 0 ==> incoming` must be updated intentionally to test the coupled through-flow contract.

---

### 4.5 As shipped (2026-10-01)

The owner saw the live map showing every channel in the country running the same way at the same hour: the model treated each atoll as a bowl filling and emptying through all its channels at once. Their experience, which replaced the reports gate (§4.0, gate 3):

- The monsoon side decides a channel's direction and the tide adjusts it. Channels facing the monsoon current run in, the far side runs out. Near high and low water the current slackens or briefly reverses, more at spring tides.
- On the side facing the current, incoming holds most of the day.
- NE monsoon (about Dec–Apr): east-side channels run in, west-side out. SW monsoon (about May–Nov): the reverse.

The model (`lib/forecast.ts`) is the §4.2 idea with one free constant and no rim-facing term:

    S_net = S_tide + K · F_inward

- `F_inward` is `monsoonInwardFlux`: the 25-hour mean drift at the site's sample point (gate 2's recovered drift), projected on the channel's inward axis. It is positive when the drift runs the same way as water entering, so a channel facing the current runs in. The sign table (NE and SW × east and west rims) is a test (gate 1).
- Direction is the sign of `S_net`. Strength is graded on `|S_net|` with the existing ramp. The day's envelope is the tide's range plus the range a tide would need to run that much faster (extra slope × 12.42/π). The strength nudge (`NUDGE_BAND`) is retired.
- Phase and speed fits, the report pull and confidence all read the net flow. New reports save their through-flow (`throughflowM`). Older reports count as having none.

**Calibration** (`npm run throughflow-calibrate`, 173 rim sites, cached Open-Meteo series around 30 Sep 2026, end of the SW monsoon): the median drift along the axis was 0.09 m/s on sites facing the current and 0.11 m/s facing away; the median steepest tide slope was 0.23 m/h.

| K (m/h per m/s) | 0 | 0.3 | 0.5 | 0.6 | **0.7** | 0.8 | 1.0 |
|---|---|---|---|---|---|---|---|
| Facing the current: hours running in | 49 % | 61 % | 69 % | 73 % | **75 %** | 78 % | 85 % |
| Far side: hours running out | 51 % | 63 % | 71 % | 75 % | **78 %** | 81 % | 86 % |

K = 0.7 meets "most of the day" on this data. In peak monsoon the drift is roughly twice as strong, so facing channels will run in about 90 % of hours, still reversing briefly around spring-tide turns. This is a one-parameter calibration against the owner's description, not a fit to reports; revisit it once real reports exist (Stage C).

**Benchmark** (curated scenarios written for the tide-only model, so not a gate): direction 91.3 % → 84.8 %, slack timing 20 → 95 min, false-high 0 %. Through-flow moves the turns away from high and low water on purpose, and the scenarios assume slack at high and low water everywhere.

**Open at the time:** the per-rim hydraulic head term (`F_rim`, §4.2), since shipped from the ocean model's sea levels as the head across the atoll (§4.8). Neighbouring channels that run opposite ways (§5.1) still need reports.

### 4.6 Along-reef flow at outer walls (2026-10-01)

The owner pointed out that an outer wall with an island or unbroken reef behind it (Cathedral, Vaadhoo Caves) cannot have a current running into or out of the atoll: water cannot cross the land. Their experience:

- Along the open outer wall the current runs parallel to the reef, as one continuous stream along the whole flank, not splitting at a midpoint between channels. It turns with the tide, and the monsoon drift biases it one way.
- Within a few hundred metres of a channel mouth the channel's draw takes over: the flood is pulled round the corner into the pass, the ebb plumes out of it.

**Which sites** (`flowsAlongReef` in `lib/site-type.ts`): `outer-reef` sites, except "Corner" dives and walls within 0.8 km of a pass pin in the same atoll. Those keep the across-rim model.

**Model** (`alongReefHours` in `lib/forecast.ts`): the hourly Open-Meteo current at the sample point (SMOC: FES2014 tide + drift + Stokes), projected on the reef heading (inward bearing + 90°). It is split into the 25-hour mean (drift) and the rest (tidal stream):

    v = G · (v_hour − v_drift) + v_drift,   G = ALONG_REEF_TIDE_GAIN = 3

"incoming" means toward the reef heading, "outgoing" the other way; the UI shows the compass point ("Running NE") in a neutral colour. Strength bands on |v|: slack < 0.15, mild < 0.5, strong < 1.0, too strong above (very strong from 1.3 since §4.9). Confidence is always low and reports do not pull it yet.

**Calibration** (`npm run along-reef-calibrate`, 92 walls, cached series around 30 Sep 2026):

- The raw projected current did not pass the first gate: a median of 1.5 turns a day, one way 82 % of hours. The drift hides the tide.
- The tidal part alone turns 3.3 times a day (quartiles 3.3 / 3.3 / 4.0) and follows the sea level (median |r| 0.58, mostly 0.6–0.9). It runs fastest around high and low water, as a progressive wave along the flank would. Neighbouring walls set the same way at the same hour, so it gives the owner's continuous flank stream without a split point.
- The gain sets how much the tide outweighs the drift. The owner chose ×3:

| G | 1 | 2 | **3** | 4 |
|---|---|---|---|---|
| Walls turning at least twice a day | 40 of 95 | 51 | **68** | 81 |
| Median share of hours running one way | 83 % | 72 % | **67 %** | 63 % |

At ×3 the bands fall slack 35 %, mild 44 %, strong 19 %, too strong 3 %. Strong drift (Addu, 0.4–0.7 m/s) still holds some walls one way for days, which the owner expects. No observations back G or the bands yet; reports are what correct them (Stage C).

**Gain cut for strong tidal cells (model 26, 20 Nov 2026).** The anomaly sweep found Kudarah (South Malé) very strong in 51 % of the week's hours. Its sample cell, the one sea cell in the gap toward Vaavu, already resolves a clean semi-diurnal stream of up to 1.3 m/s (spread 0.59 m/s, eight times the median wall), so ×3 gave 3–4 m/s. The owner asked to fix it. The gain is now cut so the gained tidal spread stays within 0.75 m/s (what the strongest other walls reach at ×3), never below 1 (`alongTideGain`). Kudarah: very strong 11 %, like the South Ari walls; no other wall changes by more than a point.

### 4.7 Model review (2026-10-01)

A full review of the model after through-flow and along-reef flow, checked against the marine cache (337 series around 30 Sep, near spring tide) and the live map at 07:29 on 1 Oct (mid-ebb).

**Fixed (model version /9):**

- **Gaps in the current.** An hour with too few current samples used to fall back to the seasonal curve (0.35–0.43 m/s), about 2.4 times the measured 25-hour drift (median 0.16 m/s). That made the through-flow jump at any API gap. It now takes the nearest measured drift. Only a series with no current at all uses the curve, scaled by `SEASONAL_DRIFT_SCALE` = 0.4.
- **Forecast horizon.** It was `forecast_days=3`, and the 25-hour mean drops the last 12 hours, so the forecast reached about two days ahead. It is now 7, about six and a half days. The current runs to the end of an 8-day request.
- **Wall reports keep their meaning.** A report at an along-reef site now saves `alongHeadingDeg`, the compass heading "incoming" meant. `alongReportReading` reads a report against today's heading:
  - It flips the report if the bearing has since turned round.
  - Without a saved heading it uses the bearing in the report's saved prediction from /8 on.
  - It gives no reading for reports from before /8, when "incoming" meant into the atoll.
- **Replay at walls.** Replay routes along-reef sites through `alongReefHours` and reads their reports with `alongReportReading`. The fixtures hold no wall reports, so the benchmark does not change.

`verify` needs no change: each report is scored against the prediction saved with it, under the model it was filed under.

**Open at the time, both since done:**

1. **The atoll still behaves as a bowl at mid-tide.** *Done in §4.8 (head across the atoll).*
   - Through-flow adds about 0.7 × 0.09 = 0.06 m/h; a spring tide's slope is about 0.2 m/h.
   - So near mid-tide the ocean slope decides every channel together: at mid-ebb, 180 of 196 channels were outgoing.
   - The missing term is the head difference across the atoll (§4.2 `F_rim`). The tide reaches opposite rims at different times, as the along-reef check showed (§4.6).
   - Next step: drive channels from sea level outside the channel minus sea level outside the opposite rim, with a gate that opposite rims do not all turn together.
2. **"Too strong" at every spring tide.** *Done in §4.9 (strength bands, "very strong").*
   - The 25-hour range was p10 0.76 m, p50 0.93 m, p90 1.01 m. `strengthFromRange` gives too strong from 0.85 m, so every unconstricted pass peaks too strong at every spring tide (71 channels at that hour), and the whole day is slack at neaps.
   - The thresholds should come from the Maldives range climatology and the owner's sense of how often a kandu is undiveable.

**Out of reach without new data:**

- No wind forcing beyond what the ocean model's drift carries.
- The current is the surface current, including Stokes drift, not the current at dive depth.
- Lagoon thilas use the across model at a sample point still inside the lagoon.
- Pass geometry is only width × depth.

### 4.8 Head across the atoll (2026-10-01)

The review (§4.7) found that every channel still turned together at mid-tide: each one followed its own ocean slope, and that slope is nearly the same all round an atoll. A channel runs from the higher water to the lower, the ocean outside it against the lagoon behind it, and the lagoon sits near the mean of the ocean all round the atoll.

**Model** (`lib/atoll-ring.ts`, `forecastHours`):

    S_net = S_tide + K · F_inward + H / τ,   H = η_out − η_ring,   τ = ATOLL_HEAD_TAU_HOURS = 0.25 h

- `η_ring` is the mean residual level of 12 points spaced evenly round the outline (`data/rims.json`), each 3 km outside it, fetched like any sample point. With fewer than 9 points at an hour there is no ring level.
- `H > 0` means the ocean outside is above the lagoon, so the channel runs in.
- It applies to passes, channel thilas, corners and funnel walls. It does not apply to walls running along the reef or lagoon sites. With no ring level the site gets the model as before.
- New reports save the head round their hour (`headWindowM`); older ones count as having none.

**Calibration** (`MARINE_CACHE_DIR=<fresh> npm run atoll-head-calibrate`: 15 atolls, 81 channels, one model run on 1 Oct 2026):

- **The head is a smooth gradient.** Neighbouring channels on one rim correlate at 1.00 (median, 92 pairs). The head differs by 0.5 cm RMS along a rim and 3.8 cm across the atoll.
- **It is tidal:** 95 % of its variance is at M2, S2, K1 and O1.
- **It is small.** |H| has a median of 1.1 cm and a p90 of 3.6 cm. An earlier estimate of 6.5 cm mixed series from different model runs. The ocean model barely resolves the atolls, so its tide passes over them almost as over open sea, and this is the open ocean's gradient. A real rim blocks the flow, so the real head is likely larger. A small τ stands in for that.

| τ (h) | ∞ (before) | 1 | 0.5 | **0.25** | 0.15 | 0.1 |
|---|---|---|---|---|---|---|
| Opposite rims run opposite ways, mid-tide | 4 % | 4 % | 6 % | **27 %** | 45 % | 54 % |
| Channels running the majority way at once | 86 % | 85 % | 84 % | **79 %** | 73 % | 72 % |
| Facing the current: hours in | 70 % | 69 % | 70 % | **68 %** | 66 % | 63 % |
| Far side: hours out | 85 % | 86 % | 87 % | **86 %** | 82 % | 77 % |
| Too strong | 18 % | 18 % | 19 % | **21 %** | 28 % | 28 % |

The planned gate asked for an effect at τ ≥ 0.5 h, and it did not pass. The owner chose 0.25 h: a quarter-hour lag is plausible for lagoons with many wide passes, opposite rims part ways for about a quarter of mid-tide hours, and the monsoon pattern holds. τ is a judgement, not a fit; reports from both sides of an atoll should set it (Stage C).

### 4.9 Strength bands (2026-10-01)

The review (§4.7) found "too strong" at every channel without measured dimensions on about a third of days: it started at a 0.85 m effective range, and the daily range over 1 Jul – 7 Oct 2026 was p10 0.39, p25 0.54, p50 0.74, p75 0.87, p90 0.93, max 1.11 m. The owner: channels are very rarely undiveable. That depends on the diver, and the flow can be very strong, especially January to March.

**Changes:**

- **The top band is shown as "very strong"** (still the red stop colour; stored as `too_strong`), describing the flow rather than whether it can be dived.
- **Channels (`RANGE_BANDS_M`):** slack below 0.25 m effective range, mild below 0.6, strong below 2.0, very strong from 2.0. Neap days peak mild and most days peak strong. A spring tide alone tops out strong; very strong takes the monsoon push, the head across the atoll or a narrow channel on top.
- **Walls (`ALONG_REEF_BANDS_MS`):** very strong from 1.3 (was 1.0).

**Calibration** (`npm run strength-calibrate`): 92 past and 7 forecast days, 1 Jul – 7 Oct 2026 (SW monsoon), for 81 channels and 92 walls. The full model runs in eight-day pieces, as the app does.

| Channel bands (slack / mild / strong, m) | Hours slack | mild | strong | very strong | Channel-days peaking very strong |
|---|---|---|---|---|---|
| before: 0.35 / 0.6 / 0.85 | 9 % | 36 % | 32 % | 23 % | 73 % |
| 0.25 / 0.6 / 1.3 | 9 % | 43 % | 39 % | 9 % | 28 % |
| 0.25 / 0.6 / 1.7 | 9 % | 45 % | 42 % | 3 % | 10 % |
| **0.25 / 0.6 / 2.0** | **9 %** | **46 %** | **44 %** | **1 %** | **3 %** |
| 0.25 / 0.6 / 2.3 | 9 % | 46 % | 44 % | 0 % | 1 % |

At 2.0 the very-strong days fall almost all on channels facing this monsoon's current (Gangehi Kandu, Ziyaarai Thila, Kuda Thila, Kurali Kandu, Madi Thila), which is the monsoon-driven pattern the owner describes.

| Wall bands (very strong from) | 1.0 (before) | **1.3** | 1.6 | 2.0 |
|---|---|---|---|---|
| Hours very strong | 2 % | **1 %** | 0 % | 0 % |
| Wall-days peaking very strong | 12 % | **4 %** | 2 % | 1 % |

**Not checked:** January to March. The marine API gives at most 92 past days, so the NE monsoon cannot be checked until it comes. If channels facing the NE current reach very strong far more or less often than the owner sees, that is the place to adjust.

### 4.10 Lagoon flow (2026-10-01)

115 of 288 sites are inside the lagoon. Until now they used the channel model at a sample point still inside the lagoon, so every one said "incoming" on the rising tide: the bowl again, and "incoming" means nothing for a thila mid-lagoon. The owner: on the flood, water spreads into the lagoon from the rim and channels, so a thila runs away from the nearest rim or channel, and back toward it on the ebb. The monsoon drift crosses the lagoon from the side facing the current. Lagoon thilas are usually weaker than the channels, mild to strong, but those near a channel can be as strong; very strong is rare.

**Model** (`lib/lagoon-flow.ts`): the lagoon current is the water exchanged through the rim's openings, spreading from or drawing toward each one (2-D sources):

    u(site) = Σ_k q_k · w_k · (site − p_k) / (2π |site − p_k|²)  +  sink

- **The porous rim:** the 12 ring samples on the outline plus the midpoints between them, each standing for its share of the perimeter. `q` is the channel model's net flow there (tide slope + through-flow + head across the atoll) along the outline's inward normal.
- **Channels:** each across-rim dive site (pass, channel thila, corner) is an extra opening, with its own net flow and weight `CHANNEL_WEIGHT_KM` = 2 km. (Since model 46 the openings are the reef gaps of `data/openings.json`, each by its width, run on the pins in it; each gap's width taken off the rim beside it; see FORECAST_MODEL.md § Lagoon flow. The bands below were refit for them to 0.015 / 0.13 / 0.29, keeping each band's share of hours on the same 99 days.)
- **The sink:** the same water rises or falls evenly over the lagoon area, taken from a grid of cells inside the outline. The first gate run showed it is needed: openings spread evenly round a closed rim give no flow inside at all (2-D sources on a ring cancel there). Without it, filling vanished and only the cross-lagoon drift was left.
- **Display:** each site's flow is projected on its main axis (the principal axis of its hourly flow) and shown as a compass direction, as along a reef. Reports at lagoon sites save that heading (`alongHeadingDeg`). Confidence stays low.
- **Fallback:** an atoll with no outline or ring yet keeps the channel model.

**Calibration** (`npm run lagoon-calibrate`): 99 days (1 Jul – 7 Oct 2026, SW monsoon), 13 atolls, 115 lagoon sites, 81 channels, `CHANNEL_WEIGHT_KM` = 2.

- **Turns with the tide:** a median of 2.6 turns a day along the main axis (p25 1.7).
- **Flood spreads inward:**
  - Thilas within 3 km of the rim run away from it on 69 % of mid-flood hours. Without the sink it was 48 %, which is chance.
  - With the head across the atoll left out it would be 85 %. The owner chose to keep the head, so the lagoon carries what the channels show: water crossing from channels running in to channels running out pulls some thilas toward a rim on the flood.
- **The monsoon shows:** the 99-day mean lagoon flow heads east in 12 of 13 atolls, with the SW monsoon.
- **Same direction at once:** sites across one lagoon mostly point the same way at once (0.91 on a 0–1 scale). That is because lagoon dive sites cluster near one rim (e.g. North Malé east), not a flaw. The planned gate on this did not pass, and the owner accepted the reading.
- **Bands** (`LAGOON_BANDS`: slack 0.02, mild 0.2, strong 0.55, on the openings before model 46; refit to 0.015 / 0.13 / 0.29 for the reef-gap openings, keeping each band's share of hours): hours are slack 10 %, mild 71 %, strong 18 %, very strong under 1 %, against 44 % strong for channels. Very strong is reached on 2 % of lagoon-days. Thilas 1–2 km from a channel (Long Reef, Ilkka Reef, Maagiri Thila, Chicken Island) peak strong on a typical day. A first cut with mild below 0.15 gave 32 % strong hours. A local check then showed more lagoon sites strong than channels at the same hour, so mild went up to 0.2.

**Islands close the rim (model 26, 20 Nov 2026).** A forecast sweep in the week of 20 Nov found Addu's lagoon sites strong and one way for the whole week (Gan Inside strong 88 % of hours, never turning). The equatorial (Wyrtki) jet ran about 0.85 m/s east past Addu, and the porous rim let it in along the west side, through Hithadhoo, Maradhoo and Feydhoo, which with Gan are one chain of islands and causeways: the three west ring samples carried a mean inflow of 0.45–0.56 m/h against a tidal swing of about 0.17. Each rim opening now counts only the share of its stretch with no island within 1 km behind the edge (`lib/rim-land.ts`). Addu's lagoon sites go mild and the north ones turn with the tide again; elsewhere lagoon sites lose some strong hours (20 % → 13 % that week) as island-backed rim stops feeding the drift in, nearer the 18 % this calibration set. `npm run lagoon-calibrate` builds its openings the same way now; it has not been rerun.

**Reports:** lagoon reports from before this model meant into or out of the atoll and have no reading along the new axis. Replay leaves lagoon sites out, since it has no data for the lagoon's openings. This drops Alimatha's six fixture reports, and the benchmark scores 30 reports.

### 4.11 Strait walls: Vaadhoo Kandu (2026-10-01)

The owner reviewed Vaadhoo Caves, Coral Garden (South Malé) and Vaadhoo House Reef, which had been forecast as ordinary outer walls running along the reef. Vaadhoo Kandu is an inter-atoll ocean strait: about 5 km wide and 300–400 m deep, between shallow rims, carrying the ocean between east and west. Its walls are drift dives along that conduit. The owner's account:

- **Which way:** the monsoon sets the main direction: west in the NE monsoon (Iruvai, about Dec–Apr), east in the SW (Hulhangu, about May–Nov). The semi-diurnal tide crosses the archipelago eastward, so the flood pushes east and the ebb pulls west. In the SW monsoon a flood makes it rip east; on the ebb it weakens, slacks or briefly turns west around peak spring ebbs. In the NE monsoon the ebb supercharges the westward set and the flood brakes it.
- **How strong:** faster than open ocean, because the gap funnels swell and tide like a venturi. Mild days run 0.8–1.5 kn (0.4–0.8 m/s). Spring tides with peak monsoon run 2.0–3.5+ kn (1.0–1.8 m/s); at Vaadhoo Caves drifts can be impossible to stop in. The wall model's strong 21–29 % of hours and never very strong understated it.

**Model** (`straitHours`): a new site type, `strait-wall`, set by hand on the seven walls the owner named:
- **South Malé's north rim:** Vaadhoo Caves, Coral Garden, Vaadhoo House Reef, Velassaru Caves.
- **North Malé's south rim:** Lions Head, Old Shark Point, Hans Hass Place.

    v (m/s, east) = STRAIT_TIDE_GAIN · tide slope (m/h) + STRAIT_DRIFT_GAIN · 25-hour drift along the strait (m/s)

- **The axis** is the reef line turned to point east (`straitHeading`), so "incoming" always means running east. The page shows "Running E" or "Running W".
- **Bands** are real speeds from the owner: slack < 0.2, mild < 0.6, strong < 1.3, very strong ≥ 1.3 m/s (about 2.5 kn).
- **Excluded from the other models:** strait walls are not channels or lagoon openings (`crossesRim`), and replay leaves them out.

**Calibration** (`npm run strait-calibrate`, 99 days, 1 Jul – 7 Oct 2026, SW monsoon):

| Tide / drift gain | East hours | East at mid-flood | West at mid-ebb | Daily peak, neap / all / spring p50 (m/s) | p90 | Very-strong days |
|---|---|---|---|---|---|---|
| 4 / 2 | 74 % | 100 % | 91 % | 0.62 / 0.90 / 1.20 | 1.29 | 10 % |
| 2 / 3 | 93 % | 100 % | 21 % | 0.64 / 0.79 / 0.99 | 1.17 | 4 % |
| **2.5 / 3.5** | **93 %** | **100 %** | **23 %** | **0.76 / 0.95 / 1.19** | **1.39** | **16 %** |
| 3 / 4 | 93 % | 100 % | 24 % | 0.89 / 1.10 / 1.39 | 1.62 | 33 % |
| 4 / 6 | 93 % | 100 % | 21 % | 1.28 / 1.59 / 1.98 | 2.34 | 70 % |

With the tide weighted over the drift (4 / 2), the ebb ran west 91 % of the time: too tide-led for the owner's "slackens or briefly turns west". With the drift weighted heavily (4 / 6), neap days would already be strong. 2.5 / 3.5 fits each figure the owner gave:
- SW monsoon east (93 % of hours);
- flood east (100 %);
- ebb mostly east or slack, west on 23 % of mid-ebb hours;
- mild days about 0.76 m/s;
- spring days with the monsoon about 1.2 m/s, very strong on 16 % of days in a window that includes the July–August peak.

**Not checked:** the NE monsoon, as for every model (§4.9). The tide-pushes-east rule is the owner's; the sign of the tide term is the place to look if westward floods turn up in reports.

### 4.12 The owner's site classification (2026-10-03)

The corner review and the Vaadhoo Kandu work showed that site names and distances to the outline misclassify many sites. The owner set the kind of each site they know in North Malé, South Malé, Baa, South Ari and Faafu (pinned in `lib/site-classes.test.ts`):
- **Channel corners:** a new type, `corner`, with the channel model. Prisca Corner, Prisca Head, Meeru, Kani, Kufunadhoo, Kudadhoo and Maaddoo Corner, Balcony, Rannalhi Faru, Ramm Faru, Furana North and South.
- **Channel dives:** Cave Corner, Maldive Victory, Lankan Caves, Middle Point, Coral Garden (South Malé), Vaadhoo House Reef, Vaagili Caves, Ran Faru, Lhohi Paradise, Sundune, Kandooma Caves and Seven Stingrays. Maaddoo Giri and Embudhoo Thila (renamed from "Embudhu") are mid-channel thilas.
- **Strait walls:** Embudhoo Canyon and Cathedral are added. Coral Garden and Vaadhoo House Reef are channels.
- **HP Reef:** a curved channel, in toward 10 o'clock and out toward 5 (`outgoingBearingDeg`).
- **Confirmed lagoon:** Kings Corner and Kudadhoo Etheru Faru. Both respond unevenly to their channels, which the lagoon model does not represent.

### 4.13 Tide timing checked against gauges (2026-11-03, model 21)

The first check against measured water, not the ocean model or fixtures. UHSLC hourly gauges at Malé (108), Gan (109) and Hanimaadhoo (117), against Open-Meteo sea level at each gauge, 3 Aug to 30 Sep 2026 (584, 1,396 and 1,393 hours):

- Size: gauge ÷ model 1.02, 1.00, 0.97. The feed gets the tide's size right.
- Timing: the feed's levels match the gauges 30 to 40 minutes later at all three, most likely a time-stamp convention.
- The forward-difference slope (model 20 and before) at hour t matched the gauges' centred slope at t + 1 (r 0.991, 0.994, 0.992; same direction in 99 to 100 % of hours where the gauge moved at least 0.02 m/h) and only loosely at t (r 0.86, 0.85, 0.87; 86 to 88 %). The forecast ran about an hour early.
- Model 21 takes the change from the hour before, which on the feed's clock is the real slope centred on the hour (r 0.991, 0.995, 0.992; 99.4 to 100 %), and moves the head term half an hour to match.
- The forward difference had been kept because a centred one scored worse on the replay, but the replay is fixture scenarios, not dives. Model 21 scores 26 of 30 there (was 24).
- Malé and Gan show the same size and timing as the open-sea model, so there is no sign of a lagoon that lags the ocean much; τ stays at 0.25 h. *Since model 42 (10 Dec 2026), τ = 1 h:* the owner saw Ari's east channels run out while every other east rim ran in. The ocean model had Ari's west side 6 cm above its east on the rising tide, the east rising about an hour later with a larger range; a deep-water tide crosses the 30 km in minutes, so this is the model's ~7 km tide grid in the narrow channel between Ari and Malé, not the sea. At 0.25 h the head turned 5 to 23 % of channel hours (Ari east 17 to 21 %, the rest of South Ari 23 %); at 1 h, 2 to 8 %. The owner chose 1 h over dropping the head for channels.
- Not checked: the ocean current's own timing (no current gauge), and whether a pass's current lags its sea-level slope. Reports will tell.
- `npm run tide-check` repeats this with the latest 92 days and the model's own slope (`netFlowSeries` with no drift or head), and exits 1 if any gauge's best lag isn't 0 or r drops under 0.95. On 4 Nov 2026 (model 22, gauge data to about mid-September): best lag 0 at all three, r 0.991 / 0.989 / 0.994, sign 99.5 / 98.4 / 99.9 %, size 1.05 / 1.00 / 1.03 (Hanimaadhoo / Malé / Gan). Rerun after any change to the slope or when the feed changes.

### 4.14 A harmonic tide tuned to the gauges (2026-12-17, model 45)

Model 21 put the feed's tide on time; this replaces it with a tide that cannot drift from the gauges. The feed's tide is FES2014 inside an ocean model: its constants are fixed, but the series is re-run daily with its own mean and weather, so the same hour differs between runs and between pins in one cell, and its last 12 hours have no 25-hour mean.

- **Gauge fits.** Each UHSLC gauge fitted for 31 constituents over 1 Nov 2007 to 31 Oct 2026 (Hanimaadhoo 144,184 hours, Malé 163,554, Gan 164,334), least squares with one 5σ clip and refit; 5.9, 5.9 and 5.5 cm rms left over, which is surges, seasons and the like, not tide. M2: Hanimaadhoo 23.0 cm at 197°, Malé 23.4 cm at 226°, Gan 30.0 cm at 252°.
- **The feed against the gauges.** Open-Meteo's tide, fitted over 99 days at each gauge, is about 17 to 18° early on M2 (Malé 209° against 226°, Hanimaadhoo 179° against 197°, Gan 235° against 252.5°), the 30 to 40 minutes of §4.13, and 20 to 23° early on S2 and K1. Its M2 is 5 % small at Malé.
- **Across the chain.** On a 0.5° × 0.25° lattice (−1 to 7° N, 72.5 to 74° E, 119 points) the feed's M2 phase changes strongly east to west: at 3.9° N, 190° at 72.7° E and 224° at 73.75° E, about 70 minutes apart. Latitude alone between the gauges would miss that, so each gauge is carried to a point by the feed's own ratio, point over gauge, per species, and the two gauges either side are blended by latitude.
- **Leave one gauge out.** Predicting each gauge from the other two this way missed its own fit by 2.7 cm rms at Malé, 3.8 at Gan and 2.9 at Hanimaadhoo (M2 7 to 9° off, 15 to 18 minutes), against about 11 cm taking the nearest gauge as it is. A worst case: the gauges are 2.5 to 5° of latitude apart, and a pin is never further than half that from one.
- **Against the gauges, out of sample.** Constants fitted on 2014 to 2023, 16 Sep to 31 Oct 2026, gauge residual (level less 25-hour mean) and its centred slope:

| Gauge | Hours | Level rms, feed / harmonic | Slope rms, feed / harmonic | Slope r, feed / harmonic |
|---|---|---|---|---|
| Malé | 452 | 2.7 / 1.6 cm | 1.32 / 0.95 cm/h | 0.992 / 0.997 |
| Gan | 573 | 2.4 / 2.0 cm | 1.33 / 1.18 cm/h | 0.995 / 0.996 |
| Hanimaadhoo | 1,046 | 2.4 / 1.7 cm | 1.49 / 0.89 cm/h | 0.991 / 0.997 |

  The feed's best lag was its built-in half hour (model 21 already had its clock right); the harmonic's is 0 at Malé and Hanimaadhoo and 5 minutes at Gan. So the gain is in the tide's shape and size, not its timing, and what is left is mostly weather, which neither tide holds.
- **Also.** The whole week has a tide; the tide no longer moves between Open-Meteo runs or between pins in one cell (the case behind model 43's `sameChannelLevels`); a missing feed hour leaves no hole. No requests are added: the lattice and the gauges are fitted offline (`npm run tide-fit`), and a week at a point is a few thousand multiplications.
- **Kept on the feed.** The head across an atoll (site level less ring level, both from the feed: a harmonic site level against a feed ring would be a head of the two sources' difference). It is 0 in a series' first and last 12 hours.
- **Not checked.** The east–west shape: all three gauges lie between 73.15 and 73.53° E. A gauge on an east or west rim (none is on UHSLC) or diver reports of slack times would test it. Replay (fixture scenarios, not dives): directions 35 of 40 (was 34), slack 78 minutes off (was 102); with M1 and L2 on a node-only correction it read 36 and 72, one low-confidence scenario at the turn of the tide.
- `npm run tide-check` now times both tides and fails on the harmonic one. On 17 Dec 2026 (gauge data to about the end of October; the constants include those months, so this is close to in-sample): best lag 0 at all three, r 0.997 / 0.996 at Malé and Gan for the harmonic tide, 0.992 / 0.994 for the feed.

### 4.15 One body of water per atoll (2026-12-30, model 60)

The owner asked for water to move as it does in the real world. An audit of the code found where it did not: each channel was forecast alone, from its own tide slope and push, and graded against its own peak, so the channels of one lagoon together let in many times what the tide needs; the map then drew a collage of separate parts, with no step that made them add up.

- **The test.** Lagoon rise implied by the flow drawn at 15:00 on 30 Dec 2026, against the tide's: Rasdhoo 7.9 m/h against 0.09; every atoll was 0.6 to 8. Solved together: equal to the tide's by construction.
- **The solve.** § Across the rim in `FORECAST_MODEL.md`. The feed's own hourly level differences across an atoll made the match with the simulation worse and are left out (§4.13 found them to be mostly the ocean model's grid).
- **The first cut was not good enough.** It drove each opening at 0.8·√(2gh) by 3 velocity heads of the current beside it and half the tide's difference. Judged by each channel's main way it looked well ahead of model 59 on the Huvadhoo simulation (84 % against 67 %). Hour by hour it was level with it: 75 % against 74 % of hours the right way.
- **What was wrong.** The simulation (25 and 26 Dec, 41 openings, its own level inside and outside each) showed four things. The lagoon really has one level, to 2 minutes and 2 cm. Its openings pass about half of √(2gh), not 0.8. They lag their level difference by up to an hour, as a body of water 1 to 5 km long would. And the current's pressure follows the whole atoll's shape in the current 15 km off, low on the sides it runs past, instead of the slowed current beside each opening. With those in, and the tide's difference in full:

  | Huvadhoo simulation, hourly | right way | off by, m/s |
  |---|---|---|
  | model 59 | 74 % | 0.49 |
  | first cut | 75 % | 0.39 |
  | model 60 | 86 % | 0.27 |
  | still water | | 0.41 |

  The west side follows the simulation best (correlation of the tidal part 0.8 to 0.9), the south and east less. The result barely moves for C from 0.4 to 0.6, half or all of the tide's difference, or the pressure's two terms from (1, 2) to (1.5, 3).
- **Against dives.** The owner's 15 logged channel dives, on HYCOM's archive, with nothing fitted to them: 12 the right way (first cut and model 59: 10). Vodamula on 25 Jul 2022 and Miyaru in Oct and Nov 2023 are the misses, two of the three at slack. Kandooma on 22 Sep 2026: outgoing both times, as logged.
- **The sea level across North Malé.** Open-Meteo has the east side 11 to 12 cm higher in Dec 2026. HYCOM has 7 to 9 and satellite altimetry agrees on the side, so the step is real, and it holds the same channels one way for days. It is used at three quarters.
- **What it changes.** Channels turn about as often as before (1.1 times a day on average), but where the monsoon presses hard, as at Vaavu and South Malé, only every second to fifth day.
- **Every force, sized.** Over a typical opening some 2 cm of level drive the water (0.3 m/s through its section). Against that, at 8 m/s of wind, 1.5 m of swell and a 40 km atoll:

  | What | Level across an opening | In the model |
  |---|---|---|
  | current's pressure round the atoll | 1 to 10 cm | yes |
  | ocean's mean sea level, one side to the other | 1 to 9 cm | yes, at three quarters |
  | tide reaching one side first, and filling the lagoon | 1 to 5 cm | yes |
  | getting the water moving, friction, the jet's loss | what balances the above | yes |
  | wind heaping the lagoon | up to 1 cm | yes, since the review of 30 Dec |
  | the lagoon's own slope (its water speeding up and slowing) | 1 to 3 cm at the large atolls, 5 to 10 at Thiladhunmathi | along the long way, since §4.16 |
  | the earth's turning (Coriolis, at 0 to 7° N) | under 0.5 cm | no |
  | air pressure | the same all round an atoll | no |
  | waves breaking over the reef | water, not level: some 0.05 to 0.1 m²/s for each metre of exposed reef, a few per cent of the tide's in and outflow at a large atoll, about as much as it at Gaafaru, Goidhoo and Vattaru | no: nothing measured here to size it by |
  | density layers | not known | no |

- **Every atoll, checked** (30 Dec 2026, a week): all 21 outlines with a lagoon balance to rounding at every hour; each lagoon rises as fast as the tide outside (0.16 to 0.19 m/h at most, 0 to 1 h behind); neighbours facing one way run opposite in 0 to 10 % of hours (Ihavandhippolhu 16 %, whose speeds are near slack). Goidhoo stands out: its 35 m cut runs very strong nearly all week, since the ocean model has 1.45 m/s (2.8 kn) passing the atoll.
- **What would settle it:** the Huvadhoo simulation again at half the current and at none, which would show how hard the current really pushes; a second simulated atoll; and dives logged at the turn of the tide.

### 4.16 A lagoon with a slope (2026-12-31, model 61)

The owner saw water run hard south inside a big northern atoll. It was Thiladhunmathi (one outline with Miladhunmadulu, 140 km long): away from every opening its lagoon ran at 1.3 knots at the median and up to 3.2, on 31 Dec at 05:00.

- **Why.** §4.15 gave each lagoon one level. A level the same from end to end means water crosses the lagoon at no cost, so the sea standing a few centimetres higher in the north pushed 650,000 m³/s in there and out in the south. Five centimetres over 100 km can only bring 45 m of water to about 0.1 m/s before the tide turns.
- **The fix.** The lagoon in parts of about 10 km along its long way, each with its own level, joined by its own cross-section with that water's weight and bed friction, solved together with the openings (`lib/lagoon-parts.ts`, `solveBasin`). Nothing was fitted. Parts of 5 km give the same speeds.
- **Thiladhunmathi:** median speed away from openings, by hour, 0.36 to 0.54 knots (was 0.41 to 1.28).
- **Against the Huvadhoo simulation.** Its ends come out 1.1 cm apart at the median and 2.4 at the 90th percentile; the simulation has it level to 2 cm. Hour by hour at the north and south ends the two swing together (correlation 0.81 to 0.97 at four of five sites). Openings the right way in 85 % of hours (was 86 %), off by 0.26 m/s (was 0.27). A mean depth of 30 to 90 m changes none of these by more than a point.
- **Against dives: worse on paper.** 9 of the 15 logged channel dives the right way, was 12. The three run at 0.2 m/s or less in both: Viligili twice on the morning of 26 Jul 2022, and Olhugiri on 26 Mar 2024 near slack. Too few and too slow to weigh against the physics, but worth watching.
- **Which way it runs inside.** Water in a lagoon goes where the surface slopes, so without eddies its direction is that of the one flow driven by pressure alone that carries every opening's water. Over all 21 lagoons and three hours, more than 1.5 km from any opening, the map's direction is within 45° of that flow in 99 % of moving cells and never opposite, but for the lee of a few reefs. At the simulation's 15 lagoon sites at Huvadhoo it is within 90° of the simulated direction in 82 % of hours and 34° off at the median (model 60: 84 % and 37°); given the simulation's own speeds at the openings, 90 % and 27°. So most of what is left comes from the openings, not from how the water spreads. The lagoon dive sites' own model, which has no reefs in it, runs within 90° of the map at 98 % of site hours.
- **Left out:** the slope across the short way (about 1 cm on Huvadhoo's west side in the simulation), and depths that vary inside a lagoon: the Rasheed grid reads its satellite-seen lagoons far too shallow (South Malé 16 m on average where the published mean is 50, Vaavu 17 where it is 73).

### 4.17 A current round a long atoll, and the sea between the atolls (2026-12-31, model 62)

The owner still saw water go in circles inside Thiladhunmathi and Miladhunmadulu, an odd flow in the strait between Raa and Baa, and asked whether the ocean is sampled right.

- **The circle.** At 06:00 on 31 Dec water came in over the north-east rim (6.59 to 6.86° N), ran south inside at a knot and left at 6.2 to 6.5° N. §4.15 takes every atoll as a circle and reads an opening's place on it from the way its reef faces. Down a side 140 km long with a bay in it, that swings the push from +2.9 to −2.1 cm within 40 km, from the bend of the bay alone.
- **The fix.** Potential flow round the ellipse that has the outline's area moments (`lib/flow-round.ts`), with the same wake term and the current's mean at the same 15 km points. For a circle it is the old formula. Nothing was fitted.
- **What did worse:** following the outline's every corner with source panels, with the mean current or each point's own: 76 to 79 % of the Huvadhoo simulation's hours the right way. A bay's water stands still, and does not feel the headlands' suction.
- **Against the Huvadhoo simulation:** 83 % of hours the right way, off by 0.28 m/s (model 61: 85 %, 0.26). Huvadhoo is nearly round, so it says little about long atolls. **Against dives:** 10 of the 15 the right way (was 9). Neither settles it; the physics does. Neighbouring openings run opposite ways less often at most atolls, more at Addu (0 to 11 %) and Maamakunudhoo (0 to 7 %).
- **The ocean.** The forecast's own samples, 3 and 15 km off the reefs, agree with the ocean model. The map's open sea did not: blended from the 12 points round each atoll, it was off by 0.8 knots on average and 20° at the median, and missed the streams between the atolls (2 to 3 knots west at 4.9 to 5° N, 2.7° N, and in the One and Half Degree Channel). It now comes from the model on a 1/6° grid (`lib/ocean-grid.ts`): 0.1 knots, 1°.
- **Raa and Baa.** Each atoll's raster knew only its own reefs, so in the strait each drew the sea running through the other, and the 160,000 m³/s Baa sends in there was missing from Raa's side. Each now has the other's outline as a wall with its openings in it.

### 4.18 The lagoon's water goes round its reefs (2027-01-02, model 63)

The owner saw the channel between Furanafushi and Kandu Oiy Giri blank on the map, Chicken Island's arrow against the water beside it, square blanks in many places, and water on land by Himmafushi.

- **The blanks and the water on land** were the map's: reef tops and passages drawn in whole 200 m cells. They are drawn on 50 m sub-cells now (FORECAST_MODEL.md § The map's current-flow animation).
- **The arrow** was the forecast's. The lagoon model let each opening's water spread from a point through an empty lagoon. Chicken Island lies 1 km inside a mouth 3.3 km wide, right beside a reef: the nearest opening's middle is south-east of it, the reef turns the water north-west along itself, and the model ran it west-south-west through the reef.
- **The fix.** For each opening alone the map's own balance is solved on the map's own raster: its water in across its mouth, the same water taken up evenly by the lagoon, nothing through reef or land (`lib/lagoon-solve.ts`). That is potential flow, so the forecast adds the openings up by their speeds of the hour. Nothing was fitted.
- **Half a circle.** The plain model spread a source over 2π. An opening stands in a wall, so its water has π. Against the solved paths the old speed was 2.2 times too low at the median, 1.1 with the half circle. The bands were set again to keep each one's share of hours.
- **What changed over a week** (116 sites, 22,156 hours): heading by 17° at the median, over 90° in 2.6 % of hours. At Old Virgin the whole of a narrow channel's water passes the pin between two reefs, and the speed is twelve times what it was (over the week, 0.80 against 0.06 m/s).
- **Not checked against dives:** there are no logged dives at lagoon sites with a direction. The lagoon has one depth here; a deep basin beside a shallow one would take more of the water.

## 5. Stage C: Empirical Diver Calibration & Local Quirks (Long-Term)

### 5.1 The Opposite Neighbor Challenge
Adjacent channels (e.g. Miyaru Kandu vs Devana Kandu) can experience opposite flows due to micro-bathymetry, reef crest wave pumping, or localized circulation eddies. No macro formula can reliably predict this without local empirical data.

### 5.2 The Strategy
1. Rely on boat crew reports collected via the in-app reporting form (`components/ReportForm.tsx`), stored by `lib/store.ts` in `data/store.json`.
2. The forecast already fits a per-site phase lag (`fitPhaseOffset`) and speed factor (`fitSpeedFactor`) from reports in `lib/forecast.ts`, and `lib/replay.ts` scores them. Stage C extends those fits, for example a per-site coupling coefficient $\alpha_{\text{site}}$, once there are enough reports to fit them.
3. Every new report saves the prediction made for that hour, so accuracy can be measured without recomputing with a newer model (`npm run verify`). Bump `FORECAST_MODEL_VERSION` in `lib/forecast.ts` whenever a change alters what the forecast says for the same inputs, so results stay grouped by model.
4. `confidenceFor` already lowers confidence when reports contradict the forecast. If reports consistently contradict the tidal slope or the through-flow, show a notice rather than a confident false prediction.

---

## 6. Execution Checklist

### What is still open (2026-10-01)

Everything open needs data the project does not have yet:

- [ ] **Fit the model to real dives (Stage C, §5).** K, τ, the along-reef gain, the lagoon channel weight and every strength band were set from the ocean model and the owner's experience. Refit them, and extend the per-site fits, once `npm run verify` has enough real reports.
- [ ] **Check January to March (§4.9).** The NE monsoon has not been in any calibration, because the marine API gives at most 92 past days. Rerun `strength-calibrate` and `lagoon-calibrate` in or after that season, or check against reports from it.
- [ ] **Neighbouring channels that run opposite ways (§5.1).** No general model predicts them; they need reports from each channel.
- [ ] **Out of reach without new data sources:** current at dive depth instead of the surface, wind forcing, pass geometry beyond width × depth, and lagoon reefs and depth. See `FORECAST_MODEL.md`, Known limits.

### Phase 1a: Stage A1 Execution (override + guardrail)
- [x] Measure the 7 channel centerline azimuths against satellite imagery. Six measured, Kuda Giri is a low-trust estimate (no pass); Himandhoo later measured.
- [x] Add `inwardBearingDeg?: number` to `Site` and the `BearingSource` type to `lib/types.ts`. `rimFacing` deferred to Stage B.
- [x] Update `lib/bearing.ts` to prioritize `site.inwardBearingDeg` while keeping centroid/ocean fallback; return the bearing source.
- [x] Define the missing-bearing contract (3.4b); remove the `?? 0` in `lib/nowcast.ts`.
- [x] Populate azimuths in `data/sites.json` for the 7 discrepant sites (plus Himandhoo, and 4 pinned sites).
- [x] Add the seeded-data sanity test (3.7 step 4), in `lib/rim.test.ts`.
- [x] Update `divesite_audit.md` §5 and §7 to reflect the reversed product rule.
- [x] Verify `seawardPoint(...)` points into open ocean (`npm run bearings`), and add benchmark fixtures for the moved sample points.
- [x] Add unit tests in `lib/bearing.test.ts`.
- [x] ~~Audit `monsoonNudge` impact on historical reports, verifying Vaavu June–August reports.~~ *No longer applies: the strength nudge was retired when through-flow shipped (§4.5). No June–August reports existed, and the September comparison against the benchmark file was invalid because those are fixtures (see 3.9).*
- [x] Verify `npm test` and `npm run build` pass 100%. CI runs both on every PR.

### Phase 1b: Stage A2 Execution (rim-derived default)
- [x] Assess OSM rim polygon coverage for every atoll; fetch and store in-repo (`data/rims.json`).
- [x] Implement the rim-segment inward normal (smoothed over 1.5 km, applied within 0.8 km of the rim); add tests including an atoll with a single site.
- [x] Compare against the audit table; keep overrides where the difference exceeds ~30° (four pinned sites).
- [x] Add the `BearingSource` UI trust marker (outlined arrows and estimate note).

### Also done (outside the original plan)
- [x] The strength nudge is fed the tide-removed drift instead of the hourly total current (see 3.9).
- [x] Each new report saves the prediction the app made for its hour (`Report.predicted`: shown and model-only forecasts, model version, bearing and its source, when the ocean data was fetched). `npm run verify` scores them by model version. This is the ground truth that Stage B and C need, and it only accumulates from the deploy date; older reports have none.
- [x] App-added pins are matched to an atoll by distance to the stored outlines; outside 5 km they become `unseeded` (no forecast, no arrow).
- [x] Tests are hermetic: a throwaway marine cache directory per test file and no network. Benchmark mode reads only the committed fixtures.
- [x] `ADDING_SITES.md` checklist and `npm run bearings`.
- [x] OpenStreetMap credit in the footer.

### Phase 2: Stage B Preparation & Tuning (superseded by §4.5–4.10)

The list below is the original plan. Through-flow shipped as an equivalent tide slope with one constant (§4.5), calibrated against the owner's experience instead of a grid search over reports, and without a feature flag.

- [x] Fix and unit-test the rim sign convention (4.2). *The NE/SW × east/west sign table is a test in `lib/forecast.test.ts`.*
- [x] ~~Implement `enableThroughflowReversal` feature flag in `lib/forecast.ts`.~~ *Not needed: through-flow shipped as the model, versioned by `FORECAST_MODEL_VERSION` (`/7`).*
- [x] Formulate through-flow in terms of equivalent tidal slope $\Delta S_{\text{throughflow}}$ (no parallel velocity systems). *`K · F_inward`, §4.5.*
- [x] ~~Execute multi-parameter grid search calibration for $(\beta, \lambda, S_{\text{ref}})$ across historical reports.~~ *Replaced by one-constant sweeps against the owner's experience (§4.5–4.10), since there are no real reports. Refitting against reports is Stage C.*
- [x] Update `lib/forecast.ts` direction contract. *Net flow (tide + through-flow + head) decides direction. There is no separate medium-confidence guardrail: confidence comes from reports as before, and walls and lagoon sites stay low.*
- [x] Retune vitest test suites to encode the new coupled contract. *Done with each change in §4.5–4.10.*
