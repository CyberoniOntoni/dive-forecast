"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useSyncExternalStore } from "react";
import { MapPageLink } from "@/components/MapPageLink";
import { MapIcon, NavigateIcon, PlanIcon, TrophyIcon } from "@/components/site-ui";
import { loadNavSite, NAV_SITE_EVENT, navigateHref, readNavigate } from "@/lib/navigate-tab";

function onNavSite(changed: () => void): () => void {
  window.addEventListener(NAV_SITE_EVENT, changed);
  return () => window.removeEventListener(NAV_SITE_EVENT, changed);
}

function noSiteOnServer(): string | null {
  return null;
}

/**
 * On a phone each tab stacks its mark over a short caption, so every tab says what it is; from 640 px they sit in one
 * line, mark then word.
 */
const TAB_CLASS =
  "inline-flex min-h-11 min-w-11 flex-col items-center justify-center gap-0.5 rounded-full px-2.5 text-[10px] leading-3 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming sm:flex-row sm:gap-1.5 sm:px-3.5 sm:text-sm sm:leading-5";
const ON = "bg-foam text-ink shadow-sm";
const OFF = "text-foam/80 hover:text-foam";

/**
 * Map, Route, Plans and Scoreboard, in the header. Route is the boat route view on the same map; it comes back to the site
 * it last headed for in this tab, else it opens the destination list. Plans are dive plans to share with a group.
 * Scoreboard ranks the divers who report and add sites.
 */
export function AppTabs() {
  const pathname = usePathname();
  const params = useSearchParams();
  const here = readNavigate(params);
  const navigating = pathname === "/" && here.navigating;
  const scoreboard = pathname.startsWith("/scoreboard") || pathname.startsWith("/divers/");
  const plans = pathname === "/plans" || pathname.startsWith("/plans/");
  const lastSite = useSyncExternalStore(onNavSite, loadNavSite, noSiteOnServer);

  return (
    <nav aria-label="Views" className="flex shrink-0 gap-0.5 rounded-full bg-foam/10 p-0.5 ring-1 ring-foam/15">
      <MapPageLink
        data-tab
        href="/"
        aria-current={!navigating && pathname === "/" ? "page" : undefined}
        className={`${TAB_CLASS} ${navigating || pathname !== "/" ? OFF : ON}`}
      >
        <MapIcon size={16} />
        <span>Map</span>
      </MapPageLink>
      <MapPageLink
        data-tab
        href={navigateHref(navigating ? here.siteId : lastSite)}
        aria-current={navigating ? "page" : undefined}
        className={`${TAB_CLASS} ${navigating ? ON : OFF}`}
      >
        <NavigateIcon size={16} />
        <span>Route</span>
      </MapPageLink>
      <Link
        data-tab
        href="/plans"
        aria-current={plans ? "page" : undefined}
        title="Dive plans"
        className={`${TAB_CLASS} ${plans ? ON : OFF}`}
      >
        <PlanIcon size={16} />
        <span>Plans</span>
      </Link>
      <Link
        data-tab
        href="/scoreboard"
        aria-current={scoreboard ? "page" : undefined}
        title="Scoreboard"
        className={`${TAB_CLASS} ${scoreboard ? ON : OFF}`}
      >
        <TrophyIcon size={16} />
        {/* "Scores" fits under the trophy on a phone; the full word from 640 px. */}
        <span className="sm:hidden" aria-hidden="true">
          Scores
        </span>
        <span className="max-sm:sr-only">Scoreboard</span>
      </Link>
    </nav>
  );
}
