import { parseWall, toMaldivesWall } from "./forecast";
import { flowLeadOf } from "./site-type";
import { countedMoves } from "./pin-moves";
import { countedEdits } from "./site-wiki";
import {
  BADGES,
  EDITS_COUNTED_PER_DAY,
  FRESH_HOURS,
  isWrittenReview,
  NEW_SITES_PER_DAY,
  PATHFINDER_DAYS,
  PIN_FIXES_PER_DAY,
  POINTS,
  ratingWorth,
  RATINGS_PER_DAY,
  REPORTS_PER_DAY,
  SAME_DIVE_HOURS,
  type AwardReason,
  type BadgeId,
  type ReportAward,
} from "./points-rules";
import type { PinMove, Rating, Report, Site, SiteEdit, User } from "./types";

/**
 * Points and badges for what signed-in divers contribute, worked out from the records each time, never stored, so a rule
 * can change without a migration. They reward what makes the forecast better (reporting at all, soon after the dive, and
 * where nobody has lately) and what makes the map better: ratings with their reviews and photos, site texts and pin fixes
 * a moderator approved, and added sites. Agreement with the forecast earns nothing, so nobody is nudged to
 * report what the app expects.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export type DiverStats = {
  userId: string;
  nickname: string;
  points: number;
  /** Points from dives in the current Maldives month. */
  monthPoints: number;
  /** Reports that earned points. */
  reports: number;
  /** Sites rated (each site once). */
  ratings: number;
  /** Approved site edits that earned points. */
  edits: number;
  /** Approved pin moves that earned points. */
  pinFixes: number;
  /** Sites added in the app, not taken down. */
  sitesAdded: number;
  sites: number;
  atolls: number;
  /** Longest run of consecutive dive days with a counted report. */
  bestStreak: number;
  badges: BadgeId[];
};

function filedMs(report: Report): number {
  if (report.filedAt) {
    const wall = toMaldivesWall(report.filedAt);
    return parseWall(wall);
  }
  return parseWall(report.time);
}

/**
 * Every report's award, in the order they were filed. Reports without a diver earn nothing and are left out.
 * `placeOf` names the place a report is for: the dive sites that show one forecast are one place (reportPlaceOf in
 * lib/store.ts), so one dive reported at two of them earns once and the second is no pathfinder.
 */
export function reportAwards(reports: readonly Report[], placeOf: (siteId: string) => string = (siteId) => siteId): Map<string, ReportAward> {
  const ordered = [...reports]
    .filter((report) => !Number.isNaN(parseWall(report.time)))
    .sort((a, b) => filedMs(a) - filedMs(b) || a.id.localeCompare(b.id));
  const awards = new Map<string, ReportAward>();
  const seenAtSite = new Map<string, number[]>();
  const countedByDay = new Map<string, number>();
  const countedAtSite = new Map<string, number[]>();

  for (const report of ordered) {
    const diveMs = parseWall(report.time);
    const place = placeOf(report.siteId);
    const earlier = seenAtSite.get(place) ?? [];
    const pathfinder = !earlier.some((ms) => ms <= diveMs && diveMs - ms <= PATHFINDER_DAYS * DAY_MS);
    seenAtSite.set(place, [...earlier, diveMs]);
    if (!report.userId) continue;

    const siteKey = `${report.userId}|${place}`;
    const sameDive = (countedAtSite.get(siteKey) ?? []).some((ms) => Math.abs(ms - diveMs) < SAME_DIVE_HOURS * HOUR_MS);
    if (sameDive) {
      awards.set(report.id, { reportId: report.id, points: 0, reasons: [], uncounted: "same-dive" });
      continue;
    }
    const dayKey = `${report.userId}|${report.time.slice(0, 10)}`;
    const today = countedByDay.get(dayKey) ?? 0;
    if (today >= REPORTS_PER_DAY) {
      awards.set(report.id, { reportId: report.id, points: 0, reasons: [], uncounted: "daily-limit" });
      continue;
    }
    countedByDay.set(dayKey, today + 1);
    countedAtSite.set(siteKey, [...(countedAtSite.get(siteKey) ?? []), diveMs]);

    const reasons: AwardReason[] = ["report"];
    const lagMs = filedMs(report) - diveMs;
    if (report.filedAt && lagMs >= -HOUR_MS && lagMs <= FRESH_HOURS * HOUR_MS) reasons.push("fresh");
    if (pathfinder) reasons.push("pathfinder");
    awards.set(report.id, {
      reportId: report.id,
      points: reasons.reduce((sum, reason) => sum + POINTS[reason], 0),
      reasons,
    });
  }
  return awards;
}

/**
 * Each signed-in diver's site ratings that earn points, with the Maldives day they count on: one per site (the store keeps one
 * per diver and site), at most RATINGS_PER_DAY a day by when each diver first rated the site. A removed rating earns
 * nothing; given again, it counts on its first day, so changing, removing and re-rating never earn more or move points
 * into this month.
 */
export function countedRatings(ratings: readonly Rating[]): Map<string, { day: string; rating: Rating }[]> {
  const byUser = new Map<string, { day: string; rating: Rating }[]>();
  const perDay = new Map<string, number>();
  const firstAt = (rating: Rating) => rating.firstRatedAt ?? rating.updatedAt;
  const ordered = [...ratings]
    .filter((rating) => rating.userId && !rating.removedAt && !Number.isNaN(Date.parse(firstAt(rating))))
    .sort((a, b) => firstAt(a).localeCompare(firstAt(b)) || a.siteId.localeCompare(b.siteId));
  for (const rating of ordered) {
    const day = toMaldivesWall(firstAt(rating)).slice(0, 10);
    const dayKey = `${rating.userId}|${day}`;
    const today = perDay.get(dayKey) ?? 0;
    if (today >= RATINGS_PER_DAY) continue;
    perDay.set(dayKey, today + 1);
    byUser.set(rating.userId!, [...(byUser.get(rating.userId!) ?? []), { day, rating }]);
  }
  return byUser;
}

type AddedSite = Pick<Site, "id" | "addedBy" | "addedAt" | "hidden">;
/** The sites a diver added: how many, how many another diver reported at, and what they earned, by day. */
type SitesAdded = { count: number; reported: number; earned: { day: string; points: number }[] };

/**
 * What each diver's added sites earn: POINTS.newSite on the day each was added, for NEW_SITES_PER_DAY a day, and
 * POINTS.siteReported on the day of the first counted report another diver filed at it (`awards` is in filing order). A
 * site taken down earns nothing.
 */
function sitesAddedBy(sites: readonly AddedSite[], reports: readonly Report[], awards: ReadonlyMap<string, ReportAward>): Map<string, SitesAdded> {
  const shown = sites.filter((site) => site.addedBy && !site.hidden);
  const adderOf = new Map(shown.map((site) => [site.id, site.addedBy!]));
  const byId = new Map(reports.map((report) => [report.id, report]));
  const firstReport = new Map<string, string>();
  for (const [id, award] of awards) {
    const report = byId.get(id)!;
    const adder = adderOf.get(report.siteId);
    if (!adder || adder === report.userId || award.points === 0 || firstReport.has(report.siteId)) continue;
    firstReport.set(report.siteId, report.time.slice(0, 10));
  }
  const byUser = new Map<string, SitesAdded>();
  const perDay = new Map<string, number>();
  for (const site of [...shown].sort((a, b) => (a.addedAt ?? "").localeCompare(b.addedAt ?? "") || a.id.localeCompare(b.id))) {
    const row = byUser.get(site.addedBy!) ?? { count: 0, reported: 0, earned: [] };
    byUser.set(site.addedBy!, row);
    row.count += 1;
    if (site.addedAt) {
      const day = toMaldivesWall(site.addedAt).slice(0, 10);
      const key = `${site.addedBy}|${day}`;
      const today = perDay.get(key) ?? 0;
      if (today < NEW_SITES_PER_DAY) {
        perDay.set(key, today + 1);
        row.earned.push({ day, points: POINTS.newSite });
      }
    }
    const reported = firstReport.get(site.id);
    if (reported) {
      row.reported += 1;
      row.earned.push({ day: reported, points: POINTS.siteReported });
    }
  }
  return byUser;
}

/** Each signed-in diver's points, counts and badges. Divers who contributed nothing that counts are left out. */
export function diverStats(
  reports: readonly Report[],
  users: readonly User[],
  // With what flowLeadOf reads, so a follower pin's reports count as its channel's.
  sites: readonly (Pick<Site, "id" | "atollId" | "addedBy"> & Partial<Pick<Site, "flowFromSiteId" | "sourceUrl" | "siteType">>)[],
  nowMs: number = Date.now(),
  ratings: readonly Rating[] = [],
  siteEdits: readonly SiteEdit[] = [],
  /** The place each report is for (reportPlaceOf in lib/store.ts); by default only follower pins join their channel. */
  placeOf: (siteId: string) => string = flowLeadOf(sites),
  pinMoves: readonly PinMove[] = [],
  /** The sites added in the app, as stored: one since published in the catalog has lost its adder in `sites`. */
  added: readonly AddedSite[] = sites,
): DiverStats[] {
  const awards = reportAwards(reports, placeOf);
  const rated = countedRatings(ratings);
  // A ban takes back a diver's live text; revisions of theirs others wrote over stay standing but earn nothing.
  const banned = new Set(users.filter((user) => user.bannedAt).map((user) => user.id));
  const edited = countedEdits(
    siteEdits.filter((edit) => !banned.has(edit.userId)),
    EDITS_COUNTED_PER_DAY,
  );
  const moved = countedMoves(
    pinMoves.filter((move) => !banned.has(move.userId)),
    PIN_FIXES_PER_DAY,
  );
  const addedBy = sitesAddedBy(added, reports, awards);
  const atollOf = new Map(sites.map((site) => [site.id, site.atollId]));
  const month = toMaldivesWall(new Date(nowMs).toISOString()).slice(0, 7);
  const reportersBySite = new Map<string, Set<string>>();
  for (const report of reports) {
    if (!report.userId) continue;
    const set = reportersBySite.get(report.siteId) ?? new Set<string>();
    set.add(report.userId);
    reportersBySite.set(report.siteId, set);
  }

  return users
    .map((user) => {
      const counted = reports.filter((report) => report.userId === user.id && (awards.get(report.id)?.points ?? 0) > 0);
      const mine = counted.map((report) => ({ report, award: awards.get(report.id)! }));
      const myRatings = rated.get(user.id) ?? [];
      const myEdits = edited.get(user.id) ?? [];
      const myMoves = moved.get(user.id) ?? [];
      const mySites = addedBy.get(user.id) ?? { count: 0, reported: 0, earned: [] };
      const earnings = [
        ...mine.map((item) => ({ day: item.report.time, points: item.award.points })),
        ...myRatings.map((item) => ({ day: item.day, points: ratingWorth(item.rating) })),
        ...myEdits.map((item) => ({ day: item.day, points: POINTS.edit + (item.firstDescription ? POINTS.firstDescription : 0) })),
        ...myMoves.map((item) => ({ day: item.day, points: POINTS.pinFix })),
        ...mySites.earned,
      ];
      const sum = (items: readonly { points: number }[]) => items.reduce((total, item) => total + item.points, 0);
      const points = sum(earnings);
      const monthPoints = sum(earnings.filter((item) => item.day.slice(0, 7) === month));
      // Pins that show one forecast are one site here too, as the rules say.
      const siteIds = new Set(counted.map((report) => placeOf(report.siteId)));
      const atollIds = new Set(counted.map((report) => atollOf.get(report.siteId)).filter((id): id is string => id != null));
      const bestStreak = longestDayRun(counted.map((report) => report.time.slice(0, 10)));
      const fresh = mine.filter((item) => item.award.reasons.includes("fresh")).length;
      const scout = added.some(
        (site) =>
          site.addedBy === user.id && !site.hidden && [...(reportersBySite.get(site.id) ?? [])].some((id) => id !== user.id),
      );
      const earned: Record<BadgeId, boolean> = {
        "first-report": counted.length >= 1,
        "reports-10": counted.length >= 10,
        "reports-50": counted.length >= 50,
        "sites-5": siteIds.size >= 5,
        "sites-15": siteIds.size >= 15,
        "atolls-3": atollIds.size >= 3,
        pathfinder: mine.some((item) => item.award.reasons.includes("pathfinder")),
        "fresh-10": fresh >= 10,
        "streak-3": bestStreak >= 3,
        "streak-7": bestStreak >= 7,
        "site-scout": scout,
        "ratings-10": myRatings.length >= 10,
        "first-edit": myEdits.length >= 1,
        "edits-5": myEdits.length >= 5,
        "edits-25": myEdits.length >= 25,
        "pins-3": myMoves.length >= 3,
        "sites-added-3": mySites.reported >= 3,
        "photos-5": myRatings.filter((item) => item.rating.photos?.length).length >= 5,
        "reviews-10": myRatings.filter((item) => isWrittenReview(item.rating)).length >= 10,
      };
      return {
        userId: user.id,
        nickname: user.nickname,
        points,
        monthPoints,
        reports: counted.length,
        ratings: myRatings.length,
        edits: myEdits.length,
        pinFixes: myMoves.length,
        sitesAdded: mySites.count,
        sites: siteIds.size,
        atolls: atollIds.size,
        bestStreak,
        badges: BADGES.map((badge) => badge.id).filter((id) => earned[id]),
      };
    })
    .filter((stats) => stats.points > 0 || stats.badges.length > 0);
}

export type LeaderboardPeriod = "month" | "all";

/** Divers ranked by points for the period, ties sharing a rank. Divers with no points in the period are left out. */
export function leaderboard(
  stats: readonly DiverStats[],
  period: LeaderboardPeriod,
): (DiverStats & { rank: number; periodPoints: number })[] {
  const scored = stats
    .map((item) => ({ ...item, periodPoints: period === "month" ? item.monthPoints : item.points }))
    .filter((item) => item.periodPoints > 0)
    .sort(
      (a, b) =>
        b.periodPoints - a.periodPoints || b.reports - a.reports || a.nickname.localeCompare(b.nickname),
    );
  let rank = 0;
  return scored.map((item, index) => {
    if (index === 0 || item.periodPoints !== scored[index - 1].periodPoints) rank = index + 1;
    return { ...item, rank };
  });
}

/** The longest run of consecutive calendar days among "YYYY-MM-DD" dates. */
export function longestDayRun(dates: readonly string[]): number {
  const days = [...new Set(dates)].map((date) => Date.parse(`${date}T00:00:00Z`)).filter(Number.isFinite).sort((a, b) => a - b);
  let best = 0;
  let run = 0;
  for (let index = 0; index < days.length; index += 1) {
    run = index > 0 && days[index] - days[index - 1] === DAY_MS ? run + 1 : 1;
    best = Math.max(best, run);
  }
  return best;
}
