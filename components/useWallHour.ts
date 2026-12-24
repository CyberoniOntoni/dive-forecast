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

/**
 * How far the server's clock is ahead of this device's, for a phone set to the wrong time. A page kept in the browser and
 * shown again carries an old server time, which can only make the server look behind, so the highest reading counts.
 */
let clockOffsetMs: number | null = null;
/** Less than this is the page's time on the way, not a wrong clock. */
const CLOCK_SLACK_MS = 5 * 60_000;

function noteServerTime(renderedWall: string) {
  const serverMs = Date.parse(`${renderedWall.slice(0, 16)}Z`) - MALDIVES_TIME.offsetMinutes * 60_000;
  if (Number.isFinite(serverMs)) clockOffsetMs = Math.max(clockOffsetMs ?? -Infinity, serverMs - Date.now());
}

const clockIsWrong = () => clockOffsetMs != null && Math.abs(clockOffsetMs) > CLOCK_SLACK_MS;

function nowMs(): number {
  return Date.now() + (clockIsWrong() ? (clockOffsetMs ?? 0) : 0);
}

/**
 * Asks the server for a small file: throws with no signal or while the server is failing. Its answer's date sets this
 * device's clock offset afresh.
 */
async function askServer(): Promise<void> {
  const response = await fetch("/icon.svg", { method: "HEAD", cache: "no-store" });
  if (!response.ok) throw new Error(`The server answered ${response.status}`);
  const dateMs = Date.parse(response.headers.get("date") ?? "");
  if (Number.isFinite(dateMs)) clockOffsetMs = dateMs - Date.now();
}

const RECHECK_MS = 60_000;
let recheckedAtMs = -Infinity;

/** A phone set to the wrong time may be put right while the page is open: until then its clock is checked every minute. */
function recheckWrongClock() {
  if (!clockIsWrong() || document.visibilityState !== "visible" || Math.abs(Date.now() - recheckedAtMs) < RECHECK_MS) return;
  recheckedAtMs = Date.now();
  askServer().catch(() => {}); // no signal: the next minute tries again
}

/** The site's current hour, "YYYY-MM-DDTHH:00", kept current while the page stays open. `rendered` is the server's, used until the
 * page is live; `renderedWall`, the server's Maldives time to the minute, shows whether this device's clock is right.
 */
export function useWallHour(zone: SiteTimeZone, rendered: string, renderedWall?: string): string {
  useEffect(() => {
    if (renderedWall) noteServerTime(renderedWall);
    return onClock(recheckWrongClock);
  }, [renderedWall]);
  return useSyncExternalStore(
    onClock,
    () => currentWallHour(zone, nowMs()),
    () => rendered,
  );
}

/**
 * Loads the page's data again when the hour it shows as now has passed, so a page left open does not call an old hour
 * "now". Asks for a small file first: with no signal or a failing server, router.refresh falls back to a full page
 * load, which would swap the open page for an error screen. It also does a full load when a new version is out, which
 * nothing here can see coming, so while anything typed, ticked or picked is on it the page is left as it is, and while
 * `paused` (a boat trip under way).
 */
export function useHourRefresh(renderedWall: string, paused = false) {
  const router = useRouter();
  const asked = useRef({ hour: "", times: 0, atMs: 0 });
  const edited = useRef(new Set<Element>());
  useEffect(() => {
    const onEdit = (event: Event) => {
      const field = event.target;
      if (!(field instanceof Element)) return;
      // The hour slider, the map's search with its atoll filter and its layer menu hold nothing worth keeping.
      if (field instanceof HTMLInputElement && (field.type === "range" || field.type === "search")) return;
      if (field.closest('.leaflet-control, [role="search"]')) return;
      edited.current.add(field);
    };
    // A form emptied after its save holds nothing any more.
    const onReset = (event: Event) => {
      for (const field of edited.current) if (event.target instanceof Element && event.target.contains(field)) edited.current.delete(field);
    };
    document.addEventListener("input", onEdit);
    document.addEventListener("change", onEdit);
    document.addEventListener("reset", onReset);
    return () => {
      document.removeEventListener("input", onEdit);
      document.removeEventListener("change", onEdit);
      document.removeEventListener("reset", onReset);
    };
  }, []);
  useEffect(() => {
    if (paused) return;
    noteServerTime(renderedWall);
    const shown = nearestHour(renderedWall);
    /**
     * Something typed, ticked or picked that a full page load would lose. A part of the page that keeps its fields after a
     * save says so itself (data-unsaved); elsewhere any edited field counts, until it is off the page: sent or dropped.
     */
    const unsaved = () =>
      document.querySelector('[data-unsaved="true"]') != null ||
      [...edited.current].some((field) => field.isConnected && !field.closest("[data-unsaved]"));
    let live = true;
    let asking = false;
    const check = async () => {
      if (asking || unsaved() || document.visibilityState !== "visible") return;
      if (document.activeElement?.closest("form, textarea")) return;
      const now = nearestHour(new Date(nowMs() + MALDIVES_TIME.offsetMinutes * 60_000).toISOString());
      if (now <= shown) return;
      const last = asked.current;
      const times = last.hour === now ? last.times : 0;
      if (times >= ASKS_PER_HOUR || (last.hour === now && Date.now() - last.atMs < ASK_AGAIN_MS)) return;
      asking = true;
      try {
        await askServer();
        if (!live || unsaved()) return;
        // A phone a few minutes fast gets here before the server's hour turns: that is not one of its asks.
        if (nearestHour(new Date(Date.now() + (clockOffsetMs ?? 0) + MALDIVES_TIME.offsetMinutes * 60_000).toISOString()) <= shown) {
          asked.current = { hour: now, times, atMs: Date.now() };
          return;
        }
        asked.current = { hour: now, times: times + 1, atMs: Date.now() };
        router.refresh();
      } catch {
        // No signal, or the server is failing: the next tick tries again.
      } finally {
        asking = false;
      }
    };
    const stop = onClock(() => {
      recheckWrongClock();
      void check();
    });
    void check();
    return () => {
      live = false;
      stop();
    };
  }, [renderedWall, paused, router]);
}
