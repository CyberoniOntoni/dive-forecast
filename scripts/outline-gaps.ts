import fs from "fs";
import path from "path";
import { decodeRing } from "../lib/atlas-overlays";
import { OPENING_MIN_M } from "../lib/openings";
import { GAP_SITE_KM } from "../lib/gap-distance";
import { readCatalog } from "../lib/store";
import { gapsAlong, holdsChannelSite, opensThrough, ReefIndex, reefTopNotGap, rimMouth, trimToOpenWater, type LatLon } from "../lib/outline-gaps";
import { nearestRimPoint } from "../lib/rim";
import { readClosedGaps } from "./closed-gaps";
import type { SiteType } from "../lib/types";

/**
 * Adds to data/openings.json the reef gaps the crest walk (npm run atoll-openings) misses: walked along each outline
 * instead of out from the atoll's centre, so a second reef behind a pass does not hide it (Rassag Place in North Malé
 * sits between two); lib/outline-gaps.ts finds them. Reef tops are data/rim-reefs.json (Atlas reef crest and reef flats within 1 km of the outline), so a mouth reef flat still
 * bridges is reef here, not a gap. Rows carry `fromOutline: true`; a rerun replaces them and keeps the crest walk's.
 *
 *   npm run outline-gaps                     writes data/openings.json
 *   npm run outline-gaps -- --dry            prints what it would add
 *
 * Rerun after `npm run atoll-openings` or `npm run rim-reefs`, then `npm run shelter-grid`.
 */
const ROOT = process.cwd();
const OUT = path.join(ROOT, "data", "openings.json");
/** A crest-walk mouth this near (plus half the width) is the same gap, km. */
const SAME_KM = 0.3;
/**
 * A crest-walk mouth that reef flat bridges, and less than this share of a walked gap's width, does not stand for it: a
 * sill on the reef beside a wide open channel (Landaa Giraavaru's 293 m beside the 3.4 km channel to Voavah, Baa). The
 * walked gap replaces it.
 */
const SILL_SHARE = 0.5;
/**
 * A crest-walk mouth and a walked gap whose spans overlap by more than this are one opening measured twice, km: the
 * narrower stands for it (the tighter measure of the water between the reef on either side) and the other is left out,
 * kept aside under overlapped. Two rows on one opening drew two gates, sometimes running opposite ways, and the wider
 * one's gate reached over the reef beside it (Baa's west rim by Fares, North Ari's west rim by Himandhoo, Dec 2026).
 * Less than this is two openings side by side, their measures touching across the reef between them.
 */
const OVERLAP_KM = 0.3;
/** Channel sites this near a mouth, or within half its width, are in it, km (as scripts/atoll-openings.ts MATCH_KM). */
const MATCH_KM = 0.8;
/**
 * A walked gap up to this wide is one opening, m. Wider than the crest walk's OPENING_MAX_M (3 km): the walk measures
 * between the reef on either side, and openings of 3 to 5 km are real channels the current runs through (the Lankan
 * channel in North Malé, 3.3 km); left out, the outline there was reef to the sea state and carried no channel flow.
 */
const OUTLINE_GAP_MAX_M = 5000;
/**
 * A crest-walk mouth whose nearer end is further than this inside its outline is between reefs inside the lagoon (the walk out from the
 * centre crosses lagoon reefs too), not a gap in the rim, km: dropped, kept aside under offRim.
 */
const OFF_RIM_KM = 1.5;
/** A hand-traced gap's middle lies within this of its outline, km (the reef can run 0.5 km inside it). */
const HAND_GAP_RIM_KM = 1;
/** A gap whose place on the outline (rimMouth) is this near another open gap's mouth, beyond half its width, is behind that one, km. */
const BEHIND_KM = 0.05;
/** A hand-traced channel's axis meets its outline within this of its middle, km: an oblique one is further along than HAND_GAP_RIM_KM. */
const HAND_GAP_AXIS_KM = 2;
/** An open gap whose edge comes this near a hand-traced cut's middle already stands for it, km. Nearer than SAME_KM: the
 * cuts are measured one by one, and two channels either side of a small reef lie closer than that. */
const HAND_SAME_KM = 0.1;
/** The narrowest cut traced by hand, m: under the walks' own floor, as a dredged cut of 35 or 40 m open to the lagoon still carries water. */
const HAND_GAP_MIN_M = 30;
const CHANNEL_TYPES = new Set<SiteType>(["pass", "channel-thila", "corner"]);
const OUTLINE_NOTE =
  "fromOutline marks a gap walked along the outline (npm run outline-gaps), which a second reef behind it hid from the crest walk; its width is between the reef nearest the outline on either side, up to 5 km (the crest walk's maxM is 3 km). sillsReplaced holds crest-walk mouths that reef flat bridges, under half as wide as a walked gap beside them, and mouths cut beside an island (trimmedFrom) lying within a walked gap at least as wide, which that gap replaces. Where a crest-walk mouth and a walked gap overlap by over 0.3 km they are one opening: the narrower stands, and a crest-walk mouth it replaces is kept aside under overlapped, as is a crest-walk mouth holding a handTraced cut marked replacesMouth (the rest of that mouth is reef). trimmedFrom marks a crest-walk mouth cut to the open water beside an island on it (the crest walk sees no islands), with the mouth as found and its sites; onIslands holds the mouths with under minM open beside the islands, or what is open mostly reef top, dropped. offRim holds crest-walk mouths whose nearer end is over 1.5 km inside the outline, between lagoon reefs, dropped. onReefTop holds crest-walk mouths, neither a sill nor holding a catalog channel site, whose line lies mostly on a reef top (reef with no crest mapped), or with no way through the reef tops and islands from the sea to the lagoon (a break in the mapped crest over unbroken reef flat), dropped. handTraced marks a cut measured by hand on imagery (data/sources/hand-traced-gaps.json) that both walks miss: narrower than the outline walk sees, a sliver in the Atlas, or an open channel the crest walk read as a reef-flat sill (that sill then goes under sillsReplaced, marked cutThrough, and the sea state still reads it); rimLat and rimLon are where it meets the outline (also on a walked gap lying so far inside the outline that its width does not reach it, with rimWidthM, how wide the clear water on the outline is, never more than the gap); line is the middle of a cut the Atlas draws reef over, from the sea to the lagoon, for the boat route.";

type Mouth = { lat: number; lon: number; widthM: number };
type Row = Record<string, unknown> & Mouth & { wayId: string; atollIds: string[]; sites: string[]; fromOutline?: boolean; handTraced?: boolean; cutThrough?: boolean; trimmedFrom?: Mouth & { sites: string[]; alongM?: unknown } };

function main(): void {
  const dry = process.argv.includes("--dry");
  const rims = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "rims.json"), "utf8")) as { rims: Record<string, LatLon[]>; flowRims?: Record<string, LatLon[]> };
  const outlines = { ...rims.rims, ...(rims.flowRims ?? {}) };
  const reefs = (JSON.parse(fs.readFileSync(path.join(ROOT, "data", "rim-reefs.json"), "utf8")) as { reefs: Record<string, number[][][]> }).reefs;
  const islands = (JSON.parse(fs.readFileSync(path.join(ROOT, "data", "islands.json"), "utf8")) as { islands: { ring: LatLon[] }[] }).islands.map((island) => island.ring);
  const boxOf = (ring: readonly LatLon[]) => ({
    south: Math.min(...ring.map(([lat]) => lat)),
    north: Math.max(...ring.map(([lat]) => lat)),
    west: Math.min(...ring.map(([, lon]) => lon)),
    east: Math.max(...ring.map(([, lon]) => lon)),
  });
  const islandBoxes = islands.map(boxOf);
  /** The islands whose box comes within 0.05° of an outline's box. */
  const islandsNear = (ring: readonly LatLon[]) => {
    const outline = boxOf(ring);
    return islands.filter((_, index) => {
      const island = islandBoxes[index];
      return island.north > outline.south - 0.05 && island.south < outline.north + 0.05 && island.east > outline.west - 0.05 && island.west < outline.east + 0.05;
    });
  };
  const file = JSON.parse(fs.readFileSync(OUT, "utf8")) as { openings: Row[]; unseen?: string[]; tracedOver?: Row[]; sillsReplaced?: Row[]; overlapped?: Row[]; onIslands?: Row[]; offRim?: Row[]; onReefTop?: Row[]; [key: string]: unknown };
  // A crest-walk mouth with a hand-traced reef across it was a hole in the Atlas (cloud), not a gap: dropped, and kept
  // aside under tracedOver; a rerun of atoll-openings brings it back, and this script drops it again.
  const tracedFile = path.join(ROOT, "data", "sources", "hand-traced-reefs.json");
  const tracedRings = fs.existsSync(tracedFile)
    ? (JSON.parse(fs.readFileSync(tracedFile, "utf8")) as { reefs: { ring: LatLon[] }[] }).reefs.map(({ ring }) => ring)
    : [];
  // Places every mapped Atlas zone together closes, checked by eye (data/sources/closed-gaps.json): no gap has its middle
  // in one.
  const closedBoxes = readClosedGaps(ROOT).closed;
  const inClosed = (gap: { lat: number; lon: number }, wayId: string) =>
    closedBoxes.some((box) => box.wayId === wayId && gap.lat >= box.south && gap.lat <= box.north && gap.lon >= box.west && gap.lon <= box.east);
  const traced = new ReefIndex(tracedRings[0]?.[0][0] ?? 4);
  for (const ring of tracedRings) traced.add(ring);
  // The mouths dropped last time are judged again, so one whose traced reef has gone comes back.
  const catalog = readCatalog();
  const siteAt = new Map(catalog.sites.map((site) => [site.id, site]));
  // A mouth cut to the open water beside an island is judged again from what the crest walk found.
  const crest = [
    ...file.openings.filter((row) => !row.fromOutline && !row.handTraced),
    ...(file.tracedOver ?? []),
    ...(file.sillsReplaced ?? []),
    ...(file.overlapped ?? []),
    ...(file.onIslands ?? []),
    ...(file.offRim ?? []),
    ...(file.onReefTop ?? []),
  ].map(
    ({ trimmedFrom, ...row }) => {
      const found: Row = trimmedFrom ? { ...row, ...trimmedFrom } : row;
      delete found.cutThrough;
      return found;
    },
  );
  const tracedOver = crest.filter((row) => traced.within(row.lat, row.lon, row.widthM / 2000) || inClosed(row, row.wayId));
  // The crest walk sees no islands: a mouth across one is cut to the open water beside it, or dropped (kept aside
  // under onIslands) when under OPENING_MIN_M is open or what is left is not open straight through (reef flat between
  // islands).
  const islandsOf = new Map<string, ReefIndex>();
  const reefTopsOf = new Map<string, ReefIndex>();
  const reefOnlyOf = new Map<string, ReefIndex>();
  const onIslands: Row[] = [];
  const offRim: Row[] = [];
  const onReefTop: Row[] = [];
  let trimmed = 0;
  const handFile = path.join(ROOT, "data", "sources", "hand-traced-gaps.json");
  const handGaps = fs.existsSync(handFile)
    ? (JSON.parse(fs.readFileSync(handFile, "utf8")) as { gaps: (Mouth & { wayId: string; replacesMouth?: boolean; inwardDeg?: number; line?: [number, number][] })[] }).gaps
    : [];
  // A cut marked replacesMouth stands for the crest-walk mouth its middle lies in: imagery shows the rest of that mouth
  // is reef (Meemu's north rim, 1984 m of reef flat beside a 180 m cut). So is a mouth whose middle lies in the cut: the same
  // opening, measured between reefs inside it (Baa's north-east rim, 5.27 N). Taken out before the walked gaps are matched, so
  // it hides none of them; kept aside under overlapped.
  const cutInstead = crest.filter(
    (row) =>
      row.reefFlatBridges !== true &&
      !tracedOver.includes(row) &&
      handGaps.some((gap) => gap.replacesMouth === true && gap.wayId === row.wayId && new ReefIndex(row.lat).km(row.lat, row.lon, gap.lat, gap.lon) <= Math.max(row.widthM, gap.widthM) / 2000),
  );
  const mouths = crest
    .filter((row) => !tracedOver.includes(row) && !cutInstead.includes(row))
    .flatMap((row): Row[] => {
      const ring = outlines[row.wayId];
      if (!ring) return [row];
      if (insideRing(row.lat, row.lon, ring) && kmToRing(row.lat, row.lon, ring) > OFF_RIM_KM + row.widthM / 2000) {
        offRim.push(row);
        return [];
      }
      if (!islandsOf.has(row.wayId)) {
        const index = new ReefIndex(ring[0][0]);
        const tops = new ReefIndex(ring[0][0]);
        for (const island of islandsNear(ring)) {
          index.add(island);
          tops.add(island);
        }
        for (const shape of reefs[row.wayId] ?? []) tops.add(decodeRing(shape[0]));
        const reefOnly = new ReefIndex(ring[0][0]);
        for (const shape of reefs[row.wayId] ?? []) reefOnly.add(decodeRing(shape[0]));
        islandsOf.set(row.wayId, index);
        reefTopsOf.set(row.wayId, tops);
        reefOnlyOf.set(row.wayId, reefOnly);
      }
      // Catalog channel sites of this atoll (matched now, so a site typed since the crest walk counts).
      const channelSites = catalog.sites.filter((site) => site.siteType != null && CHANNEL_TYPES.has(site.siteType) && row.atollIds.includes(site.atollId));
      // No way through the reef tops and islands at all: a break in the mapped crest over unbroken reef, not a gap. Sills
      // and mouths holding a channel site are left as found, as reefTopNotGap leaves them.
      const shut = (mouth: Row) =>
        mouth.reefFlatBridges !== true &&
        !holdsChannelSite(mouth, channelSites, islandsOf.get(row.wayId)!) &&
        !opensThrough(mouth, ring, reefTopsOf.get(row.wayId)!);
      // What is left of a mouth cut beside islands is judged on reef top whatever sites it holds (model 35: reef flat
      // between islands, Vah Kandu's among them, is no channel; its pin keeps its own gate).
      const open = trimToOpenWater(row, ring, islandsOf.get(row.wayId)!, OPENING_MIN_M, reefTopsOf.get(row.wayId));
      if (open === row) {
        if (reefTopNotGap(row, channelSites, ring, reefOnlyOf.get(row.wayId)!) || shut(row)) {
          onReefTop.push(row);
          return [];
        }
        return [row];
      }
      if (!open) {
        onIslands.push(row);
        return [];
      }
      if (shut({ ...row, ...open })) {
        onReefTop.push(row);
        return [];
      }
      trimmed += 1;
      // Its sites are only those still in it where it moved (as the crest walk matches them); the rest go to unseen.
      const km = islandsOf.get(row.wayId)!;
      const sites = row.sites.filter((id) => {
        const site = siteAt.get(id);
        return site != null && km.km(site.lat, site.lon, open.lat, open.lon) <= Math.max(MATCH_KM, open.widthM / 2000);
      });
      // alongM was the crest walk's measure of the whole mouth; the cut one has none. reefFlatBridges stays as found:
      // a sill cut beside an island is still no channel for the map or a boat.
      const kept: Row = { ...row };
      delete kept.alongM;
      return [{ ...kept, lat: round5(open.lat), lon: round5(open.lon), widthM: Math.round(open.widthM), sites, trimmedFrom: { lat: row.lat, lon: row.lon, widthM: row.widthM, sites: row.sites, alongM: row.alongM } }];
    });
  // Nor does a mouth cut to the open water beside an island stand where what is left of it lies in such a cut (Thaa's west
  // rim between Kandoodhoo and Vandhoo: the mouth as found reached over the island south of the opening). Taken out here
  // for the same reason as cutInstead.
  const cutBeside = mouths.filter(
    (row) =>
      row.trimmedFrom != null &&
      row.reefFlatBridges !== true &&
      handGaps.some((gap) => gap.replacesMouth === true && gap.wayId === row.wayId && new ReefIndex(row.lat).km(row.lat, row.lon, gap.lat, gap.lon) <= gap.widthM / 2000),
  );
  const walked = mouths.filter((row) => !cutBeside.includes(row));
  const atollsOf = new Map<string, string[]>();
  for (const atoll of catalog.atolls) {
    const wayId = atoll.rimSourceUrl?.replace(/\/+$/, "").split("/").pop();
    if (wayId) atollsOf.set(wayId, [...(atollsOf.get(wayId) ?? []), atoll.id]);
  }
  const added: Row[] = [];
  const sillsReplaced = new Set<Row>();
  const overlapped = new Set<Row>([...cutInstead, ...cutBeside]);
  /** Each walked gap with the crest-walk mouths overlapping it (OVERLAP_KM). */
  const sameOpening = new Map<Row, Row[]>();
  /** Each walked gap with the sills and cut mouths it replaces, replaced only once it stands. */
  const sillsOf = new Map<Row, Row[]>();
  for (const [wayId, ring] of Object.entries(outlines).sort(([a], [b]) => a.localeCompare(b))) {
    const atollIds = atollsOf.get(wayId);
    if (!atollIds) continue;
    const reef = new ReefIndex(ring[0][0]);
    for (const shape of reefs[wayId] ?? []) reef.add(decodeRing(shape[0]));
    for (const island of islandsNear(ring)) reef.add(island);
    for (const gap of gapsAlong(ring, reef)) {
      if (gap.widthM < OPENING_MIN_M || gap.widthM > OUTLINE_GAP_MAX_M || inClosed(gap, wayId)) continue;
      // Nor a walked gap that cuts marked replacesMouth stand for: a reef behind the outline splits it (North Ari, 4.159 N).
      if (handGaps.some((cut) => cut.replacesMouth === true && cut.wayId === wayId && reef.km(cut.lat, cut.lon, gap.lat, gap.lon) <= gap.widthM / 2000)) continue;
      const near = walked.filter((row) => row.wayId === wayId && reef.km(row.lat, row.lon, gap.lat, gap.lon) < gap.widthM / 2000 + SAME_KM);
      // A mouth cut beside an island is replaced too by a walked gap at least as wide: the walk sees the islands, the
      // crest walk did not; and only where its middle lies within the walked gap, so a separate channel nearby keeps its
      // own row.
      const sills = near.filter(
        (row) =>
          (row.trimmedFrom != null && row.widthM <= gap.widthM && reef.km(row.lat, row.lon, gap.lat, gap.lon) <= gap.widthM / 2000) ||
          (row.reefFlatBridges === true && row.widthM < SILL_SHARE * gap.widthM),
      );
      if (near.length > sills.length) continue;
      // A crest-walk mouth whose span overlaps this one's is the same opening: the narrower of the two stands for it.
      const same = walked.filter(
        (row) =>
          row.wayId === wayId &&
          row.reefFlatBridges !== true &&
          !sills.includes(row) &&
          reef.km(row.lat, row.lon, gap.lat, gap.lon) < (gap.widthM + row.widthM) / 2000 - OVERLAP_KM,
      );
      const sites = catalog.sites
        .filter((site) => atollIds.includes(site.atollId) && site.siteType != null && CHANNEL_TYPES.has(site.siteType) && reef.km(site.lat, site.lon, gap.lat, gap.lon) <= Math.max(MATCH_KM, gap.widthM / 2000))
        .map((site) => site.id);
      // A replaced sill's sites go with the gap that replaces it.
      for (const id of sills.flatMap((row) => row.sites)) if (!sites.includes(id)) sites.push(id);
      const row: Row = { atollIds, wayId, lat: round5(gap.lat), lon: round5(gap.lon), widthM: Math.round(gap.widthM), alongM: Math.round(gap.alongM), reefFlatBridges: false, sites, fromOutline: true };
      added.push(row);
      if (sills.length > 0) sillsOf.set(row, sills);
      if (same.length > 0) sameOpening.set(row, same);
    }
  }
  // One opening measured twice: narrowest first, each row stands unless one already standing overlaps it, so a wide
  // row between two narrower ones goes and both of those stay.
  const overlapsOf = new Map<Row, Row[]>();
  for (const [row, same] of sameOpening) {
    overlapsOf.set(row, same);
    for (const mouth of same) overlapsOf.set(mouth, [...(overlapsOf.get(mouth) ?? []), row]);
  }
  const standing = new Set<Row>();
  const left = new Set<Row>();
  for (const row of [...overlapsOf.keys()].sort((a, b) => a.widthM - b.widthM)) {
    if (overlapsOf.get(row)!.some((other) => standing.has(other))) left.add(row);
    else standing.add(row);
  }
  for (const row of left) {
    if (row.fromOutline) {
      // Its sills stay; its sites go with the crest-walk mouth that stands for it when they lie in that one too.
      added.splice(added.indexOf(row), 1);
      sillsOf.delete(row);
      for (const mouth of overlapsOf.get(row)!.filter((other) => standing.has(other))) {
        const km = new ReefIndex(mouth.lat);
        for (const id of row.sites) {
          const site = siteAt.get(id);
          if (site && !mouth.sites.includes(id) && km.km(site.lat, site.lon, mouth.lat, mouth.lon) <= Math.max(MATCH_KM, mouth.widthM / 2000)) mouth.sites.push(id);
        }
      }
    } else {
      overlapped.add(row);
      // Its sites go with the narrower walked gap that stands for it when they lie in that one too (as the crest walk
      // matches them); the rest go to unseen and keep their own gates.
      const by = overlapsOf.get(row)!.filter((other) => standing.has(other)).sort((a, b) => a.widthM - b.widthM)[0];
      const km = new ReefIndex(by.lat);
      for (const id of row.sites) {
        const site = siteAt.get(id);
        if (site && !by.sites.includes(id) && km.km(site.lat, site.lon, by.lat, by.lon) <= Math.max(MATCH_KM, by.widthM / 2000)) by.sites.push(id);
      }
    }
  }
  for (const sills of sillsOf.values()) for (const row of sills) sillsReplaced.add(row);
  // A mouth a standing gap replaces as a sill is listed there only: under overlapped too it would come back twice on a
  // rerun.
  for (const row of sillsReplaced) overlapped.delete(row);
  // Cuts measured by hand on imagery that both walks miss (too narrow for the outline walk, a sliver in the Atlas).
  let handAdded = 0;
  const handRows: Row[] = [];
  for (const gap of handGaps) {
    const ring = outlines[gap.wayId];
    const atollIds = atollsOf.get(gap.wayId);
    if (!ring || !atollIds) throw new Error(`hand-traced-gaps.json: no outline or atoll for way ${gap.wayId}`);
    if (![gap.lat, gap.lon, gap.widthM].every(Number.isFinite) || gap.widthM < HAND_GAP_MIN_M || gap.widthM > OUTLINE_GAP_MAX_M) {
      throw new Error(`hand-traced-gaps.json: gap at ${gap.lat}, ${gap.lon} needs a lat, lon and widthM of ${HAND_GAP_MIN_M} to ${OUTLINE_GAP_MAX_M} m`);
    }
    // On the rim: the cut's middle lies on the reef, which can run some way inside the outline, but not in the lagoon.
    if (kmToRing(gap.lat, gap.lon, ring) > HAND_GAP_RIM_KM) throw new Error(`hand-traced-gaps.json: gap at ${gap.lat}, ${gap.lon} is over ${HAND_GAP_RIM_KM} km from its outline`);
    if (gap.line && kmToRing(gap.lat, gap.lon, gap.line) > gap.widthM / 1000) throw new Error(`hand-traced-gaps.json: the line of the gap at ${gap.lat}, ${gap.lon} misses it`);
    const km = new ReefIndex(ring[0][0]);
    // An open gap already there stands for it; a reef-flat sill or a replaced mouth does not (the cut is the way through).
    const open = [...walked.filter((row) => !sillsReplaced.has(row) && !overlapped.has(row) && row.reefFlatBridges !== true), ...added];
    const already = open.find((row) => row.wayId === gap.wayId && km.km(row.lat, row.lon, gap.lat, gap.lon) < row.widthM / 2000 + HAND_SAME_KM);
    if (already) {
      console.log(`hand-traced gap at ${gap.lat}, ${gap.lon} left out: the gap at ${already.lat}, ${already.lon} stands for it`);
      continue;
    }
    // The sea state meets the cut where it crosses the outline (rimLat, rimLon): along its own axis where that was traced.
    const rim = (gap.inwardDeg != null ? axisCrossing(gap, gap.inwardDeg, ring) : null) ?? nearestRimPoint(gap, ring);
    const row: Row = { atollIds, wayId: gap.wayId, lat: gap.lat, lon: gap.lon, widthM: gap.widthM, reefFlatBridges: false, sites: [], handTraced: true, rimLat: round5(rim.lat), rimLon: round5(rim.lon), ...(gap.inwardDeg != null ? { inwardDeg: gap.inwardDeg } : {}), ...(gap.line ? { line: gap.line } : {}) };
    added.push(row);
    handRows.push(row);
    handAdded += 1;
  }
  // Each hand-traced cut's sites, once every cut is known (so the file's order never matters): the catalog channel
  // sites within GAP_SITE_KM of its edge (as the map and the forecast give a gap its pins) that no other open gap's edge is nearer to (Mobula, 0.7 km from the Funadhoo Channel cut but in
  // its own 963 m gap), as the map assigns sites (gapFlows), so a narrow cut never narrows a wider gap's site.
  // A reef-flat sill a hand-traced cut lies in is that cut: the cut is the open way through, the rest is reef flat, so
  // the sill goes to sillsReplaced and the map and the forecast read the cut alone; the sea state keeps the sill too.
  for (const row of handRows) {
    const km = new ReefIndex(row.lat);
    for (const sill of walked) {
      if (sill.reefFlatBridges === true && sill.wayId === row.wayId && km.km(sill.lat, sill.lon, row.lat, row.lon) <= sill.widthM / 2000) {
        // A walked gap's sills go for good; this one still lets swell over either side of the cut (readSeaOpenings).
        if (!sillsReplaced.has(sill)) sill.cutThrough = true;
        sillsReplaced.add(sill);
        overlapped.delete(sill);
      }
    }
  }
  const openRows = [...walked.filter((row) => !sillsReplaced.has(row) && !overlapped.has(row) && row.reefFlatBridges !== true), ...added];
  for (const row of handRows) {
    const km = new ReefIndex(row.lat);
    const edge = (site: { lat: number; lon: number }, other: Mouth) => km.km(site.lat, site.lon, other.lat, other.lon) - other.widthM / 2000;
    const others = openRows.filter((other) => other !== row && other.wayId === row.wayId);
    row.sites = catalog.sites
      .filter((site) => row.atollIds.includes(site.atollId) && site.siteType != null && CHANNEL_TYPES.has(site.siteType) && edge(site, row) <= GAP_SITE_KM)
      .filter((site) => others.every((other) => edge(site, other) >= edge(site, row)))
      .map((site) => site.id);
  }
  const kept = walked.filter((row) => !sillsReplaced.has(row) && !overlapped.has(row));
  // A walked gap measured between reefs so far inside the outline that its width does not reach it left the outline shut
  // there to the boat route and the sea state, which test where they cross the outline: it is met at the clear water on the
  // outline in front of it (rimMouth). Not where that is another open gap's mouth: the way in is open there already.
  const mouthOf = (row: Row) => ({ lat: (row.rimLat as number) ?? row.lat, lon: (row.rimLon as number) ?? row.lon, widthM: (row.rimWidthM as number) ?? row.widthM });
  let met = 0;
  for (const row of openRows) {
    if (row.handTraced) continue;
    delete row.rimLat;
    delete row.rimLon;
    delete row.rimWidthM;
  }
  for (const row of openRows) {
    // Only the outlines the route and the sea state read: a flow-only one opens nothing there.
    const ring = rims.rims[row.wayId];
    if (row.handTraced || !ring || kmToRing(row.lat, row.lon, ring) <= row.widthM / 2000) continue;
    const solid = new ReefIndex(ring[0][0]);
    for (const shape of reefs[row.wayId] ?? []) solid.add(decodeRing(shape[0]));
    for (const island of islandsNear(ring)) solid.add(island);
    const mouth = rimMouth(row, ring, solid);
    if (!mouth) {
      console.log(`the gap at ${row.lat}, ${row.lon} lies inside its outline with no clear water on it: the route and the sea state do not use it`);
      continue;
    }
    const behind = openRows.some((other) => {
      if (other === row || other.wayId !== row.wayId) return false;
      const at = mouthOf(other);
      return solid.km(at.lat, at.lon, mouth.lat, mouth.lon) <= at.widthM / 2000 + BEHIND_KM;
    });
    if (behind) continue;
    row.rimLat = round5(mouth.lat);
    row.rimLon = round5(mouth.lon);
    row.rimWidthM = Math.min(row.widthM, Math.round(mouth.widthM));
    met += 1;
  }
  console.log(`${met} walked gaps lying inside their outline met at the clear water on it`);
  const matched = new Set([...kept, ...added].flatMap((row) => row.sites));
  // From the catalog, as the crest walk lists it, so a gap a rerun no longer finds puts its sites back.
  const unseen = catalog.sites
    .filter((site) => site.siteType != null && CHANNEL_TYPES.has(site.siteType) && !matched.has(site.id))
    .map((site) => site.id);
  const cutReplaced = [...sillsReplaced].filter((row) => row.trimmedFrom != null).length;
  if (sillsReplaced.size > 0) console.log(`${sillsReplaced.size - cutReplaced} reef-flat sills and ${cutReplaced} mouths cut beside islands replaced by the walked gap they lie in`);
  if (overlapped.size > 0) console.log(`${overlapped.size} crest-walk mouths overlapping a narrower walked gap or hand-traced cut on the same opening replaced by it`);
  if (offRim.length > 0) console.log(`${offRim.length} crest-walk mouths inside the lagoon, their nearer end over ${OFF_RIM_KM} km inside the outline, dropped`);
  if (trimmed + onIslands.length > 0) console.log(`${trimmed} crest-walk mouths cut to the open water beside an island, ${onIslands.length} on islands dropped`);
  if (onReefTop.length > 0) console.log(`${onReefTop.length} crest-walk mouths on a reef top, or with no way through the reef, dropped`);
  if (tracedOver.length > 0) console.log(`${tracedOver.length} crest-walk mouths across a hand-traced reef or in a closed gap dropped`);
  console.log(`${added.length - handAdded} gaps along the outlines that the crest walk missed, ${handAdded} hand-traced added (${added.filter((row) => row.sites.length > 0).length} with a channel site in them); unseen channel sites ${file.unseen?.length ?? 0} -> ${unseen.length}`);
  if (dry) {
    for (const row of added) console.log(row.wayId, row.lat, row.lon, `${row.widthM} m`, row.sites.join(" "));
    return;
  }
  // The crest walk's note, then this script's (an older wording of it replaced).
  const note = typeof file.note === "string" ? `${file.note.replace(/ fromOutline marks .*$/, "")} ${OUTLINE_NOTE}` : file.note;
  fs.writeFileSync(OUT, `${JSON.stringify({ ...file, note, openings: [...kept, ...added], unseen, tracedOver, sillsReplaced: [...sillsReplaced], overlapped: [...overlapped], onIslands, offRim, onReefTop }, null, 2)}\n`);
}

/** Whether a point lies inside a closed outline. */
function insideRing(lat: number, lon: number, ring: readonly LatLon[]): boolean {
  let inside = false;
  for (let index = 0, last = ring.length - 1; index < ring.length; last = index, index += 1) {
    const [[aLat, aLon], [bLat, bLon]] = [ring[last], ring[index]];
    if (aLat > lat !== bLat > lat && lon < ((bLon - aLon) * (lat - aLat)) / (bLat - aLat) + aLon) inside = !inside;
  }
  return inside;
}

/** Where the line through a gap's middle along its axis crosses the outline, nearest the middle; null for nowhere within HAND_GAP_AXIS_KM. */
function axisCrossing(gap: Mouth, inwardDeg: number, ring: readonly LatLon[]): { lat: number; lon: number } | null {
  const kmLon = 111.32 * Math.cos((gap.lat * Math.PI) / 180);
  const [ux, uy] = [Math.sin((inwardDeg * Math.PI) / 180), Math.cos((inwardDeg * Math.PI) / 180)];
  let best: number | null = null;
  for (let index = 0; index + 1 < ring.length; index += 1) {
    const [ax, ay] = [(ring[index][1] - gap.lon) * kmLon, (ring[index][0] - gap.lat) * 110.57];
    const [bx, by] = [(ring[index + 1][1] - gap.lon) * kmLon, (ring[index + 1][0] - gap.lat) * 110.57];
    // Each end's distance to the side of the axis: the piece crosses it where these change sign.
    const [aSide, bSide] = [ax * uy - ay * ux, bx * uy - by * ux];
    if (aSide > 0 === bSide > 0) continue;
    const share = aSide / (aSide - bSide);
    const along = (ax + share * (bx - ax)) * ux + (ay + share * (by - ay)) * uy;
    if (Math.abs(along) <= HAND_GAP_AXIS_KM && (best == null || Math.abs(along) < Math.abs(best))) best = along;
  }
  return best == null ? null : { lat: gap.lat + (best * uy) / 110.57, lon: gap.lon + (best * ux) / kmLon };
}

/** Distance from a point to a closed outline, km. */
function kmToRing(lat: number, lon: number, ring: readonly LatLon[]): number {
  const kmLon = 111.32 * Math.cos((lat * Math.PI) / 180);
  let best = Infinity;
  for (let index = 0; index + 1 < ring.length; index += 1) {
    const [a, b] = [ring[index], ring[index + 1]];
    const [ax, ay, bx, by] = [a[1] * kmLon, a[0] * 110.57, b[1] * kmLon, b[0] * 110.57];
    const [x, y] = [lon * kmLon, lat * 110.57];
    const [dx, dy] = [bx - ax, by - ay];
    const share = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1e-12)));
    best = Math.min(best, Math.hypot(x - ax - share * dx, y - ay - share * dy));
  }
  return best;
}

function round5(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}

main();
