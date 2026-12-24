"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { currentWallHour, MALDIVES_TIME, nearestHour, type SiteTimeZone } from "@/lib/site-time";

const TICK_MS = 15_000;

/** Runs `check` every few seconds and as soon as the page is looked at again: a phone stops timers while it is locked. */
function onClock(check: () => void): () => void {
  const timer = setInterval(check, TICK_MS);
  document.addEventListener("visibilitychange", check);
  window.addEventListener("focus", check);
  window.addEventListener("pageshow", check);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
    window.removeEventListener("focus", check);
    window.removeEventListener("pageshow", check);
  };
}

/** The site's current hour, "YYYY-MM-DDTHH:00", kept current while the page stays open. `rendered` is the server's, used until the page is live. */
export function useWallHour(zone: SiteTimeZone, rendered: string): string {
  return useSyncExternalStore(
    onClock,
    () => currentWallHour(zone),
    () => rendered,
  );
}

/**
 * Loads the page's data again when the hour it shows as now has passed, so a page left open does not call an old hour
 * "now". Asks for a small file first: with no signal, router.refresh falls back to a full page load, which would swap
 * the open page for the browser's offline screen. That can still happen when the signal drops in between, so it holds off
 * while a form is being filled in, and while `paused` (a boat trip under way).
 */
export function useHourRefresh(renderedWall: string, paused = false) {
  const router = useRouter();
  const asked = useRef("");
  useEffect(() => {
    if (paused) return;
    const shown = nearestHour(renderedWall);
    let live = true;
    let asking = false;
    const check = async () => {
      if (asking || document.visibilityState !== "visible") return;
      if (document.activeElement?.closest("form, textarea")) return;
      const now = nearestHour(new Date(Date.now() + MALDIVES_TIME.offsetMinutes * 60_000).toISOString());
      // Once per hour: a phone whose clock runs ahead of the server would otherwise ask again and again.
      if (now <= shown || now === asked.current) return;
      asking = true;
      try {
        await fetch("/icon.svg", { method: "HEAD", cache: "no-store" });
        if (!live) return;
        asked.current = now;
        router.refresh();
      } catch {
        // No signal: the next tick tries again.
      } finally {
        asking = false;
      }
    };
    const stop = onClock(() => void check());
    void check();
    return () => {
      live = false;
      stop();
    };
  }, [renderedWall, paused, router]);
}
