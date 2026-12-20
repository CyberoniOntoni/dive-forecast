import fs from "fs";
import path from "path";
import { routeFor } from "../lib/load-site";
import { readCatalog } from "../lib/store";
import type { Catalog } from "../lib/types";
import { writeSites } from "./sites-file";

/**
 * The reef-gap width at each channel-model site: the narrowest gap in data/openings.json that names the site, measured
 * reef edge to reef edge on the Allen Coral Atlas outlines (`atoll-openings`, `outline-gaps`).
 *
 *   npm run gap-widths              print the table
 *   npm run gap-widths -- --write   also store gapWidthM in data/sites.json (a site no gap names loses it)
 *
 * With the site's published dive depth it sizes a channel that has neither a published section nor an `ok` grid
 * crossing (sectionInput in lib/forecast.ts). Rerun after `atoll-openings`/`outline-gaps` or adding sites, then bump
 * FORECAST_MODEL_VERSION.
 */
type Opening = { widthM: number; sites?: string[] };

function main(): void {
  const write = process.argv.includes("--write");
  const catalog = readCatalog();
  const openings = (JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "openings.json"), "utf8")) as { openings: Opening[] }).openings;
  // A gap that names a follower (flowFromSiteId) belongs to the channel it follows, whose forecast it shows.
  const owner = new Map(catalog.sites.map((site) => [site.id, site.flowFromSiteId ?? site.id]));
  const widths = new Map<string, number>();
  for (const gap of openings) {
    for (const named of gap.sites ?? []) {
      const id = owner.get(named) ?? named;
      widths.set(id, Math.min(widths.get(id) ?? Infinity, gap.widthM));
    }
  }
  const channel = new Set(
    catalog.sites
      .filter((site) => routeFor(site, catalog.sites, catalog.atolls.find((atoll) => atoll.id === site.atollId))?.route === "channel")
      .map((site) => site.id),
  );
  console.log("site,atoll,gap_width_m,atlas_width_m,dive_max_m");
  for (const site of catalog.sites) {
    if (!channel.has(site.id)) continue;
    console.log([site.id, site.atollId, widths.get(site.id) ?? "", site.atlasWidthM ?? "", site.diveMaxM ?? ""].join(","));
  }
  if (!write) return;
  // Written onto the file's own rows: the catalog as read carries derived fields that do not belong in it.
  const stored = (JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "sites.json"), "utf8")) as Catalog).sites;
  for (const row of stored) {
    const width = channel.has(row.id) ? widths.get(row.id) : undefined;
    if (width == null) delete row.gapWidthM;
    else row.gapWidthM = Math.round(width);
  }
  writeSites(stored);
}

main();
