/**
 * Writes data/lagoon-paths.json: how the water of each opening round an outline spreads to each catalog lagoon site on
 * it, round the reefs and islands (lib/lagoon-solve.ts, read by lib/lagoon-paths.ts).
 *
 *   npm run lagoon-paths
 *
 * Needs no network; about a minute and a half. Rerun after rims, openings, channels, open-rim, rim-reefs, islands or a
 * lagoon site's pin change, then bump FORECAST_MODEL_VERSION.
 */
import fs from "fs";
import path from "path";
import type { LagoonPathsFile } from "../lib/lagoon-paths";
import { solveLagoonPaths } from "../lib/lagoon-solve";
import { rimWayId } from "../lib/rim";
import { readCatalog } from "../lib/store";
import type { Site } from "../lib/types";

const catalog = readCatalog();
const file: LagoonPathsFile = { note: "Written by npm run lagoon-paths; see lib/lagoon-paths.ts.", outlines: {}, sites: {} };
const wayOf = new Map(catalog.atolls.filter((atoll) => atoll.rimSourceUrl).map((atoll) => [atoll.id, rimWayId(atoll)]));
const byOutline = new Map<string, Site[]>();
for (const site of catalog.sites) {
  const wayId = wayOf.get(site.atollId);
  if (site.siteType === "lagoon" && wayId) byOutline.set(wayId, [...(byOutline.get(wayId) ?? []), site]);
}

for (const [wayId, sites] of byOutline) {
  const solved = solveLagoonPaths(wayId, sites, console.log);
  if (!solved) continue;
  file.outlines[wayId] = solved.openings;
  Object.assign(file.sites, solved.sites);
  console.log(`${wayId}: ${solved.openings.length} openings, ${sites.length} lagoon sites`);
}
fs.writeFileSync(
  path.join(process.cwd(), "data", "lagoon-paths.json"),
  `{"note":${JSON.stringify(file.note)},\n"outlines":{\n${Object.entries(file.outlines).map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`).join(",\n")}},\n"sites":{\n${Object.entries(file.sites).map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`).join(",\n")}}}\n`,
);
