/**
 * Approved "Wrong pin?" moves of catalog sites (lib/pin-moves.ts) that data/sites.json does not have yet: printed, and
 * with --write put into the catalog. Pins added in the app moved when the moderator approved; only catalog pins wait
 * here, since their depths, gap widths, bearings and sample points are worked out from the position.
 *
 *   npm run d1:export                       the live store as data/store.json (needs wrangler signed in)
 *   npm run pin-moves                       list the moves waiting, from data/store.json
 *   npm run pin-moves -- other.json         from another store file
 *   npm run pin-moves -- --write            also move those pins in data/sites.json
 *
 * After --write: npm run audit-sites, then the scripts that read the position (channel-depths, lagoon-depths --write,
 * gap-widths --write, wall-depths --write, sample-floors, shelter-grid if a lagoon pin moved), and bump
 * FORECAST_MODEL_VERSION. A move leaves the list on /moderation once the deployed catalog pin stands at its spot.
 */
import fs from "fs";
import path from "path";
import { latestMoveBySite, movesToApply } from "../lib/pin-moves";
import { moveSummary, spotLabel } from "../lib/pin-move-limits";
import { normalizeStore } from "../lib/store-d1";
import type { Catalog } from "../lib/types";
import { writeSites } from "./sites-file";

const args = process.argv.slice(2);
const write = args.includes("--write");
const storeFile = path.resolve(args.find((arg) => !arg.startsWith("--")) ?? path.join("data", "store.json"));
if (!fs.existsSync(storeFile)) {
  console.error(`${storeFile} not found. Run npm run d1:export first.`);
  process.exit(1);
}
const store = normalizeStore(JSON.parse(fs.readFileSync(storeFile, "utf8")));
const catalog = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "sites.json"), "utf8")) as Catalog;
const byId = new Map(catalog.sites.map((site) => [site.id, site]));
const waiting = movesToApply(store.pinMoves, (siteId) => {
  const site = byId.get(siteId);
  return site ? { lat: site.lat, lon: site.lon } : null;
});
if (waiting.length === 0) {
  console.log("No approved catalog pin moves to apply.");
  process.exit(0);
}
const latest = latestMoveBySite(waiting);
for (const move of waiting) {
  const site = byId.get(move.siteId)!;
  const overtaken = latest.get(move.siteId) !== move ? "  (overtaken by a later move of the same pin)" : "";
  console.log(
    `${site.id}  ${site.name}: ${spotLabel(move.from)} -> ${spotLabel(move.to)}, ${moveSummary(move.from, move.to)}, approved ${(move.reviewedAt ?? "").slice(0, 10)}${overtaken}`,
  );
}
if (!write) {
  console.log("\nRun with --write to move these pins in data/sites.json.");
  process.exit(0);
}
for (const [siteId, move] of latest) {
  const site = byId.get(siteId)!;
  site.lat = move.to.lat;
  site.lon = move.to.lon;
  // The spot now comes from a diver who dived it, checked by a moderator, not from imagery.
  delete site.pinPlacement;
  delete site.pinNote;
}
writeSites(catalog.sites);
console.log(
  `\nMoved ${latest.size} pin${latest.size === 1 ? "" : "s"} in data/sites.json. Now run npm run audit-sites, the depth and gap scripts for these sites, and bump FORECAST_MODEL_VERSION.`,
);
