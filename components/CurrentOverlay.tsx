"use client";

import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { AddSiteForm } from "@/components/AddSiteForm";
import { MapTimePicker, type MapTime } from "@/components/MapTimePicker";
import { DOCKED_PANEL_CLASS, GRAB_HANDLE_CLASS } from "@/components/map-panel";
import { SEARCH_FIELD_CLASS, SiteName } from "@/components/site-ui";
import { useSheetSwipe } from "@/components/useSheetSwipe";
import { loadSheetOpen, saveSheetOpen, siteCountLabel, type MapView } from "@/lib/map-view";
import {
  atollChoices,
  filterCountLabel,
  filterListSites,
  loadListFilterText,
  parseListFilter,
  saveListFilter,
  type ListFilter,
} from "@/lib/site-search";
import { listAtollLabel, repeatedNames } from "@/lib/site-labels";
import { glanceRank, type NowcastGlance } from "@/lib/nowcast-glance";
import type { Site } from "@/lib/types";

export type SiteGlance = {
  site: Site;
  glance: NowcastGlance;
  /** Short fetch age when the series is stale. Null when the call is fresh or missing. */
  age: string | null;
};

type Point = { lat: number; lon: number };

/** The saved sheet state only changes through this component, so there is nothing to subscribe to. */
function noSubscription(): () => void {
  return () => {};
}

function closedOnServer(): boolean {
  return false;
}

function noFilterOnServer(): string {
  return "";
}

function chevronTurn(expanded: boolean): string {
  return expanded ? "rotate(135deg)" : "rotate(-45deg)";
}

/** Phone: bottom sheet. Wide window: a fixed column beside the map, not an overlay. */
const SHEET_CLASS = `now-sheet ${DOCKED_PANEL_CLASS} max-h-full overflow-x-hidden bg-ink pb-[env(safe-area-inset-bottom)] shadow-lg lg:pb-0`;

/* Open phone sheet stays under two thirds of the viewport so the map stays visible. 62dvh is the fallback when clamp is unavailable. */
const SHEET_STYLE = `
@media (max-width: 1023px) {
  .now-sheet[data-open="true"] {
    max-height: 62dvh !important;
    max-height: clamp(11rem, calc(100% - 38dvh), 62dvh) !important;
  }
  /* W10: add form needs more sheet; closed sheet still leaves half the map. */
  .now-sheet[data-open="true"][data-adding="true"] {
    max-height: 85dvh !important;
  }
}
`;

export function CurrentOverlay({
  siteGlances,
  atollNames,
  view,
  maldivesWall,
  time,
  draft,
  adding,
  onAddingChange,
  onAdded,
  onFocusAtoll,
  onSpotlight,
}: {
  siteGlances: readonly SiteGlance[];
  atollNames: Readonly<Record<string, string>>;
  /** The map's visible area. The list shows only the sites inside it; null (before the map loads) shows all. */
  view: MapView | null;
  maldivesWall: string;
  /** The hour the map and this list show, and its picker. */
  time: MapTime;
  draft: Point | null;
  adding: boolean;
  onAddingChange: (open: boolean) => void;
  onAdded: () => void;
  /** Frame the map on an atoll's sites when the list is narrowed to it. */
  onFocusAtoll: (atollId: string) => void;
  /** Centre the map on a site and highlight it; null clears the highlight. */
  onSpotlight: (siteId: string | null) => void;
}) {
  // Back from a site page, the phone list opens as it was. The server renders it closed; the browser reads the tab's
  // saved state, so hydration does not mismatch.
  const savedOpen = useSyncExternalStore(noSubscription, loadSheetOpen, closedOnServer);
  const [toggled, setToggled] = useState<boolean | null>(null);
  const expanded = toggled ?? savedOpen;
  // Counted over every site, not just those in view, so a label does not come and go as the map moves.
  const repeated = useMemo(() => repeatedNames(siteGlances.map(({ site }) => site)), [siteGlances]);
  // A search or an atoll kept for the tab, so it is still there back from a site page. The server renders no filter.
  const savedFilterText = useSyncExternalStore(noSubscription, loadListFilterText, noFilterOnServer);
  const [edited, setEdited] = useState<ListFilter | null>(null);
  const filter = edited ?? (savedFilterText ? parseListFilter(savedFilterText) : { query: "", atollId: "" });
  const atolls = useMemo(() => atollChoices(siteGlances.map(({ site }) => site), atollNames), [siteGlances, atollNames]);
  const visible = filterListSites(siteGlances, filter, view, atollNames);
  const filtered = Boolean(filter.query.trim() || filter.atollId);
  const countLabel =
    filterCountLabel(visible.length, filter, atollNames[filter.atollId]) ??
    siteCountLabel(visible.length, siteGlances.length);
  // W9: copy then sort. Equal ranks stay in the name order already on the list.
  const ranked = [...visible].sort((left, right) => glanceRank(left.glance) - glanceRank(right.glance));

  function changeFilter(next: ListFilter) {
    setEdited(next);
    saveListFilter(next);
    if (next.atollId && next.atollId !== filter.atollId) onFocusAtoll(next.atollId);
  }

  /** On a phone the open list covers most of the map, so it folds down to show the site; the search stays. */
  function showOnMap(siteId: string) {
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches) {
      setSheetOpen(false);
    }
    onSpotlight(siteId);
  }

  function setSheetOpen(open: boolean) {
    // Closing the sheet also leaves add mode, so a collapsed sheet does not keep a hidden form.
    if (!open) onAddingChange(false);
    saveSheetOpen(open);
    setToggled(open);
  }

  const sheetRef = useRef<HTMLElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const swiping = useSheetSwipe(sheetRef, barRef, {
    open: expanded,
    // A half-filled add form is not lost to a pull on the form itself; its bar still swipes.
    listSwipes: !adding,
    onSettle: setSheetOpen,
  });
  const listShown = expanded || swiping;

  return (
    <aside
      ref={sheetRef}
      aria-label={time.shown ? "Currents at the picked hour" : "Currents now"}
      data-open={listShown ? "true" : "false"}
      data-adding={adding ? "true" : undefined}
      className={SHEET_CLASS}
    >
      <style>{SHEET_STYLE}</style>
      {/* On a phone held sideways the open picker is taller than the open sheet: there this scrolls with the list. */}
      <div ref={barRef} className="sticky top-0 z-10 border-b border-foam/15 bg-ink [@media(max-height:500px)]:static">
        <button
          type="button"
          className="relative flex min-h-14 w-full items-center justify-between gap-3 px-4 pt-1 text-left text-sm font-medium lg:hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-incoming"
          aria-expanded={expanded}
          aria-controls="now-sheet-body"
          onClick={() => setSheetOpen(!expanded)}
        >
          {/* The sheet's grab handle: says the bar opens and swipes (useSheetSwipe), as on a phone's own sheets. */}
          <span aria-hidden="true" className={`absolute top-1.5 left-1/2 -translate-x-1/2 ${GRAB_HANDLE_CLASS}`} />
          <span className="tabular-nums">{countLabel}</span>
          <span className="flex items-center gap-2 text-foam/80">
            <span>{expanded ? "Hide list" : "Show list"}</span>
            <span
              aria-hidden="true"
              className="inline-block h-2 w-2 border-r-2 border-t-2 border-current"
              style={{ transform: chevronTurn(expanded) }}
            />
          </span>
        </button>
        <div className="hidden min-h-14 items-center justify-between gap-3 px-3 lg:flex">
          <h2 className="eyebrow">{time.shown ? "Currents" : "Currents now"}</h2>
          <p className="text-sm tabular-nums text-foam/80">{countLabel}</p>
        </div>
        {/* In reach with the phone sheet closed too: the map above shows the picked hour. */}
        <MapTimePicker time={time} maldivesWall={maldivesWall} />
      </div>
      <div id="now-sheet-body" className={listShown ? "block" : "hidden lg:block"}>
        {/* Search and atoll share one row, and "Add site" another, so an open phone sheet shows sites. */}
        <div className="flex flex-col gap-2 px-3 pt-3 pb-2" role="search">
          <div className="flex min-w-0 gap-2">
            <label className="sr-only" htmlFor="site-search">
              Search sites
            </label>
            <input
              id="site-search"
              type="search"
              placeholder="Search sites"
              autoComplete="off"
              maxLength={80}
              value={filter.query}
              onChange={(event) => changeFilter({ ...filter, query: event.target.value })}
              className={`${SEARCH_FIELD_CLASS} w-full min-w-0 flex-[3]`}
            />
            <label className="sr-only" htmlFor="site-atoll">
              Atoll
            </label>
            <select
              id="site-atoll"
              value={filter.atollId}
              onChange={(event) => changeFilter({ ...filter, atollId: event.target.value })}
              className="field w-full min-w-0 flex-[2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming"
            >
              {/* A search spans every atoll, and so does the list before the map reports its view; else it is the sites in view. */}
              <option value="">{filter.query.trim() || view == null ? "All atolls" : "All in view"}</option>
              {atolls.map((atoll) => (
                <option key={atoll.id} value={atoll.id}>
                  {atoll.name} ({atoll.count})
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex min-h-11 items-center justify-end gap-2 px-3 pb-2">
          <div className="flex items-center gap-1">
            {filtered ? (
              <button
                type="button"
                onClick={() => {
                  changeFilter({ query: "", atollId: "" });
                  onSpotlight(null);
                }}
                className="min-h-11 rounded-full px-3 text-sm text-foam/80 hover:bg-foam/10 hover:text-foam focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming"
              >
                Clear
              </button>
            ) : null}
            <button
              type="button"
              className="min-h-11 rounded-full border border-incoming/50 px-4 text-sm font-semibold hover:bg-foam/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming"
              aria-expanded={adding}
              aria-controls={adding ? "add-site-form" : undefined}
              onClick={() => onAddingChange(!adding)}
            >
              {adding ? (
                "Close"
              ) : (
                <>
                  <span aria-hidden="true">+ </span>Add site
                </>
              )}
            </button>
          </div>
        </div>
        {adding ? (
          <div className="px-3 pb-3">
            <AddSiteForm point={draft} onAdded={onAdded} />
          </div>
        ) : null}
        <nav aria-label="Dive sites">
          <ul className="pb-2">
            {ranked.map((item) => (
              <SiteRow
                key={item.site.id}
                {...item}
                onShowOnMap={showOnMap}
                // A search spans atolls, so every row names its atoll; otherwise only repeated names do.
                atoll={
                  filter.query.trim() && !filter.atollId
                    ? (atollNames[item.site.atollId] ?? null)
                    : listAtollLabel(item.site, repeated, atollNames)
                }
              />
            ))}
          </ul>
          {ranked.length === 0 && siteGlances.length > 0 ? (
            <p className="px-3 pb-3 text-sm text-foam/80">
              {filtered ? "No sites match. Try fewer letters, or clear the search." : "No sites here. Zoom out."}
            </p>
          ) : null}
        </nav>
      </div>
    </aside>
  );
}

/**
 * One site: the row opens its forecast page, and the pin button beside it shows the site on the map. The button sits
 * beside the link, not inside it, so each does one thing.
 */
export function SiteRow({
  site,
  glance,
  age,
  atoll,
  onShowOnMap,
}: SiteGlance & { atoll: string | null; onShowOnMap: (siteId: string) => void }) {
  const title = age ? `${glance.spoken}, ${age}` : glance.spoken;
  return (
    <li className="flex min-w-0 items-stretch border-b border-foam/10 last:border-b-0">
      <Link
        href={`/sites/${site.id}`}
        prefetch={false}
        title={title}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-2 pl-3 pr-1 text-sm hover:bg-foam/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-incoming"
      >
        <SiteName name={site.name} atoll={atoll} />
        <CurrentBits glance={glance} age={age} />
      </Link>
      <button
        type="button"
        onClick={() => onShowOnMap(site.id)}
        aria-label={`Show ${site.name} on the map`}
        title="Show on map"
        className="grid w-11 shrink-0 place-items-center text-foam/70 hover:bg-foam/10 hover:text-foam focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-incoming"
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="7" />
          <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
        </svg>
      </button>
    </li>
  );
}

/** nowcastGlance sets label, bearing, direction, confidence, and opacity together, or leaves them all null. */
export function hasForecast(
  glance: NowcastGlance,
): glance is NowcastGlance & {
  label: string;
  arrowBearing: number;
  direction: NonNullable<NowcastGlance["direction"]>;
  confidence: NonNullable<NowcastGlance["confidence"]>;
  opacity: number;
} {
  return glance.confidence != null;
}

function CurrentBits({ glance, age }: { glance: NowcastGlance; age: string | null }) {
  if (!hasForecast(glance)) {
    return <span className="shrink-0 text-xs text-foam/80">unavailable</span>;
  }
  // Very strong takes the lighter stop shade for small text, so the most important word is not the hardest to read.
  const color = glance.tone === "stop" ? "var(--stop-text)" : (glance.color ?? undefined);
  // Full-strength words: confidence is its own mark (the bars), never a fade, so the words stay readable.
  return (
    <span className="flex shrink-0 items-center gap-2 whitespace-nowrap text-xs">
      <span className="font-medium" style={{ color }}>
        {glance.way}
      </span>
      <span style={{ color }}>{glance.label}</span>
      <ConfidenceBars confidence={glance.confidence} />
      {age ? <span className="tabular-nums text-foam/80">{age}</span> : null}
    </span>
  );
}

/** One, two or three short bars for low, medium and high confidence, as on the site page's forecast card. */
export function ConfidenceBars({ confidence }: { confidence: "low" | "medium" | "high" }) {
  const lit = confidence === "low" ? 1 : confidence === "medium" ? 2 : 3;
  return (
    <span className="flex items-end gap-[2px]" role="img" aria-label={`${confidence} confidence`} title={`${confidence} confidence`}>
      {[0, 1, 2].map((bar) => (
        <span
          key={bar}
          aria-hidden="true"
          className={`w-[3px] rounded-full ${bar < lit ? "bg-foam" : "bg-foam/30"}`}
          style={{ height: 5 + bar * 3 }}
        />
      ))}
    </span>
  );
}
