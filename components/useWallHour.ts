"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { currentWallHour, MALDIVES_TIME, nearestHour, type SiteTimeZone } from "@/lib/site-time";

const TICK_MS = 15_000;
/** The server may still show the old hour (its clock a little behind the phone's): ask again after this long. */
const ASK_AGAIN_MS = 2 * 60_000;
/** Then stop until the next hour: the phone's clock is wrong, or the server has nothing newer. */
const ASKS_PER_HOUR = 3;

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
 * the open page for the browser's offline screen. It also does a full load when a new version is out, which nothing here
 * can see coming, so once anything on the page was typed, ticked or picked the page is left as it is, and while `paused`
 * (a boat trip under way).
 */
export function useHourRefresh(renderedWall: string, paused = false) {
  const router = useRouter();
  const asked = useRef({ hour: "", times: 0, atMs: 0 });
  const edited = useRef(false);
  useEffect(() => {
    const onEdit = (event: Event) => {
      const field = event.target;
      // The hour slider and the map's search hold nothing worth keeping.
      if (field instanceof HTMLInputElement && (field.type === "range" || field.type === "search")) return;
      edited.current = true;
    };
    document.addEventListener("input", onEdit);
    document.addEventListener("change", onEdit);
    return () => {
      document.removeEventListener("input", onEdit);
      document.removeEventListener("change", onEdit);
    };
  }, []);
  useEffect(() => {
    if (paused) return;
    const shown = nearestHour(renderedWall);
    let live = true;
    let asking = false;
    const check = async () => {
      if (asking || edited.current || document.visibilityState !== "visible") return;
      if (document.activeElement?.closest("form, textarea")) return;
      const now = nearestHour(new Date(Date.now() + MALDIVES_TIME.offsetMinutes * 60_000).toISOString());
      if (now <= shown) return;
      const last = asked.current;
      const times = last.hour === now ? last.times : 0;
      if (times >= ASKS_PER_HOUR || (times > 0 && Date.now() - last.atMs < ASK_AGAIN_MS)) return;
      asking = true;
      try {
        await fetch("/icon.svg", { method: "HEAD", cache: "no-store" });
        if (!live || edited.current) return;
        asked.current = { hour: now, times: times + 1, atMs: Date.now() };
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
