/**
 * How each opening's water spreads through the lagoon to each catalog lagoon site (data/lagoon-paths.json, written by
 * `npm run lagoon-paths`): round the reefs and islands the map draws, and in across the whole width of a mouth. The
 * plain model (lagoonVelocity without these) takes an opening for a point and the lagoon for empty: at Chicken Island,
 * 1 km inside a mouth 3.3 km wide and right beside Kandu Oiy Giri's reef, it pointed across the water (Jan 2027).
 */
import { readDataFileIfPresent } from "./data-files";

/** An opening's place in the file: its latitude and longitude to five decimals, as data/openings.json keeps them. */
export const openingKey = (at: { lat: number; lon: number }) => `${at.lat.toFixed(5)},${at.lon.toFixed(5)}`;

export type LagoonPathsFile = {
  note: string;
  /** Each outline's openings (openingKey), by way id. */
  outlines: Record<string, string[]>;
  /** Each site's place when this was made, and the pull of each of its outline's openings there: east, north, east, … per km. */
  sites: Record<string, { lat: number; lon: number; wayId: string; pulls: number[] }>;
};

/** What a unit of an opening's water (1 m/s through 1 km at LAGOON_REF_DEPTH_M) makes the current at a site, m/s. */
export type LagoonPull = { east: number; north: number };

let loaded: LagoonPathsFile | null = null;

export function parseLagoonPaths(text: string): LagoonPathsFile {
  const file = JSON.parse(text) as LagoonPathsFile;
  for (const [id, site] of Object.entries(file.sites ?? {})) {
    const openings = file.outlines?.[site.wayId];
    if (!openings || site.pulls?.length !== 2 * openings.length || site.pulls.some((value) => !Number.isFinite(value))) {
      throw new Error(`lagoon-paths.json: ${id} has no pull for each opening of its outline`);
    }
  }
  return file;
}

/**
 * Each opening's pull at a site, in the order given, or null where the file does not cover it as it stands: a pin added in the app
 * or moved since, or an opening that was not there. The plain model stands in then.
 */
export function lagoonPulls(
  site: { id: string; lat: number; lon: number },
  wayId: string,
  openings: readonly { lat: number; lon: number }[],
): LagoonPull[] | null {
  if (!loaded) {
    const text = readDataFileIfPresent("lagoon-paths.json");
    loaded = text === null ? { note: "", outlines: {}, sites: {} } : parseLagoonPaths(text);
  }
  const own = loaded.sites[site.id];
  if (!own || own.wayId !== wayId || own.lat !== site.lat || own.lon !== site.lon) return null;
  const places = new Map(loaded.outlines[wayId].map((key, index) => [key, index]));
  const pulls: LagoonPull[] = [];
  for (const opening of openings) {
    const index = places.get(openingKey(opening));
    if (index === undefined) return null;
    pulls.push({ east: own.pulls[2 * index], north: own.pulls[2 * index + 1] });
  }
  return pulls;
}
