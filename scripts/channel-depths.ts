import { spawnSync } from "child_process";
import path from "path";
import { resolveBearing } from "../lib/bearing";
import { routeFor } from "../lib/load-site";
import { rimForAtoll } from "../lib/rim";
import { readCatalog } from "../lib/store";

/**
 * Candidate channel depths from the Rasheed et al. (2021) Maldives bathymetry grid
 * (doi:10.1029/2020EA001207). Prints a table and writes nothing: values are reviewed before they go
 * into data/sites.json as gridDepthMeanM / gridDepthMaxM. The grid (Surface0_35s.nc, 3 GB) is linked
 * from the paper's data availability statement and goes in data/sources/rasheed-2021/.
 */
const DEPTHS_PY = path.join(process.cwd(), "scripts", "channel-depths.py");
/**
 * The grid's satellite depths stop near 15-20 m (Sentinel-2 above 20 m, chart soundings below); a crossing whose
 * deepest point is shallower than this probably stops at that limit rather than at the channel floor.
 */
const SATURATED_M = 20;
/**
 * Divers going this much deeper than the crossing's deepest point means the grid floor is too shallow. Only that way
 * round: a thila inside a channel is dived shallower than the channel floor, which says nothing about the grid. The
 * margin allows for dives that reach deeper on the outer slope at the channel mouth.
 */
const DIVE_DEEPER_M = 5;
/** Deeper than this, the crossing has run onto the ocean slope rather than the channel floor. */
const OCEAN_SLOPE_M = 50;
/** Wider than this, the crossing is open lagoon rather than a channel. */
const OPEN_WATER_M = 2500;
/** Grid and Atlas widths further apart than this mean the two crossed different gaps. */
const WIDTH_MISMATCH = 0.35;

type Section = { id: string; widthM?: number; meanM?: number; maxM?: number; inwardM?: number };

function main(): void {
  const catalog = readCatalog();
  // Every site the channel model runs at, funnel walls by a pass included: the section is what sizes its range.
  const sites = catalog.sites.filter(
    (site) => routeFor(site, catalog.sites, catalog.atolls.find((atoll) => atoll.id === site.atollId))?.route === "channel",
  );
  const input = sites.flatMap((site) => {
    const atoll = catalog.atolls.find((item) => item.id === site.atollId);
    if (!atoll) return [];
    const outside = { lat: atoll.oceanLat, lon: atoll.oceanLon };
    const inward = resolveBearing(site, catalog.sites, outside, rimForAtoll(atoll)).deg;
    return [{ id: site.id, lat: site.lat, lon: site.lon, inward }];
  });
  const result = spawnSync("python3", [DEPTHS_PY], { input: JSON.stringify(input), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(result.stderr || "channel-depths.py failed");
  const sections = JSON.parse(result.stdout) as Section[];

  console.log("site,type,atoll,atlas_width_m,grid_width_m,mean_m,max_m,inward_m,confidence,reason");
  for (const section of sections) {
    const site = sites.find((item) => item.id === section.id)!;
    if (section.widthM == null || section.meanM == null || section.maxM == null) {
      console.log([site.id, site.siteType, site.atollId, site.atlasWidthM ?? "", "", "", "", "", "", "no closed crossing"].join(","));
      continue;
    }
    const reason = lowReason(section.widthM, section.maxM, site.atlasWidthM, site.diveMaxM, section.inwardM ?? 0);
    console.log(
      [
        site.id,
        site.siteType,
        site.atollId,
        site.atlasWidthM ?? "",
        section.widthM,
        Math.round(section.meanM),
        Math.round(section.maxM),
        section.inwardM ?? 0,
        reason ? "low" : "ok",
        reason ?? "",
      ].join(","),
    );
  }
}

function lowReason(widthM: number, maxM: number, atlasWidthM?: number, diveMaxM?: number, inwardM = 0): string | null {
  if (maxM < SATURATED_M) return "floor at the satellite depth limit";
  if (diveMaxM != null && diveMaxM >= maxM + DIVE_DEEPER_M) return "divers go deeper than the grid floor";
  if (maxM > OCEAN_SLOPE_M) return "crossing reaches the ocean slope";
  if (widthM > OPEN_WATER_M) return "crossing is open lagoon";
  if (atlasWidthM != null && Math.abs(widthM - atlasWidthM) / atlasWidthM > WIDTH_MISMATCH) return "width disagrees with the Atlas";
  // Stepped in from a pin on the outer slope, the crossing may have found a gap behind the pass rather than the pass.
  if (inwardM > 0 && atlasWidthM == null) return "crossing stepped inward with no Atlas width to confirm it";
  return null;
}

main();
