import { decodeRing } from "./atlas-overlays";
import { readDataFileIfPresent } from "./data-files";
import type { RimRing } from "./rim";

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
  /** Reef tops inside each outline, too far in to be rim. Only the flow layer reads them. */
  lagoon: Map<string, ReefShape[]>;
  /** The same just behind the rim, mostly the inner part of a thick rim reef. Only the flow layer reads them. */
  banks: Map<string, ReefShape[]>;
  /** Reef tops in neither the lists above nor data/shoals.json. Only the boat route reads them. */
  others: ReefShape[];
};

/**
 * The patch and ring reefs in an outline's lagoon as solid [lat, lon] rings. The flow layer takes them as it takes
 * islands: water goes round each, and through any passage between two of them.
 */
export function readLagoonReefs(wayId: string): RimRing[] {
  return (load().lagoon.get(wayId) ?? []).map((shape) => decodeRing(shape[0]));
}

/** The reefs just behind an outline's rim (`banks`): walls a gap's passage cuts, as it cuts the rim's. */
export function readReefBanks(wayId: string): ReefShape[] {
  return load().banks.get(wayId) ?? [];
}

/** Every outline's reef tops. A missing file means none (the flow layer then walls the whole outline, as before). */
export function readRimReefs(): Map<string, ReefShape[]> {
  return load().byWay;
}

/** The rim's reef tops and `others`, along an outline or not (`lagoon` and `banks` repeat the shoals): what the boat route keeps off besides the shoals. */
export function readRouteReefs(): ReefShape[] {
  const { byWay, others } = load();
  return [...[...byWay.values()].flat(), ...others];
}

function load(): RimReefs {
  if (loaded) return loaded;
  const text = readDataFileIfPresent("rim-reefs.json");
  loaded = text === null ? { byWay: new Map(), lagoon: new Map(), banks: new Map(), others: [] } : parseRimReefs(text);
  return loaded;
}

/** The reef tops in a rim-reefs file's text. Each ring is a flat list of an even number of whole numbers. */
export function parseRimReefs(text: string): RimReefs {
  const parsed: unknown = JSON.parse(text);
  const { reefs, lagoon = {}, banks = {}, others = [] } = (typeof parsed === "object" && parsed !== null ? parsed : {}) as { reefs?: unknown; lagoon?: unknown; banks?: unknown; others?: unknown };
  const byOutline = (name: string, value: unknown) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`rim-reefs.json: ${name} is not a map`);
    return new Map(Object.entries(value).map(([wayId, list]) => [wayId, checkShapes(wayId, list)]));
  };
  return {
    byWay: byOutline("reefs", reefs),
    lagoon: byOutline("lagoon", lagoon),
    banks: byOutline("banks", banks),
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
