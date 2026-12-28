import { ringProblem, type RimRing } from "./rim";
import { REEF_TRANSMISSION } from "./wave-exposure";
import { readDataFileIfPresent } from "./data-files";

/**
 * Shoals inside atoll lagoons (data/shoals.json, from the Allen Coral Atlas reef zones; npm run shoals): reef tops
 * awash or a metre or two down at low tide, and sand shallows a few metres down. Swell breaks or loses height crossing
 * them; the wind blows on over them.
 */
export type ShoalKind = "reef" | "shallow";
/**
 * `pools` are the holes in the shoal of a grid cell or more, for the boat route; the sea state takes it as solid.
 * `joined` are the places in the list of the shoals that are the same reef as this one, traced on imagery beside them:
 * where they line up the sea state cuts the swell once.
 */
export type Shoal = { kind: ShoalKind; ring: RimRing; pools?: RimRing[]; joined?: number[] };

/**
 * Share of the swell height left after crossing a shoal. A reef top breaks swell as the atoll's rim does. Sand a few
 * metres down only trips the bigger swells; half is a first guess.
 */
export const SHOAL_TRANSMISSION: Record<ShoalKind, number> = { reef: REEF_TRANSMISSION, shallow: 0.5 };

let loadedShoals: Shoal[] | null = null;

/**
 * The shoals in data/shoals.json. A missing file means no shoals. Any other read or parse error, or a shoal of the
 * wrong shape, throws and is read again on the next call, as readIslands does.
 */
export function readShoals(): Shoal[] {
  if (loadedShoals) return loadedShoals;
  const text = readDataFileIfPresent("shoals.json");
  if (text === null) {
    loadedShoals = [];
    return loadedShoals;
  }
  loadedShoals = parseShoals(text);
  return loadedShoals;
}

/** The shoals in a shoals file's text. Each needs a known kind and a closed ring of finite [lat, lon] pairs. */
export function parseShoals(text: string): Shoal[] {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { shoals?: unknown }).shoals)) {
    throw new Error("shoals.json: shoals is not a list");
  }
  const items = (parsed as { shoals: unknown[] }).shoals;
  return items.map((item, index) => {
    const { kind, ring, pools, joined } = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    if (kind !== "reef" && kind !== "shallow") throw new Error(`shoals.json: shoal ${index} has no valid kind`);
    const problem = ringProblem(ring);
    if (problem) throw new Error(`shoals.json: shoal ${index} ring ${problem}`);
    if (joined !== undefined && !(Array.isArray(joined) && joined.every((at) => Number.isInteger(at) && at >= 0 && at < items.length && at !== index))) {
      throw new Error(`shoals.json: shoal ${index} joined is not a list of other shoals`);
    }
    const base = { kind, ring: ring as RimRing, ...(joined === undefined ? {} : { joined: joined as number[] }) } satisfies Shoal;
    if (pools === undefined) return base;
    if (!Array.isArray(pools)) throw new Error(`shoals.json: shoal ${index} pools is not a list`);
    const poolProblem = pools.map(ringProblem).find(Boolean);
    if (poolProblem) throw new Error(`shoals.json: shoal ${index} pool ${poolProblem}`);
    return { ...base, pools: pools as RimRing[] };
  });
}
