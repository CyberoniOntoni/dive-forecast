import { readDataFileIfPresent } from "./data-files";

/** A stretch of an outline with no reef, island or channel on it (data/open-rim.json, npm run open-rim): its middle and length. */
export type OpenStretch = { lat: number; lon: number; lengthM: number };

let loaded: Map<string, OpenStretch[]> | null = null;

/** The open stretches of an outline, by its way id. A missing file means none. */
export function readOpenRim(wayId: string): readonly OpenStretch[] {
  if (!loaded) {
    const text = readDataFileIfPresent("open-rim.json");
    loaded = text === null ? new Map() : parseOpenRim(text);
  }
  return loaded.get(wayId) ?? [];
}

export function parseOpenRim(text: string): Map<string, OpenStretch[]> {
  const { stretches } = JSON.parse(text) as { stretches?: Record<string, OpenStretch[]> };
  if (typeof stretches !== "object" || stretches === null) throw new Error("open-rim.json: stretches is not a map");
  return new Map(
    Object.entries(stretches).map(([wayId, list]) => {
      if (!Array.isArray(list) || list.some((item) => !Number.isFinite(item?.lat) || !Number.isFinite(item?.lon) || !(item?.lengthM > 0))) {
        throw new Error(`open-rim.json: ${wayId} has a stretch with no place or length`);
      }
      return [wayId, list];
    }),
  );
}
