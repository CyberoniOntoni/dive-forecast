/**
 * The hour a map layer with an hour picker of its own shows. It follows the map's hour (`map`, null for now) until the
 * diver steps it (`own`), and goes back to the map's when that changes. "now" moves on with the clock. The Android app
 * keeps a copy (domain/LayerHour.kt): change both together.
 */
export type LayerHour = { own: string | null; map: string | null; now: string | null };

export const NOW = "now";
export const LAYER_NOW: LayerHour = { own: null, map: null, now: null };

/** The wall hour to show; null before the map has said what now is. */
export function layerHour({ own, map, now }: LayerHour): string | null {
  return own === NOW ? now : (own ?? map ?? now);
}

/** The map's hour or the clock moved on. A stepped hour that the clock has reached is now from then on. */
export function followMap(at: LayerHour, map: string | null, now: string): LayerHour {
  // The map's hour going because the clock reached it is no pick: a stepped hour stays.
  const passed = map == null && at.map != null && at.now != null && at.map > at.now && at.map <= now;
  if (map !== at.map && !passed) return { own: null, map, now };
  const reached = at.own != null && at.own !== NOW && at.own <= now && (at.now == null || at.own > at.now);
  return { own: reached ? NOW : at.own, map, now };
}

/** The layer's own step to an hour, or to now. */
export function stepTo(at: LayerHour, hour: string): LayerHour {
  return { ...at, own: hour === at.now ? NOW : hour };
}
