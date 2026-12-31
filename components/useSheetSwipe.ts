"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { endsOpen, swipeOwner, type SwipeStart } from "@/lib/sheet-swipe";

const SETTLE_MS = 200;

/** A speed read over less than this is noise; one older than this is a finger that stopped before it lifted. */
const SPEED_OVER_MS = 80;

type Drag = {
  start: SwipeStart;
  x: number;
  y: number;
  /** Set once the swipe is the sheet's: its height then, where the finger was, and the height it folds to. */
  from: { height: number; y: number; closed: number } | null;
  /** The last few places of the finger, for its speed when it lifts. */
  trail: { y: number; at: number }[];
};

/**
 * Swipes the phone's docked sheet open and closed: it follows the finger, then settles open or closed. The sheet opens
 * and closes only through `onSettle`; `dragging` is true while the finger or the settling moves it, and the list must
 * be in the sheet then, or there would be nothing to pull up.
 *
 * Touch events, not pointer events: only a touchmove can be kept from scrolling after the swipe's direction is known,
 * so one finger can scroll the list and, from its top, pull the sheet down.
 */
export function useSheetSwipe(
  sheetRef: RefObject<HTMLElement | null>,
  barRef: RefObject<HTMLElement | null>,
  { open, listSwipes, onSettle }: { open: boolean; listSwipes: boolean; onSettle: (open: boolean) => void },
): boolean {
  const [dragging, setDragging] = useState(false);
  const latest = useRef({ open, listSwipes, onSettle });
  useEffect(() => {
    latest.current = { open, listSwipes, onSettle };
  }, [open, listSwipes, onSettle]);

  useEffect(() => {
    const sheet = sheetRef.current;
    const bar = barRef.current;
    if (!sheet || !bar) return;
    const phone = window.matchMedia("(max-width: 1023px)");
    let drag: Drag | null = null;
    /** Ends a settling at once, at the state it was heading for. */
    let finish: (() => void) | null = null;

    const onStart = (event: TouchEvent) => {
      finish?.();
      if (drag?.from) settle(drag.start.open, drag.from.closed);
      drag = null;
      const touch = event.touches[0];
      const target = event.target;
      if (event.touches.length !== 1 || !touch || !phone.matches || !(target instanceof Element)) return;
      // The hour slider and text boxes keep their own drags.
      if (target.closest("input[type=range], textarea")) return;
      const onBar = bar.contains(target);
      if (!onBar && !latest.current.listSwipes) return;
      drag = {
        start: {
          open: latest.current.open,
          onBar,
          barFixed: getComputedStyle(bar).position === "sticky",
          scrolled: sheet.scrollTop,
          scrollLeft: sheet.scrollHeight - sheet.clientHeight - sheet.scrollTop,
        },
        x: touch.clientX,
        y: touch.clientY,
        from: null,
        trail: [],
      };
    };

    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!drag || !touch) return;
      if (!drag.from) {
        const owner = swipeOwner(drag.start, touch.clientX - drag.x, touch.clientY - drag.y);
        if (owner === null) return;
        // Not cancelable: the browser is scrolling already.
        if (owner === "page" || !event.cancelable) {
          drag = null;
          return;
        }
        const edges = sheet.offsetHeight - sheet.clientHeight + parseFloat(getComputedStyle(sheet).paddingBottom);
        drag.from = { height: sheet.offsetHeight, y: touch.clientY, closed: bar.offsetHeight + edges };
        sheet.style.height = `${sheet.offsetHeight}px`;
        // At once: a quick flick can end before a later render, and the list must be there to measure.
        flushSync(() => setDragging(true));
      }
      event.preventDefault();
      drag.trail = [...drag.trail.slice(-7), { y: touch.clientY, at: event.timeStamp }];
      // The open sheet's own max-height stops it at the top.
      sheet.style.height = `${Math.max(drag.from.closed, drag.from.height + drag.from.y - touch.clientY)}px`;
    };

    const onEnd = (event: TouchEvent) => {
      const done = drag;
      drag = null;
      if (!done?.from) return;
      if (event.type === "touchcancel") return settle(done.start.open, done.from.closed);
      const recent = done.trail.filter(({ at }) => event.timeStamp - at <= SPEED_OVER_MS);
      const first = recent[0];
      const last = recent[recent.length - 1];
      const velocity = first && last && last.at > first.at ? (last.y - first.y) / (last.at - first.at) : 0;
      const height = sheet.offsetHeight;
      settle(endsOpen(done.start.open, height, done.from.closed, openHeight(), velocity), done.from.closed);
    };

    /** The height the sheet takes by itself with the list in it. */
    const openHeight = () => {
      const held = sheet.style.height;
      sheet.style.height = "";
      const height = sheet.offsetHeight;
      sheet.style.height = held;
      return height;
    };

    const settle = (next: boolean, closed: number) => {
      const target = next ? openHeight() : closed;
      const timer = window.setTimeout(() => finish?.(), SETTLE_MS);
      finish = () => {
        finish = null;
        window.clearTimeout(timer);
        sheet.style.transition = "";
        sheet.style.height = "";
        setDragging(false);
        if (next !== latest.current.open) latest.current.onSettle(next);
      };
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return finish();
      // Read once more as it stands, so the transition starts from here and not from the height just measured.
      void sheet.offsetHeight;
      sheet.style.transition = `height ${SETTLE_MS}ms ease-out`;
      sheet.style.height = `${target}px`;
    };

    sheet.addEventListener("touchstart", onStart, { passive: true });
    sheet.addEventListener("touchmove", onMove, { passive: false });
    sheet.addEventListener("touchend", onEnd);
    sheet.addEventListener("touchcancel", onEnd);
    return () => {
      finish?.();
      sheet.removeEventListener("touchstart", onStart);
      sheet.removeEventListener("touchmove", onMove);
      sheet.removeEventListener("touchend", onEnd);
      sheet.removeEventListener("touchcancel", onEnd);
    };
  }, [sheetRef, barRef]);

  return dragging;
}
