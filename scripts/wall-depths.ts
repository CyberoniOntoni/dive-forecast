import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import { resolveBearing } from "../lib/bearing";
import { routeFor } from "../lib/load-site";
import { rimForAtoll } from "../lib/rim";
import { readCatalog } from "../lib/store";
import type { Catalog } from "../lib/types";
import { writeSites } from "./sites-file";

/**
 * The seabed off each outer wall whose current runs along the reef, on the Rasheed et al. (2021) Maldives bathymetry
 * grid (doi:10.1029/2020EA001207): the median depth 100-500 m seaward of the pin, 250 m either side along the reef,
 * and how far out the seabed first reaches 50 m.
 *
 *   npm run wall-depths              print the table
 *   npm run wall-depths -- --write   also store gridSeabedDepthM in data/sites.json
 *
 * Catalog data: the forecast does not read it. Seaward of a wall the grid interpolates sparse chart soundings, so it
 * shows a slope where the wall drops near vertically (only 17 of 81 walls reached 50 m within 100 m on it in Dec 2026). A seabed
 * shallower than 20 m flags a pin on a reef flat or faro, or a bearing that does not point out to sea: check it.
 */
const DEPTHS_PY = path.join(process.cwd(), "scripts", "wall-depths.py");
const SHALLOW_M = 20;

type Seabed = { id: string; seabedM?: number; to50M?: number | null };

function main(): void {
  const write = process.argv.includes("--write");
  const catalog = readCatalog();
  const input = catalog.sites.flatMap((site) => {
    const atoll = catalog.atolls.find((item) => item.id === site.atollId);
    const route = routeFor(site, catalog.sites, atoll)?.route;
    // Outer walls and the strait walls of Vaadhoo Kandu, both read along the reef.
    if (!atoll || (route !== "along-reef" && route !== "strait")) return [];
    const inward = resolveBearing(site, catalog.sites, { lat: atoll.oceanLat, lon: atoll.oceanLon }, rimForAtoll(atoll)).deg;
    return [{ id: site.id, atollId: site.atollId, lat: site.lat, lon: site.lon, inward }];
  });
  const result = spawnSync("python3", [DEPTHS_PY], { input: JSON.stringify(input), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(result.stderr || "wall-depths.py failed");
  const seabeds = new Map((JSON.parse(result.stdout) as Seabed[]).map((item) => [item.id, item]));
  // Written onto the file's own rows: the catalog as read carries derived fields that do not belong in it.
  const stored = (JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "sites.json"), "utf8")) as Catalog).sites;

  console.log("site,atoll,inward_deg,seabed_m,to_50m_m,note");
  for (const site of input) {
    const seabed = seabeds.get(site.id);
    const seabedM = seabed?.seabedM == null ? undefined : Math.round(seabed.seabedM);
    const note = seabedM == null ? "no reading" : seabedM < SHALLOW_M ? "shallow: pin on a reef flat or bearing not out to sea?" : "";
    console.log([site.id, site.atollId, Math.round(site.inward), seabedM ?? "", seabed?.to50M ?? "", note].join(","));
    const row = stored.find((item) => item.id === site.id);
    if (!write || !row) continue;
    if (seabedM == null) delete row.gridSeabedDepthM;
    else row.gridSeabedDepthM = seabedM;
  }
  if (!write) return;
  // A site no longer a wall keeps no stale reading.
  const kept = new Set<string>(input.map((site) => site.id));
  for (const row of stored) if (!kept.has(row.id)) delete row.gridSeabedDepthM;
  writeSites(stored);
}

main();
