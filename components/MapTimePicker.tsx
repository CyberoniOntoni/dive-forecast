"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { RANGE_CLASS, hourPastDay } from "@/components/HourSlider";
import { loadMapHour, pickOf, saveMapHour, stillPicked } from "@/lib/map-view";
import { addWallHours, wallHoursBetween, weekLength, type WeekSite } from "@/lib/nowcast-week";
import { nearestHour } from "@/lib/site-time";
import { clock, hourWhen, shortDayName } from "@/lib/wall-words";

/** The hour the map and the list show, and what the picker needs to change it. */
export type MapTime = {
  /** The picked wall hour the map shows; null while it shows now, also until a picked hour's forecast has loaded. */
  shown: string | null;
  /** Every site's week, by site id; null until the picker first needs it. */
  week: ReadonlyMap<string, WeekSite> | null;
  /** The hour picked, loaded or not. Null is now. */
  picked: string | null;
  /** Now as the forecast has it: the nearest hour, which just before midnight is tomorrow's first. */
  now: string;
  /** How many hours there are to pick from, from the start of today. 0 until the week has loaded. */
  length: number;
  open: boolean;
  failed: boolean;
  pick: (hour: string | null) => void;
  setOpen: (open: boolean) => void;
  retry: () => void;
};

const noSubscription = () => () => {};
const nothingOnServer = () => null;

/**
 * The hour kept for the tab counts while its day has not passed: yesterday's pick does not greet a diver today. Nor
 * does one the clock has reached since (stillPicked), or one past the end of the week once that has loaded (`length` hours from the start of today; 0 until then).
 */
export function pickedHour(kept: string | null, now: string, today: string, length = 0): string | null {
  const hour = stillPicked(kept, now);
  if (hour == null || hour.slice(0, 10) < today) return null;
  return length > 0 && wallHoursBetween(`${today}T00:00`, hour) >= length ? null : hour;
}

/** `loadedWith`: the page's own forecasts, new each time the page loads its data again; the week is then loaded again too. */
export function useMapTime(maldivesWall: string, loadedWith: unknown): MapTime {
  const now = nearestHour(maldivesWall);
  const today = maldivesWall.slice(0, 10);
  // Kept for the tab, so the map comes back from a site page on the same hour. The server renders now.
  const saved = useSyncExternalStore(noSubscription, loadMapHour, nothingOnServer);
  const [edited, setEdited] = useState<string | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [week, setWeek] = useState<ReadonlyMap<string, WeekSite> | null>(null);
  const length = week ? weekLength(week.values(), today) : 0;
  const picked = pickedHour(edited === undefined ? saved : edited, now, today, length);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const wanted = open || picked != null;
  const weekFor = useRef<unknown>(null);

  // Asked for when the picker is first opened, and again when the page loads its data again while it is in use (a new
  // hour, or a site just added, which the week in hand lacks): most visits only look at now.
  useEffect(() => {
    if (!wanted || weekFor.current === loadedWith) return;
    let live = true;
    fetch("/api/map-week", { cache: "no-cache" })
      .then((response) => {
        if (!response.ok) throw new Error(`The server answered ${response.status}`);
        return response.json() as Promise<{ sites: WeekSite[] }>;
      })
      .then(({ sites }) => {
        if (!live) return;
        // Just after a deploy the server may have no site's hours yet: that is worth asking again, not an empty picker.
        if (sites.every((site) => site.codes === "")) throw new Error("No hours yet");
        setWeek(new Map(sites.map((site) => [site.siteId, site])));
        setFailed(false);
        weekFor.current = loadedWith;
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [wanted, loadedWith, attempt]);

  return {
    shown: length > 0 ? picked : null,
    week,
    picked,
    now,
    length,
    open,
    // A week already here stays in use when a later reload fails.
    failed: failed && week == null,
    pick: (hour) => {
      const next = hour == null || hour === now ? null : pickOf(hour, now);
      setEdited(next);
      saveMapHour(next);
    },
    setOpen,
    retry: () => {
      setFailed(false);
      setAttempt((count) => count + 1);
    },
  };
}

const HOURS_A_DAY = 24;
const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-incoming";

/** The map's hour as one row over the list, which opens into a button per day and a slider for the hour. */
export function MapTimePicker({ time, maldivesWall }: { time: MapTime; maldivesWall: string }) {
  const { shown, picked, now, length, open, failed } = time;
  const toggle = useRef<HTMLButtonElement>(null);
  const today = maldivesWall.slice(0, 10);
  const start = `${today}T00:00`;
  const selected = Math.min(wallHoursBetween(start, picked ?? now), Math.max(length - 1, 0));
  const days = Array.from({ length: Math.ceil(length / HOURS_A_DAY) }, (_, day) => day);
  const day = Math.floor(selected / HOURS_A_DAY);
  const span = { start: day * HOURS_A_DAY, end: Math.min(day * HOURS_A_DAY + HOURS_A_DAY, length) - 1 };
  const pickAt = (index: number) => time.pick(addWallHours(start, index));
  /** Today opens on now (its last hour once now is tomorrow's); another day keeps the hour of day, so mornings compare. */
  const pickDay = (next: number) =>
    pickAt(next === 0 ? Math.min(wallHoursBetween(start, now), HOURS_A_DAY - 1) : Math.min(next * HOURS_A_DAY + (selected % HOURS_A_DAY), length - 1));

  return (
    <div className="border-t border-foam/10">
      <div className="flex min-h-11 items-stretch">
        <button
          ref={toggle}
          type="button"
          aria-expanded={open}
          aria-controls={open ? "map-time-body" : undefined}
          onClick={() => time.setOpen(!open)}
          className={`flex min-w-0 flex-1 items-center gap-2 px-4 text-left text-sm hover:bg-foam/10 lg:px-3 ${FOCUS}`}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" className="shrink-0 text-foam/70" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </svg>
          <span className={`truncate tabular-nums ${shown ? "font-semibold text-foam" : "text-foam/80"}`}>
            {shown ? hourWhen(shown, today) : `Now · ${clock(maldivesWall)} Maldives`}
          </span>
          {shown ? null : <span className="ml-auto shrink-0 text-foam/80">{open ? "Close" : "Change time"}</span>}
          <span
            aria-hidden="true"
            className={`inline-block h-2 w-2 shrink-0 border-r-2 border-t-2 border-current text-foam/80 ${open ? "translate-y-0.5 -rotate-45" : "-translate-y-0.5 rotate-135"}`}
          />
        </button>
        {shown ? (
          <button
            type="button"
            onClick={() => {
              time.pick(null);
              // This button goes away with the pick: a keyboard goes on from the row, not from the top of the page.
              toggle.current?.focus();
            }}
            className={`shrink-0 px-4 text-sm font-semibold text-incoming hover:bg-foam/10 lg:px-3 ${FOCUS}`}
          >
            Back to now
          </button>
        ) : null}
      </div>
      {!open && picked != null && shown == null && length === 0 ? (
        <p role="status" className="px-4 pb-2 text-xs text-foam/80 lg:px-3">
          {failed ? `${hourWhen(picked, today)} did not load. This is now.` : `Loading ${hourWhen(picked, today)}…`}
        </p>
      ) : null}
      {open ? (
        <div id="map-time-body" className="px-3 pb-2">
          {failed ? (
            <p role="status" className="flex min-h-11 items-center justify-between gap-3 px-1 text-sm text-foam/80">
              The other hours did not load.
              <button type="button" onClick={time.retry} className={`min-h-11 rounded-full px-3 font-semibold text-foam hover:bg-foam/10 ${FOCUS}`}>
                Try again
              </button>
            </p>
          ) : length === 0 ? (
            <p role="status" className="flex min-h-11 items-center px-1 text-sm text-foam/80">
              Loading the week…
            </p>
          ) : (
            <>
              <div role="group" aria-label="Forecast day" className="flex">
                {days.map((at) => {
                  const date = addWallHours(start, at * HOURS_A_DAY).slice(0, 10);
                  const name = shortDayName(date, today);
                  return (
                    <button
                      key={date}
                      type="button"
                      aria-pressed={at === day}
                      aria-label={name}
                      title={name}
                      onClick={() => pickDay(at)}
                      className={`min-h-11 min-w-0 flex-1 rounded-full text-xs whitespace-nowrap ${FOCUS} ${at === day ? "bg-foam/15 font-semibold text-foam ring-1 ring-foam/15" : "text-foam/80 hover:bg-foam/10"}`}
                    >
                      {name.split(" ")[0]}
                    </button>
                  );
                })}
              </div>
              <label className="block min-w-0 px-1 text-incoming">
                <span className="sr-only">Map hour</span>
                <input
                  type="range"
                  min={span.start}
                  max={span.end}
                  step={1}
                  value={selected}
                  disabled={span.end === span.start}
                  onChange={(event) => pickAt(Number(event.target.value))}
                  onKeyDown={(event) => {
                    const next = hourPastDay(event, selected, span, length);
                    if (next == null) return;
                    event.preventDefault();
                    pickAt(next);
                  }}
                  aria-valuetext={hourWhen(addWallHours(start, selected), today)}
                  className={RANGE_CLASS}
                />
              </label>
              {/* Inset by half the thumb, so each hour's label sits under the thumb's spot for it. */}
              <div aria-hidden="true" className="relative mx-[18px] h-4 text-xs tabular-nums text-foam/70">
                {[0, 6, 12, 18].map((hour) =>
                  span.start + hour <= span.end ? (
                    <span key={hour} className="absolute -translate-x-1/2" style={{ left: `${(hour / Math.max(span.end - span.start, 1)) * 100}%` }}>
                      {String(hour).padStart(2, "0")}:00
                    </span>
                  ) : null,
                )}
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
