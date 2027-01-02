import { toMaldivesWall } from "./forecast";
import { BADGES, type BadgeId } from "./points-rules";
import { monthLabel } from "./profile-words";
import { recentReportRows, type RecentReportRow, type ReportMatch } from "./recent-reports";
import { photoUrl } from "./site-photos-limits";
import type { Rating, Report, Site, SiteEdit } from "./types";

/** At most this many of each on a diver's page, newest first. */
export const DIVER_LIST_MAX = 50;

export type DiverReportRow = Omit<RecentReportRow, "by" | "beforeAxis"> & { siteId: string; siteName: string };
export type DiverSiteRow = { siteId: string; name: string; /** "Ari Atoll · added Dec 2026 · reported by other divers". */ detail: string };
/** A rating with words or photos. `detail`: "Rated 4 of 5 · 2 photos · Dec 2026". */
export type DiverReviewRow = DiverSiteRow & { review: string | null; photos: { id: string; url: string }[] };
/** What a diver's public page lists: their reports with how the forecast did, the site texts they wrote, their reviews, the sites they added. */
export type DiverContributions = {
  reports: DiverReportRow[];
  /** "The forecast matched 3 of 4 reports (1 more has no forecast saved)."; null without a saved forecast to compare. */
  forecastLine: string | null;
  /** The sites with a text of theirs a moderator approved, the newest approval first. */
  descriptions: { siteId: string; name: string }[];
  /** Their reviews and photos; a rating alone is only counted. */
  reviews: DiverReviewRow[];
  addedSites: DiverSiteRow[];
};

export const NO_CONTRIBUTIONS: DiverContributions = { reports: [], forecastLine: null, descriptions: [], reviews: [], addedSites: [] };

/** What `match` says about a report, as the site page, diver pages and the app word it. */
export const MATCH_WORDS: Record<ReportMatch, string> = {
  match: "forecast matched",
  close: "right way, strength off",
  strength: "strength off",
  miss: "forecast had the other way",
};

/**
 * `reports` are the ones others may see; `listed` the sites the viewer sees, so a report at a site taken down, or one
 * only the store-review account has, is left out, as are texts there. `added` is the store's own list, in the order sites
 * were added.
 */
export function diverContributions(
  userId: string,
  reports: readonly Report[],
  listed: readonly Site[],
  added: readonly Site[],
  edits: readonly SiteEdit[],
  ratings: readonly Rating[],
  atollNames: Readonly<Record<string, string>>,
  nowWall: string,
): DiverContributions {
  const siteById = new Map(listed.map((site) => [site.id, site]));
  const mine = reports.filter((report) => report.userId === userId && siteById.has(report.siteId));
  // One route for all: the words are then the ones the diver reported, with no mark for sites that changed since.
  const rows = mine
    .flatMap((report) =>
      recentReportRows([report], { nowWall, route: "channel" }).map(
        ({ time, when, ago, way, strength, forecast }): DiverReportRow => ({
          siteId: report.siteId,
          siteName: siteById.get(report.siteId)!.name,
          time,
          when,
          ago,
          way,
          strength,
          forecast,
        }),
      ),
    )
    .sort((a, b) => b.time.localeCompare(a.time));
  const others = new Set(reports.filter((report) => report.userId && report.userId !== userId).map((report) => report.siteId));
  const sites = added
    .filter((site) => site.addedBy === userId && !site.hidden)
    .reverse()
    .map((site): DiverSiteRow => {
      const shown = siteById.get(site.id) ?? site;
      return {
        siteId: site.id,
        name: shown.name,
        detail: [
          atollNames[shown.atollId] ?? null,
          site.addedAt ? `added ${monthLabel(toMaldivesWall(site.addedAt).slice(0, 7))}` : null,
          others.has(site.id) ? "reported by other divers" : null,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    });
  const wroteAt = new Map<string, string>();
  for (const edit of edits) {
    if (edit.userId !== userId || edit.status !== "approved" || edit.revertedAt || !siteById.has(edit.siteId)) continue;
    const at = edit.reviewedAt ?? edit.createdAt;
    if (at > (wroteAt.get(edit.siteId) ?? "")) wroteAt.set(edit.siteId, at);
  }
  const descriptions = [...wroteAt.entries()]
    .sort(([, a], [, b]) => b.localeCompare(a))
    .map(([siteId]) => ({ siteId, name: siteById.get(siteId)!.name }));
  const reviews = ratings
    .filter((rating) => rating.userId === userId && !rating.removedAt && siteById.has(rating.siteId) && (rating.review || rating.photos?.length))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((rating): DiverReviewRow => {
      const photos = (rating.photos ?? []).map((photo) => ({ id: photo.id, url: photoUrl(rating.siteId, photo.id) }));
      return {
        siteId: rating.siteId,
        name: siteById.get(rating.siteId)!.name,
        detail: [
          `Rated ${rating.score} of 5`,
          photos.length ? `${photos.length} photo${photos.length === 1 ? "" : "s"}` : null,
          monthLabel(toMaldivesWall(rating.updatedAt).slice(0, 7)),
        ]
          .filter(Boolean)
          .join(" · "),
        review: rating.review ?? null,
        photos,
      };
    });
  return {
    reports: rows.slice(0, DIVER_LIST_MAX),
    forecastLine: forecastLine(rows),
    descriptions: descriptions.slice(0, DIVER_LIST_MAX),
    reviews: reviews.slice(0, DIVER_LIST_MAX),
    addedSites: sites.slice(0, DIVER_LIST_MAX),
  };
}

function forecastLine(rows: readonly Pick<DiverReportRow, "forecast">[]): string | null {
  const compared = rows.filter((row) => row.forecast);
  if (compared.length === 0) return null;
  const matched = compared.filter((row) => row.forecast!.match === "match").length;
  const without = rows.length - compared.length;
  const more = without ? ` (${without} more ${without === 1 ? "has" : "have"} no forecast saved)` : "";
  return `The forecast matched ${matched} of ${compared.length} report${compared.length === 1 ? "" : "s"}${more}.`;
}

export type BadgeName = { id: BadgeId; label: string };

/** Earned badges by name, in the order of BADGES, for the icons beside a diver on the scoreboard. */
export function badgeNames(ids: readonly BadgeId[]): BadgeName[] {
  return BADGES.filter((badge) => ids.includes(badge.id)).map(({ id, label }) => ({ id, label }));
}
