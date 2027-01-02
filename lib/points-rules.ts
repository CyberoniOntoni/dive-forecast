/** The points table, with no imports, so the report form can show it without loading the forecast code. */

export const POINTS = {
  /** Any counted report. */
  report: 10,
  /** Filed within FRESH_HOURS of the dive. */
  fresh: 5,
  /** Nobody had reported the site in the PATHFINDER_DAYS before this dive. */
  pathfinder: 10,
  /** Rating a dive site (one per site; changing, removing or giving it again earns nothing more). */
  rating: 3,
  /** On top of a counted rating with a written review of REVIEW_MIN_CHARS or a photo; gone when neither is left. */
  review: 2,
  /** A site edit a moderator approved (lib/site-wiki.ts); a moderator's own, or one taken back, earns nothing. */
  edit: 5,
  /** On top of an approved edit that gave a site its first description, of FIRST_DESCRIPTION_MIN_CHARS or more. */
  firstDescription: 10,
  /** A "Wrong pin?" move a moderator approved (lib/pin-moves.ts); one's own pin, or a moderator's own move, earns nothing. */
  pinFix: 10,
  /** A dive site added in the app; taking the site down takes it back. */
  newSite: 5,
  /** On top, once another diver's counted report comes in at the added site. */
  siteReported: 10,
} as const;

export const FRESH_HOURS = 3;
export const PATHFINDER_DAYS = 30;
/** Counted reports per diver per dive day; more than a day's dives is not more help. */
export const REPORTS_PER_DAY = 4;
/** Counted site ratings per diver per day, so rating every pin on the map is not a way up the scoreboard. */
export const RATINGS_PER_DAY = 4;
/** Counted approved site edits per diver per day. */
export const EDITS_COUNTED_PER_DAY = 3;
/** Counted approved pin moves per diver per day. */
export const PIN_FIXES_PER_DAY = 3;
/** Added sites per diver per day that earn POINTS.newSite, so dropping pins is not a way up the scoreboard. */
export const NEW_SITES_PER_DAY = 2;
export const FIRST_DESCRIPTION_MIN_CHARS = 200;
export const REVIEW_MIN_CHARS = 100;
/** A second report at the same site within this many hours of a counted one is the same dive. */
export const SAME_DIVE_HOURS = 2;

export type AwardReason = "report" | "fresh" | "pathfinder";

export type ReportAward = {
  reportId: string;
  points: number;
  reasons: AwardReason[];
  /** Why a report earned nothing. */
  uncounted?: "daily-limit" | "same-dive";
};

export type BadgeId =
  | "first-report"
  | "reports-10"
  | "reports-50"
  | "sites-5"
  | "sites-15"
  | "atolls-3"
  | "pathfinder"
  | "fresh-10"
  | "streak-3"
  | "streak-7"
  | "site-scout"
  | "ratings-10"
  | "first-edit"
  | "edits-5"
  | "edits-25"
  | "pins-3"
  | "sites-added-3"
  | "photos-5"
  | "reviews-10";

export const BADGES: readonly { id: BadgeId; label: string; detail: string }[] = [
  { id: "first-report", label: "First report", detail: "Filed a first current report" },
  { id: "reports-10", label: "Regular", detail: "10 counted reports" },
  { id: "reports-50", label: "Current keeper", detail: "50 counted reports" },
  { id: "sites-5", label: "Explorer", detail: "Reported at 5 different sites" },
  { id: "sites-15", label: "Wanderer", detail: "Reported at 15 different sites" },
  { id: "atolls-3", label: "Atoll hopper", detail: "Reported in 3 atolls" },
  { id: "pathfinder", label: "Pathfinder", detail: `First report at a site in ${PATHFINDER_DAYS} days` },
  { id: "fresh-10", label: "On the spot", detail: `10 reports filed within ${FRESH_HOURS} hours of the dive` },
  { id: "streak-3", label: "Three-day run", detail: "Reported on 3 dive days in a row" },
  { id: "streak-7", label: "Week aboard", detail: "Reported on 7 dive days in a row" },
  { id: "site-scout", label: "Site scout", detail: "Added a site that another diver then reported at" },
  { id: "ratings-10", label: "Reef critic", detail: "Rated 10 dive sites" },
  { id: "first-edit", label: "First words", detail: "First site edit approved" },
  { id: "edits-5", label: "Site scribe", detail: "5 site edits approved" },
  { id: "edits-25", label: "Site librarian", detail: "25 site edits approved" },
  { id: "pins-3", label: "Pin fixer", detail: "3 pin fixes approved" },
  { id: "sites-added-3", label: "Mapmaker", detail: "Added 3 sites that other divers then reported at" },
  { id: "photos-5", label: "Reef photographer", detail: "Review photos at 5 dive sites" },
  { id: "reviews-10", label: "Storyteller", detail: `10 written reviews of ${REVIEW_MIN_CHARS} characters or more` },
];

type Reviewed = { review?: string | null; photos?: readonly unknown[] };

/** A written review long enough to earn POINTS.review and count for the "Storyteller" badge. */
export function isWrittenReview(rating: Reviewed): boolean {
  return (rating.review?.length ?? 0) >= REVIEW_MIN_CHARS;
}

/** What one counted rating earns: the score, and more with a written review or a photo. */
export function ratingWorth(rating: Reviewed): number {
  return POINTS.rating + (isWrittenReview(rating) || (rating.photos?.length ?? 0) > 0 ? POINTS.review : 0);
}

const REASON_WORDS: Record<AwardReason, string> = {
  report: "report",
  fresh: "filed soon after the dive",
  pathfinder: "first report here in a month",
};

/** "+25 points: report 10, filed soon after the dive 5, first report here in a month 10." The web form and the app say it alike. */
export function awardLine(award: Pick<ReportAward, "points" | "reasons" | "uncounted">): string {
  if (award.points === 0) {
    return award.uncounted === "same-dive"
      ? "No points: you already reported this dive."
      : "No points: today's reports already count in full.";
  }
  const parts = award.reasons.map((reason) => `${REASON_WORDS[reason]} ${POINTS[reason]}`);
  return `+${award.points} points: ${parts.join(", ")}.`;
}
