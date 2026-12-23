import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import { resolveBearing } from "../lib/bearing";
import { channelForPin, channelId, channelSite, readChannels, type Channel } from "../lib/channels";
import { HYDRAULIC_DEPTH_KINDS, constrictionFactor, UNKNOWN_CHANNEL_DEPTH_M } from "../lib/forecast";
import { rimForAtoll } from "../lib/rim";
import { crossesRim } from "../lib/site-type";
import { readCatalog } from "../lib/store";
import type { Site } from "../lib/types";

/**
 * Measures every channel (each open reef gap of data/openings.json) and writes data/channels.json: its width, its
 * depth and where each came from. The forecast sizes a channel by these alone; a dive site's own numbers count only
 * here, as readings of the channel it is in.
 *
 *   npm run channels -- [grid.nc]        prints the table
 *   npm run channels -- --write [grid.nc]
 *
 * Width: a published width that comes with a published mean or typical depth, the two being one section; else the gap
 * as traced, reef edge to reef edge. An Atlas width checked by eye at a pin in it is taken instead where
 * the two are more than WIDTH_MISMATCH apart, unless the gap was traced by hand.
 *
 * Depth, the first there is:
 * 1. a published mean or typical depth at a site in the channel;
 * 2. the bathymetry grid's mean depth (Rasheed 2021, scripts/gap-depths.py) across this gap, where the crossing is
 *    plainly of this channel and its mean is below the satellite's limit; else such a crossing at a site in it (`ok`);
 * 3. how deep the channel is dived, or the grid's mean floor where the crossing is of this channel and reads deeper.
 * None: the forecast takes the section as deep as a pass gets, which never adds a boost the width alone does not show.
 *
 * Needs the grid (README, data/sources/rasheed-2021/) and python3 with netCDF4. Rerun after `atoll-openings`,
 * `outline-gaps` or adding sites; then `sample-floors`, and bump FORECAST_MODEL_VERSION.
 */
const OUT = path.join(process.cwd(), "data", "channels.json");
const GAP_DEPTHS_PY = path.join(process.cwd(), "scripts", "gap-depths.py");
const WIDTH_MISMATCH = 0.35;
/**
 * The grid's satellite depths stop near here: a mean no deeper is at best "at least this deep", as the passes divers
 * know to be 25 to 35 m deep read 9 to 17 m on it.
 */
const SATURATED_M = 20;
/** Deeper than this, the crossing has run onto the ocean slope. */
const OCEAN_SLOPE_M = 50;
/** Divers going this much deeper than the crossing's deepest point means the grid reads too shallow. */
const DIVE_DEEPER_M = 5;

type Section = { id: string; widthM?: number; meanM?: number; maxM?: number };

function sections(channels: readonly Channel[], grid: string | undefined): Map<string, Section> {
  const catalog = readCatalog();
  const input = channels.map((channel) => {
    const atoll = catalog.atolls.find((item) => channel.atollIds.includes(item.id))!;
    const outside = { lat: atoll.oceanLat, lon: atoll.oceanLon };
    const inwardDeg = resolveBearing(channelSite(channel, atoll.id), [], outside, rimForAtoll(atoll)).deg;
    return { id: channel.id, lat: channel.lat, lon: channel.lon, widthM: channel.gapWidthM, inwardDeg };
  });
  const result = spawnSync("python3", [GAP_DEPTHS_PY, ...(grid ? [grid] : [])], {
    input: JSON.stringify(input),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(result.stderr || "gap-depths.py failed");
  return new Map((JSON.parse(result.stdout) as Section[]).map((section) => [section.id, section]));
}

function main(): void {
  const args = process.argv.slice(2);
  const catalog = readCatalog();
  const channels = readChannels();
  const grid = sections(channels, args.find((arg) => !arg.startsWith("--")));
  const traced = new Set(
    (JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "openings.json"), "utf8")) as {
      openings: { wayId: string; lat: number; lon: number; handTraced?: boolean }[];
    }).openings.flatMap((gap) => (gap.handTraced ? [channelId(gap)] : [])),
  );
  const pins = new Map<string, Site[]>();
  for (const site of catalog.sites) {
    if (!crossesRim(site, catalog.sites)) continue;
    const atoll = catalog.atolls.find((item) => item.id === site.atollId);
    const channel = atoll ? channelForPin(site) : null;
    if (channel) pins.set(channel.id, [...(pins.get(channel.id) ?? []), site]);
  }
  const rows = channels.map((channel) => {
    const sites = pins.get(channel.id) ?? [];
    const section = grid.get(channel.id);
    const width = widthOf(channel, sites, traced.has(channel.id));
    const depth = depthOf(width.widthM, sites, section);
    return { id: channel.id, atollIds: channel.atollIds, sites, section, ...width, ...depth };
  });
  console.log("channel,atolls,width_m,width_from,depth_m,depth_from,factor,grid_width_m,grid_mean_m,grid_max_m,sites");
  for (const row of rows) {
    const { section } = row;
    console.log(
      [
        row.id.replace(",", " "),
        row.atollIds.join("+"),
        row.widthM,
        row.widthFrom,
        row.depthM ?? "",
        row.depthFrom ?? "",
        constrictionFactor(row.widthM, row.depthM ?? UNKNOWN_CHANNEL_DEPTH_M).toFixed(2),
        section?.widthM ?? "",
        section?.meanM?.toFixed(0) ?? "",
        section?.maxM?.toFixed(0) ?? "",
        row.sites.map((site) => site.id).join(" "),
      ].join(","),
    );
  }
  if (!args.includes("--write")) return;
  const lines = rows.map(({ id, widthM, widthFrom, depthM, depthFrom }) => JSON.stringify({ id, widthM, widthFrom, depthM, depthFrom }));
  const note = "Each open reef gap of openings.json as a channel: the width and depth its forecast is sized by. Written by npm run channels.";
  fs.writeFileSync(OUT, `{\n"note": ${JSON.stringify(note)},\n"channels": [\n${lines.join(",\n")}\n]\n}\n`);
}

function apart(a: number, b: number): boolean {
  return Math.abs(a - b) / b > WIDTH_MISMATCH;
}

/** The deepest section published at a site in the channel with a mean or typical depth, width and depth together. */
function publishedSection(sites: readonly Site[]): { widthM?: number; depthM: number } | null {
  const found = sites.flatMap((site) =>
    site.channelDepthM && site.channelDepthKind && HYDRAULIC_DEPTH_KINDS.includes(site.channelDepthKind)
      ? [{ widthM: site.channelWidthM, depthM: site.channelDepthM }]
      : [],
  );
  return found.length > 0 ? found.reduce((a, b) => (b.depthM > a.depthM ? b : a)) : null;
}

function widthOf(channel: Channel, sites: readonly Site[], handTraced: boolean): Pick<Channel, "widthM" | "widthFrom"> {
  const published = publishedSection(sites);
  if (published?.widthM) return { widthM: published.widthM, widthFrom: "published" };
  const gap = Math.round(channel.gapWidthM);
  const checked = sites.flatMap((site) => (site.atlasWidthConfidence === "checked" && site.atlasWidthM ? [site.atlasWidthM] : []));
  const atlas = checked.length > 0 ? Math.min(...checked) : null;
  return atlas != null && !handTraced && apart(gap, atlas) ? { widthM: atlas, widthFrom: "atlas" } : { widthM: gap, widthFrom: "gap" };
}

function depthOf(widthM: number, sites: readonly Site[], section: Section | undefined): Pick<Channel, "depthM" | "depthFrom"> {
  const published = publishedSection(sites);
  if (published) return { depthM: published.depthM, depthFrom: "published" };
  const dives = sites.flatMap((site) => (site.diveMaxM ? [site.diveMaxM] : []));
  const dived = dives.length > 0 ? Math.max(...dives) : 0;
  const { widthM: gridWidth, meanM, maxM } = section ?? {};
  const ours = gridWidth != null && meanM != null && maxM != null && !apart(gridWidth, widthM) && maxM <= OCEAN_SLOPE_M;
  if (ours && meanM >= SATURATED_M && dived < maxM + DIVE_DEEPER_M) return { depthM: Math.round(meanM), depthFrom: "grid" };
  const atPins = sites.flatMap((site) =>
    site.gridDepthConfidence === "ok" && (site.gridDepthMeanM ?? 0) >= SATURATED_M && site.gridWidthM && !apart(site.gridWidthM, widthM) ? [site.gridDepthMeanM!] : [],
  );
  if (atPins.length > 0) return { depthM: Math.max(...atPins), depthFrom: "grid" };
  if (dived > 0) return ours && meanM > dived ? { depthM: Math.round(meanM), depthFrom: "grid" } : { depthM: dived, depthFrom: "dive" };
  return {};
}

main();
