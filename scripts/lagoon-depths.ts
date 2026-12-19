import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import { routeFor } from "../lib/load-site";
import { GRID_FLOOR_LIMIT_M, lagoonDepthFactor } from "../lib/lagoon-flow";
import { readCatalog } from "../lib/store";
import type { Catalog } from "../lib/types";
import { writeSites } from "./sites-file";

/**
 * The lagoon floor round each lagoon site on the Rasheed et al. (2021) Maldives bathymetry grid (doi:10.1029/2020EA001207):
 * the median depth of the cells deeper than 5 m within 1 km of the pin.
 *
 *   npm run lagoon-depths              print the table
 *   npm run lagoon-depths -- --write   also store gridFloorDepthM in data/sites.json (a site with no reading loses it)
 *
 * The grid (Surface0_35s.nc, 3 GB) goes in data/sources/rasheed-2021/, as for channel-depths. Rerun after adding lagoon
 * sites or moving pins; the forecast changes, so bump FORECAST_MODEL_VERSION.
 */
const DEPTHS_PY = path.join(process.cwd(), "scripts", "lagoon-depths.py");

type Floor = { id: string; floorM?: number; waterShare?: number };

function main(): void {
  const write = process.argv.includes("--write");
  const catalog = readCatalog();
  const sites = catalog.sites.filter(
    (site) => routeFor(site, catalog.sites, catalog.atolls.find((atoll) => atoll.id === site.atollId))?.route === "lagoon",
  );
  const input = sites.map((site) => ({ id: site.id, lat: site.lat, lon: site.lon }));
  const result = spawnSync("python3", [DEPTHS_PY], { input: JSON.stringify(input), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(result.stderr || "lagoon-depths.py failed");
  const floors = new Map((JSON.parse(result.stdout) as Floor[]).map((floor) => [floor.id, floor]));

  // Written onto the file's own rows: the catalog as read carries derived fields that do not belong in it.
  const stored = (JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "sites.json"), "utf8")) as Catalog).sites;
  console.log("site,atoll,floor_m,water_share,factor,note");
  for (const site of sites) {
    const floor = floors.get(site.id);
    const floorM = floor?.floorM == null ? undefined : Math.round(floor.floorM);
    const note = floorM == null ? "no water cells" : floorM < GRID_FLOOR_LIMIT_M ? "at the satellite limit" : "";
    console.log([site.id, site.atollId, floorM ?? "", floor?.waterShare?.toFixed(2) ?? "", lagoonDepthFactor(floorM).toFixed(2), note].join(","));
    const row = stored.find((item) => item.id === site.id);
    if (!write || !row) continue;
    if (floorM == null) delete row.gridFloorDepthM;
    else row.gridFloorDepthM = floorM;
  }
  if (!write) return;
  // A site no longer on the lagoon route keeps no stale reading.
  const kept = new Set<string>(sites.map((site) => site.id));
  for (const row of stored) if (!kept.has(row.id)) delete row.gridFloorDepthM;
  writeSites(stored);
}

main();
