/** The rules of swiping the phone's site list open and closed; components/useSheetSwipe.ts applies them to touches. */

/** A finger moves this far (px) before a touch counts as a swipe, so a tap that wobbles is still a tap. */
export const SWIPE_START_PX = 4;

/** A flick at least this fast (px per ms) goes the way it was thrown, however short. */
const FLICK_PX_PER_MS = 0.35;

/** Of the way between closed and open, how far a slow swipe must go to change the sheet. */
const SLOW_SHARE = 0.3;

export type SwipeStart = {
  open: boolean;
  /** The touch began on the sheet's bar (its handle, count and time rows), not on the list. */
  onBar: boolean;
  /** The bar stays put while the list scrolls. On a phone held sideways it scrolls with the list. */
  barFixed: boolean;
  /** How far the sheet is scrolled down, and how far it still can be. */
  scrolled: number;
  scrollLeft: number;
};

/**
 * Whether a movement moves the sheet ("sheet"), is the page's own (a scroll, a sideways swipe: "page"), or is still too
 * short to tell (null). `dy` is down the screen.
 */
export function swipeOwner(start: SwipeStart, dx: number, dy: number): "sheet" | "page" | null {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_START_PX) return null;
  if (Math.abs(dx) > Math.abs(dy)) return "page";
  if (start.onBar && start.barFixed) return "sheet";
  // Elsewhere the list scrolls first: down closes it only from its top, up opens it only with nothing left to scroll.
  if (dy > 0) return start.open && start.scrolled <= 0 ? "sheet" : "page";
  return !start.open && start.scrollLeft <= 0 ? "sheet" : "page";
}

/** Whether the sheet ends open when the finger lifts. `velocity` is px per ms down the screen. */
export function endsOpen(wasOpen: boolean, height: number, closed: number, open: number, velocity: number): boolean {
  if (Math.abs(velocity) >= FLICK_PX_PER_MS) return velocity < 0;
  if (open <= closed) return wasOpen;
  const share = (height - closed) / (open - closed);
  return wasOpen ? share > 1 - SLOW_SHARE : share >= SLOW_SHARE;
}
