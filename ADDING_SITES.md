# Adding a dive site

Seeded sites live in `data/sites.json`. Sites a user adds in the app go to `data/store.json` and are never seeded (see the last section).

The one thing that goes wrong quietly is the inward bearing, so most of this is about that. A bad bearing does not crash anything. It points the arrow the wrong way, puts the channel on the wrong side of the monsoon through-flow (so it can run in when it should run out), and samples the ocean data from the wrong side of the reef.

## 1. Add the record

Append to `sites` in `data/sites.json`:

| Field | Rule |
|---|---|
| `id` | kebab-case, unique, stable. Reports are keyed by it. |
| `name` | As the dive guides print it. |
| `atollId` | An existing atoll `id`. A new atoll is step 4. |
| `lat`, `lon` | On the reef cut, thila, or wreck, not the nearest island. |
| `pinPlacement`, `pinNote` | `"imagery"` when the source names the site but gives no usable coordinate and you put the pin on the named channel from imagery (step 3's image); `pinNote` says where, and any other gap it could be. The site page then says "position approximate". |
| `sourceUrl` | The page the coordinate came from. Never `"user"`, which marks an app-added pin and excludes it from atoll mates. `""` when the owner gave the site from their own knowledge and there is no page to link; record where it came from in `data/sources/` instead. |
| `diveTopM`, `diveMaxM`, `depthSourceUrl` | Only when a page printed them, or the owner gave them from their own dives (then no `depthSourceUrl`; record it in `data/sources/`). |
| `channelWidthM`, `channelDepthM`, `channelSourceUrl` | Only for a named channel with a printed measurement. `npm run channels` sizes the site's reef opening by them when `channelDepthKind` is a mean or typical depth (a maximum or a range is kept but not used), so a guess changes strength. |

Leave the bearing out for now.

## 2. See what the bearing resolves to

```bash
npm run bearings -- your-site-id
```

The bearing comes from the first that applies:

1. `override`: a measured `inwardBearingDeg` on the site.
2. `rim-derived`: the inward normal of the atoll outline, used only when the pin is within 0.8 km of the rim.
3. `fallback`: the old heuristic (toward the centroid of the atoll's other seeded sites, or from the atoll's ocean point). It is wrong for the first site in an atoll and for anything on a different rim from its neighbors.

Read the result as a direction:

- The bearing is the heading of water **entering** the lagoon through the pass, degrees clockwise from north. Ocean is behind it, lagoon ahead.
- The last column is the 3 km sample point, which is opposite the bearing. It must be in **open ocean**, outside the reef. If it lands in the lagoon, the bearing is inverted.

`rim-derived` on a pin that sits in a pass is usually good to about 15 degrees. `fallback` needs a check every time.

In the app, a `fallback` pin draws an outlined arrow instead of a solid one, its tooltip says "direction approximate", and its site page carries an estimate note. Getting a pin to a solid arrow means giving it an override or putting it on the rim.

## 3. Measure it when it is not rim-derived, or looks off

Use the same imagery as the live map. This URL returns a north-up image with equal degrees on both axes, so an angle read off the picture is a bearing. Centre it on the pin, about 0.02 degrees each way:

```
https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox=LON-0.02,LAT-0.02,LON+0.02,LAT+0.02&bboxSR=4326&imageSR=4326&size=700,700&format=jpg&f=image
```

1. Find the pass or gap the pin sits in, and which side is open ocean and which is lagoon.
2. Read the axis from ocean to lagoon. The dark plume streaks in the water mark the flow direction better than the reef edges.
3. Round to 5 degrees and set `inwardBearingDeg`. Expect roughly ±15 degrees, and say so in the commit.
4. Re-run `npm run bearings -- your-site-id` and confirm the sample point is in open ocean.

Interior wrecks and thilas with no pass have no channel axis. Set the direction the atoll edge faces the lagoon, and record it as a low-trust estimate in `HYDRODYNAMICS_PLAN.md` (Kuda Giri is the example).

## 4. A new atoll

1. Add to `atolls`: `id`, `name`, `oceanLat`, `oceanLon` (an open-ocean point off the atoll), and `rimSourceUrl` (the OpenStreetMap way of the atoll outline). An island with no lagoon (Fuvahmulah) uses its coastline way; a narrow island's rim normals cancel across it, so give its pins measured bearings.
2. Add its outline to `data/rims.json`, keyed by the way id at the end of `rimSourceUrl`:

   ```bash
   curl -s "https://api.openstreetmap.org/api/0.6/way/WAY_ID/full.json"
   ```

   Store the closed ring as `[lat, lon]` pairs, five decimals. Two atolls can share one way, as North and South Ari do.
3. The test "has a stored rim for every atoll" fails until this is done. The outline is OpenStreetMap data under ODbL.
4. Rebuild what reads the outlines: `npm run atoll-openings -- --from-tiles --ways WAY_ID` (reef gaps for a lagoon atoll only, walked on the map's simplified Atlas tiles and marked `fromTiles`; with the Atlas GeoPackage in `data/sources/aca/`, the source of record, drop `--from-tiles`), `npm run shoals`, `npm run rim-reefs`, then `npm run shelter-grid` and `npm run lagoon-paths`.

## 5. Site type

Every site has a type: rim pass, channel thila, channel corner, outer reef, lagoon or strait wall. The type picks the model (`FORECAST_MODEL.md`), so check it:

- **Pass, channel thila:** incoming or outgoing across the rim.
- **Channel corner:** a dive on the side of a channel mouth. It follows the channel: incoming or outgoing. `npm run site-types` derives a "Corner" name on the rim as one; set a corner named otherwise (e.g. a "Faru" at a channel mouth) by hand. The type alone decides the model.
- **A channel the outline puts inside the lagoon:** set its type by hand (`pass`, `channel-thila` or `corner`, `"siteTypeSource": "manual"`). It then takes the outline's direction from up to 3 km away instead of the centroid guess.
- **A curved channel:** add `outgoingBearingDeg` when the water leaves in a different direction from the one it enters by, as at HP Reef.
- **Outer reef:** a wall with land or solid reef behind it runs along the reef, shown as a compass direction. A wall within 0.8 km of a pass pin in the same atoll keeps the across-rim model instead, because the channel's draw takes over there. The name doesn't matter: a wall called "Corner" that really is a wall stays outer reef if set by hand.
- **A wall next to a pass that the owner says runs along the reef** (outside an island ridge, off the channel's draw): add `"alongReef": true` to the outer-reef site.
- **Lagoon:** a compass direction from the flow through the atoll's rim and channels. It never shows high confidence. After adding or moving one, run `npm run lagoon-paths` (the way each opening's water reaches it round the reefs) and `npm run lagoon-depths -- --write <grid.nc>`. When the owner says which line the flow runs along, set `flowAxisDeg` (degrees in [0, 180), "incoming" runs toward it).
- **A pin on a channel's wall that the outline puts in the lagoon, and should show that channel's forecast:** type it `pass` by hand and set `flowFromSiteId` to the channel's site id (Coral Garden → `kondey-kandu`).
- **Strait wall:** a wall of an ocean strait between atolls (Vaadhoo Kandu), running east or west with the monsoon and tide. It is never derived; set it by hand (`"siteType": "strait-wall"`, `"siteTypeSource": "manual"`).

A wrong type gives the wrong kind of answer, not just a weaker one. For example, a channel typed outer reef shows a direction along the reef instead of in or out.

```bash
npm run site-types              # the derived type for each site, and why
npm run site-types -- --write   # store derived types
```

The type is derived from the distance to the atoll outline and the name (Kandu, Express, Thila, Giri). If it is wrong, set `siteType` and `"siteTypeSource": "manual"`; a manual type is never overwritten.

**A site in a reef opening shows that opening's forecast** (`lib/channels.ts`): its own bearing, depth and width steer nothing. If its direction looks wrong, look at the opening in `data/openings.json`, not at the pin. After adding channel sites, run `npm run channels -- --write <grid.nc>`: a new dive depth or width can size an opening that had none.

## 5a. Importing from the dive guide

`data/sources/dive-guide-sites.json` lists 289 sites from the Dive Maldives guide (via SeaSketch). To add an atoll's sites:

```bash
npm run import-dive-guide -- --atoll V           # proposal: data/sources/import-V.json and import-V.review.md
npm run import-dive-guide -- --atoll V --apply   # after review
```

Each guide site is matched against the seeded ones: `add`, `match:<id>` (same site; fills missing depths), `skip`, or `review` (a person decides; `--apply` refuses while any remain). The review file lists each new site's type, depth and bearing, and any seeded site whose fallback bearing moves once the new sites join its atoll. Then carry on from step 6.

## 6. Check

```bash
npm run audit-sites   # pins on islands or in the wrong atoll, inverted sample points, a "Kandu" typed lagoon, near-duplicates
npm test
npm run lint
npm run build
```

`lib/rim.test.ts` fails if any seeded site's inward bearing, taken one kilometre along, is not inside its atoll outline. If a new pin sits on a thin or coarse part of the outline and no heading stays inside, add its id to `THIN_OUTLINE_SITES` in that test with a reason, and only after looking at the imagery.

If the site has reports in `data/benchmark-reports.json`, its seaward sample point needs a fixture in `data/benchmark-marine-cache/`, or the benchmark falls back to the atoll's ocean-point cache, which may not cover the report times, and skips them. Run `npm run benchmark` and check the report count, and write it in `BENCHMARK_SCORED_REPORTS` (`scripts/replay.ts`), so losing those reports later fails the replay. A moved bearing moves the point.

## 7. Commit

Say which bearings were measured, which came from the rim, and which are estimates. Keep site additions separate from logic changes.

## App-added pins

A pin added in the app is a `sourceUrl: "user"` site. It is not a mate for anyone else's fallback.

- Its atoll comes from where it sits: inside or within 5 km of a stored atoll outline. It is worked out every time sites are read, so the stored `atollId` does not matter. North and South Ari share one outline and are split by the nearer ocean point.
- A pin farther than 5 km from every outline gets `atollId: "unseeded"`. It has no forecast and draws no arrow until its atoll is seeded (step 4 above).
- Inside a seeded atoll it gets `rim-derived` if it is within 0.8 km of the outline, otherwise `fallback`. Treat `fallback` arrows on app-added pins as low-trust.
- To promote one to a seeded site, add it to `data/sites.json` with a published `sourceUrl` and the same `id`. Its reports stay attached because they are keyed by `id`.
