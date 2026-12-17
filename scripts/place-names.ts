import fs from "fs";
import path from "path";
import { atollNames, islandNames, type IslandNameFixes, type Land, type OverpassElement } from "../lib/place-names-build";
import type { PlaceNames } from "../lib/place-names";
import { ringBox } from "../lib/rim";

/**
 * Writes public/overlays/place-names.json, the map's "Place names" overlay (lib/place-names.ts), read by the web map and
 * the Android app:
 *
 * - atoll names: the catalog's atolls (data/sites.json), each placed in its lagoon on its outline from data/rims.json;
 * - island names: OpenStreetMap's place=island and place=islet names in the Maldives, from the Overpass API (needs
 *   network), each sized from its outline or from the land polygon round it (data/islands.json), never by a resort's
 *   brand, with the hand fixes in data/sources/island-names.json.
 *
 *   npm run place-names                    # atolls and islands
 *   npm run place-names -- --atolls-only   # atolls only; keeps the islands already in the file (no network)
 */
const ROOT = process.cwd();
const OUT = path.join(ROOT, "public", "overlays", "place-names.json");
/** Any Overpass server; OVERPASS_URL picks another where the main one is busy or blocked (one of its listed mirrors). */
const OVERPASS = process.env.OVERPASS_URL ?? "https://overpass-api.de/api/interpreter";
/** The islands file's box (scripts/islands.ts): the whole chain, Ihavandhippolhu to Addu. */
const BBOX = "-1.0,72.4,7.3,74.0";
const QUERY = `[out:json][timeout:180][bbox:${BBOX}];
nwr["place"~"^(island|islet)$"]["name"]->.named;
(way.named; relation.named;);
out geom;
node.named;
out;`;

const ATTRIBUTION =
  "Island names (c) OpenStreetMap contributors, ODbL (place=island and islet, from the Overpass API). Atoll names from the app's catalog, placed on OpenStreetMap atoll outlines. Regenerate with npm run place-names.";

type Catalog = {
  atolls: { id: string; name: string; rimSourceUrl: string }[];
  sites: { atollId: string; lat: number; lon: number }[];
};

async function main(): Promise<void> {
  const atollsOnly = process.argv.includes("--atolls-only");
  const catalog = readJson<Catalog>(path.join(ROOT, "data", "sites.json"));
  const rimFile = readJson<{ rims: Record<string, [number, number][]>; flowRims?: Record<string, [number, number][]> }>(
    path.join(ROOT, "data", "rims.json"),
  );
  // The atoll's own rim before a flow-only shape with the same way id, as lib/rim.ts reads them.
  const outlines = new Map(Object.entries({ ...(rimFile.flowRims ?? {}), ...rimFile.rims }));
  const atolls = atollNames(catalog.atolls, outlines, catalog.sites);

  let islands: PlaceNames["islands"];
  if (atollsOnly) {
    islands = fs.existsSync(OUT) ? readJson<PlaceNames>(OUT).islands : [];
  } else {
    const land: Land[] = readJson<{ islands: { areaHa: number; ring: [number, number][] }[] }>(
      path.join(ROOT, "data", "islands.json"),
    ).islands.map((island) => ({ ...island, box: ringBox(island.ring) }));
    const fixes = readJson<IslandNameFixes>(path.join(ROOT, "data", "sources", "island-names.json"));
    islands = islandNames(await overpass(), land, fixes);
  }

  const body: PlaceNames = { attribution: ATTRIBUTION, atolls, islands };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, `${JSON.stringify(body)}\n`);
  console.log(`${atolls.length} atoll and ${islands.length} island names written to ${path.relative(ROOT, OUT)}`);
}

async function overpass(): Promise<OverpassElement[]> {
  const response = await fetch(OVERPASS, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "dive-current place-names script" },
    body: new URLSearchParams({ data: QUERY }),
  });
  if (!response.ok) throw new Error(`Overpass answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
  const answer = (await response.json()) as { elements?: OverpassElement[]; remark?: string };
  // A timeout or out-of-memory comes back as 200 with a remark and no or some of the elements: never write that over
  // the names already there.
  if (answer.remark) throw new Error(`Overpass did not finish: ${answer.remark.slice(0, 300)}; the names file is unchanged`);
  const elements = answer.elements ?? [];
  if (elements.length === 0) throw new Error("Overpass found no named islands; the names file is unchanged");
  return elements;
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
