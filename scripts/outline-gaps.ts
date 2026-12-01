import fs from "fs";
import path from "path";
import { decodeRing } from "../lib/atlas-overlays";
import { OPENING_MIN_M } from "../lib/openings";
import { readCatalog } from "../lib/store";
import { gapsAlong, mostlyOnReefTop, ReefIndex, trimToOpenWater, type LatLon } from "../lib/outline-gaps";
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
const CHANNEL_TYPES = new Set<SiteType>(["pass", "channel-thila", "corner"]);
const OUTLINE_NOTE =
  "fromOutline marks a gap walked along the outline (npm run outline-gaps), which a second reef behind it hid from the crest walk; its width is between the reef nearest the outline on either side, up to 5 km (the crest walk's maxM is 3 km). sillsReplaced holds crest-walk mouths that reef flat bridges, under half as wide as a walked gap beside them, and mouths cut beside an island (trimmedFrom) lying within a walked gap at least as wide, which that gap replaces. trimmedFrom marks a crest-walk mouth cut to the open water beside an island on it (the crest walk sees no islands), with the mouth as found and its sites; onIslands holds the mouths with under minM open beside the islands, or what is open mostly reef top, dropped. offRim holds crest-walk mouths whose nearer end is over 1.5 km inside the outline, between lagoon reefs, dropped. onReefTop holds crest-walk mouths, neither a sill nor holding a catalog channel site, whose line lies mostly on a reef top (reef with no crest mapped), dropped.";

type Mouth = { lat: number; lon: number; widthM: number };
type Row = Record<string, unknown> & Mouth & { wayId: string; atollIds: string[]; sites: string[]; fromOutline?: boolean; trimmedFrom?: Mouth & { sites: string[]; alongM?: unknown } };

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
  const file = JSON.parse(fs.readFileSync(OUT, "utf8")) as { openings: Row[]; unseen?: string[]; tracedOver?: Row[]; sillsReplaced?: Row[]; onIslands?: Row[]; offRim?: Row[]; onReefTop?: Row[]; [key: string]: unknown };
  // A crest-walk mouth with a hand-traced reef across it was a hole in the Atlas (cloud), not a gap: dropped, and kept
  // aside under tracedOver; a rerun of atoll-openings brings it back, and this script drops it again.
  const tracedFile = path.join(ROOT, "data", "sources", "hand-traced-reefs.json");
  const tracedRings = fs.existsSync(tracedFile)
    ? (JSON.parse(fs.readFileSync(tracedFile, "utf8")) as { reefs: { ring: LatLon[] }[] }).reefs.map(({ ring }) => ring)
    : [];
  const traced = new ReefIndex(tracedRings[0]?.[0][0] ?? 4);
  for (const ring of tracedRings) traced.add(ring);
  // The mouths dropped last time are judged again, so one whose traced reef has gone comes back.
  const catalog = readCatalog();
  const siteAt = new Map(catalog.sites.map((site) => [site.id, site]));
  // A mouth cut to the open water beside an island is judged again from what the crest walk found.
  const crest = [
    ...file.openings.filter((row) => !row.fromOutline),
    ...(file.tracedOver ?? []),
    ...(file.sillsReplaced ?? []),
    ...(file.onIslands ?? []),
    ...(file.offRim ?? []),
    ...(file.onReefTop ?? []),
  ].map(
    ({ trimmedFrom, ...row }) => (trimmedFrom ? { ...row, ...trimmedFrom } : row),
  );
  const tracedOver = crest.filter((row) => traced.within(row.lat, row.lon, row.widthM / 2000));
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
  const walked = crest
    .filter((row) => !tracedOver.includes(row))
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
      const open = trimToOpenWater(row, ring, islandsOf.get(row.wayId)!, OPENING_MIN_M, reefTopsOf.get(row.wayId));
      if (open === row) {
        // A mouth with no island on it but mostly on a reef top (islands not counted) is reef with no crest mapped,
        // not a gap. A sill (it opens no gate and stays a shallow gap for sea state and the boat route) and a mouth
        // holding a catalog channel site (matched from the catalog now, so a site typed since the crest walk counts)
        // are left as found.
        const holdsSite = catalog.sites.some(
          (site) =>
            site.siteType != null &&
            CHANNEL_TYPES.has(site.siteType) &&
            row.atollIds.includes(site.atollId) &&
            islandsOf.get(row.wayId)!.km(site.lat, site.lon, row.lat, row.lon) <= Math.max(MATCH_KM, row.widthM / 2000),
        );
        if (!row.reefFlatBridges && !holdsSite && mostlyOnReefTop(row, ring, reefOnlyOf.get(row.wayId)!)) {
          onReefTop.push(row);
          return [];
        }
        return [row];
      }
      if (!open) {
        onIslands.push(row);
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
  const atollsOf = new Map<string, string[]>();
  for (const atoll of catalog.atolls) {
    const wayId = atoll.rimSourceUrl?.replace(/\/+$/, "").split("/").pop();
    if (wayId) atollsOf.set(wayId, [...(atollsOf.get(wayId) ?? []), atoll.id]);
  }
  const added: Row[] = [];
  const sillsReplaced = new Set<Row>();
  for (const [wayId, ring] of Object.entries(outlines).sort(([a], [b]) => a.localeCompare(b))) {
    const atollIds = atollsOf.get(wayId);
    if (!atollIds) continue;
    const reef = new ReefIndex(ring[0][0]);
    for (const shape of reefs[wayId] ?? []) reef.add(decodeRing(shape[0]));
    for (const island of islandsNear(ring)) reef.add(island);
    for (const gap of gapsAlong(ring, reef)) {
      if (gap.widthM < OPENING_MIN_M || gap.widthM > OUTLINE_GAP_MAX_M) continue;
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
      for (const row of sills) sillsReplaced.add(row);
      const sites = catalog.sites
        .filter((site) => atollIds.includes(site.atollId) && site.siteType != null && CHANNEL_TYPES.has(site.siteType) && reef.km(site.lat, site.lon, gap.lat, gap.lon) <= Math.max(MATCH_KM, gap.widthM / 2000))
        .map((site) => site.id);
      // A replaced sill's sites go with the gap that replaces it.
      for (const id of sills.flatMap((row) => row.sites)) if (!sites.includes(id)) sites.push(id);
      added.push({ atollIds, wayId, lat: round5(gap.lat), lon: round5(gap.lon), widthM: Math.round(gap.widthM), alongM: Math.round(gap.alongM), reefFlatBridges: false, sites, fromOutline: true });
    }
  }
  const kept = walked.filter((row) => !sillsReplaced.has(row));
  const matched = new Set([...kept, ...added].flatMap((row) => row.sites));
  // From the catalog, as the crest walk lists it, so a gap a rerun no longer finds puts its sites back.
  const unseen = catalog.sites
    .filter((site) => site.siteType != null && CHANNEL_TYPES.has(site.siteType) && !matched.has(site.id))
    .map((site) => site.id);
  const cutReplaced = [...sillsReplaced].filter((row) => row.trimmedFrom != null).length;
  if (sillsReplaced.size > 0) console.log(`${sillsReplaced.size - cutReplaced} reef-flat sills and ${cutReplaced} mouths cut beside islands replaced by the walked gap they lie in`);
  if (offRim.length > 0) console.log(`${offRim.length} crest-walk mouths inside the lagoon, their nearer end over ${OFF_RIM_KM} km inside the outline, dropped`);
  if (trimmed + onIslands.length > 0) console.log(`${trimmed} crest-walk mouths cut to the open water beside an island, ${onIslands.length} on islands dropped`);
  if (onReefTop.length > 0) console.log(`${onReefTop.length} crest-walk mouths mostly on a reef top dropped`);
  if (tracedOver.length > 0) console.log(`${tracedOver.length} crest-walk mouths across a hand-traced reef dropped`);
  console.log(`${added.length} gaps along the outlines that the crest walk missed (${added.filter((row) => row.sites.length > 0).length} with a channel site in them); unseen channel sites ${file.unseen?.length ?? 0} -> ${unseen.length}`);
  if (dry) {
    for (const row of added) console.log(row.wayId, row.lat, row.lon, `${row.widthM} m`, row.sites.join(" "));
    return;
  }
  // The crest walk's note, then this script's (an older wording of it replaced).
  const note = typeof file.note === "string" ? `${file.note.replace(/ fromOutline marks .*$/, "")} ${OUTLINE_NOTE}` : file.note;
  fs.writeFileSync(OUT, `${JSON.stringify({ ...file, note, openings: [...kept, ...added], unseen, tracedOver, sillsReplaced: [...sillsReplaced], onIslands, offRim, onReefTop }, null, 2)}\n`);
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
