import { readDataFileIfPresent } from "./data-files";

/**
 * The reef tops along each atoll's rim (data/rim-reefs.json, from the Allen Coral Atlas reef zones; npm run
 * rim-reefs), by outline way id: each shape its outer ring then the pools in it, every ring in the map tiles' encoding
 * (encodeRing in lib/atlas-overlays.ts). The
 * current-flow layer stops water on them and lets it cross the rim everywhere else; the boat route keeps off them. Read by nothing in the forecast.
 */
let loaded: RimReefs | null = null;

/** One reef top: its outer ring, then its pools, encoded. */
type ReefShape = number[][];
type RimReefs = {
  byWay: Map<string, ReefShape[]>;
  /** Reef tops away from every outline that data/shoals.json leaves out. Only the boat route reads them. */
  others: ReefShape[];
};

/** Every outline's reef tops. A missing file means none (the flow layer then walls the whole outline, as before). */
export function readRimReefs(): Map<string, ReefShape[]> {
  return load().byWay;
}

/** Every reef top in the file, along an outline or not: what the boat route keeps off besides the shoals. */
export function readRouteReefs(): ReefShape[] {
  const { byWay, others } = load();
  return [...[...byWay.values()].flat(), ...others];
}

function load(): RimReefs {
  if (loaded) return loaded;
  const text = readDataFileIfPresent("rim-reefs.json");
  loaded = text === null ? { byWay: new Map(), others: [] } : parseRimReefs(text);
  return loaded;
}

/** The reef tops in a rim-reefs file's text. Each ring is a flat list of an even number of whole numbers. */
export function parseRimReefs(text: string): RimReefs {
  const parsed: unknown = JSON.parse(text);
  const { reefs, others = [] } = (typeof parsed === "object" && parsed !== null ? parsed : {}) as { reefs?: unknown; others?: unknown };
  if (typeof reefs !== "object" || reefs === null || Array.isArray(reefs)) throw new Error("rim-reefs.json: reefs is not a map");
  return {
    byWay: new Map(Object.entries(reefs).map(([wayId, list]) => [wayId, checkShapes(wayId, list)])),
    others: checkShapes("others", others),
  };
}

function checkShapes(name: string, list: unknown): ReefShape[] {
  if (!Array.isArray(list)) throw new Error(`rim-reefs.json: ${name} is not a list`);
  list.forEach((shape, index) => {
    // Whole steps, at least four points, closed: after the first point the steps sum to nothing.
    const ring = (value: unknown) =>
      Array.isArray(value) &&
      value.length >= 8 &&
      value.length % 2 === 0 &&
      value.every((step) => Number.isInteger(step)) &&
      value.slice(2).reduce((sum: number, step: number, at) => (at % 2 === 0 ? sum + step : sum), 0) === 0 &&
      value.slice(2).reduce((sum: number, step: number, at) => (at % 2 === 1 ? sum + step : sum), 0) === 0;
    if (!Array.isArray(shape) || shape.length === 0 || !shape.every(ring)) {
      throw new Error(`rim-reefs.json: ${name} shape ${index} is not a list of encoded rings`);
    }
  });
  return list as ReefShape[];
}
