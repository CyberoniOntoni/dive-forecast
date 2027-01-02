import { describe, expect, it } from "vitest";
import { diverStats, leaderboard, longestDayRun, reportAwards } from "./points";
import { BADGES, POINTS } from "./points-rules";
import type { PinMove, Rating, Report, SiteEdit, User } from "./types";

function report(id: string, userId: string | undefined, siteId: string, time: string, filedAt?: string): Report {
  return { id, siteId, time, direction: "incoming", strength: "mild", userId, filedAt };
}

const users: User[] = [
  { id: "a", email: "a@x.co", nickname: "Ann", createdAt: "" },
  { id: "b", email: "b@x.co", nickname: "Bob", createdAt: "" },
];

describe("reportAwards", () => {
  it("gives the base, a fresh bonus within 3 hours, and a pathfinder bonus at a quiet site", () => {
    // 09:00 Maldives is 04:00Z.
    const awards = reportAwards([
      report("1", "a", "s1", "2026-10-01T09:00", "2026-10-01T05:30:00Z"),
      report("2", "b", "s1", "2026-10-01T11:00", "2026-10-02T05:00:00Z"),
    ]);
    expect(awards.get("1")).toMatchObject({ points: 25, reasons: ["report", "fresh", "pathfinder"] });
    expect(awards.get("2")).toMatchObject({ points: 10, reasons: ["report"] });
  });

  it("counts one report per dive and four per day", () => {
    const reports = [
      report("1", "a", "s1", "2026-10-01T09:00"),
      report("2", "a", "s1", "2026-10-01T10:00"),
      report("3", "a", "s2", "2026-10-01T11:00"),
      report("4", "a", "s3", "2026-10-01T14:00"),
      report("5", "a", "s4", "2026-10-01T16:00"),
      report("6", "a", "s5", "2026-10-01T18:00"),
    ];
    const awards = reportAwards(reports);
    expect(awards.get("2")).toMatchObject({ points: 0, uncounted: "same-dive" });
    expect(awards.get("6")).toMatchObject({ points: 0, uncounted: "daily-limit" });
    expect([...awards.values()].filter((award) => award.points > 0)).toHaveLength(4);
  });

  it("counts a pin that shows a channel's forecast as that channel: one dive at both earns once, no second pathfinder", () => {
    const reports = [report("1", "a", "channel", "2026-10-01T09:00"), report("2", "a", "garden", "2026-10-01T10:00"), report("3", "b", "garden", "2026-10-01T11:00")];
    const sites = [
      { id: "channel", atollId: "x", siteType: "pass" as const },
      { id: "garden", atollId: "x", flowFromSiteId: "channel" },
    ];
    const awards = reportAwards(reports, (siteId) => (siteId === "garden" ? "channel" : siteId));
    expect(awards.get("2")).toMatchObject({ points: 0, uncounted: "same-dive" });
    expect(awards.get("3")?.reasons).toEqual(["report"]);
    // diverStats finds the follower from the sites itself.
    const ann = diverStats(reports, users, sites, Date.parse("2026-10-15T00:00:00Z")).find((item) => item.userId === "a")!;
    expect(ann.reports).toBe(1);
    // Another dive at the garden later that day earns, but is still the one site for the site badges.
    const later = [...reports, report("4", "a", "garden", "2026-10-01T15:00")];
    const again = diverStats(later, users, sites, Date.parse("2026-10-15T00:00:00Z")).find((item) => item.userId === "a")!;
    expect(again.reports).toBe(2);
    expect(again.sites).toBe(1);
  });

  it("lets an anonymous report block a pathfinder bonus but earn nothing itself", () => {
    const awards = reportAwards([
      report("old", undefined, "s1", "2026-10-01T09:00"),
      report("1", "a", "s1", "2026-10-10T09:00"),
    ]);
    expect(awards.has("old")).toBe(false);
    expect(awards.get("1")?.reasons).toEqual(["report"]);
  });
});

describe("diverStats and leaderboard", () => {
  it("adds up points, sites, atolls, streaks and badges, and ranks by the period", () => {
    const reports = [
      report("1", "a", "s1", "2026-10-01T09:00"),
      report("2", "a", "s2", "2026-10-02T09:00"),
      report("3", "a", "s3", "2026-10-03T09:00"),
      report("4", "b", "s4", "2026-09-10T09:00"),
      report("5", "b", "s5", "2026-09-11T09:00"),
      report("6", "b", "s6", "2026-09-12T09:00"),
      report("7", "b", "s7", "2026-09-20T09:00"),
    ];
    const sites = [
      { id: "s1", atollId: "x" },
      { id: "s2", atollId: "y" },
      { id: "s3", atollId: "z" },
      { id: "s4", atollId: "x", addedBy: "a" },
    ];
    const stats = diverStats(reports, users, sites, Date.parse("2026-10-15T00:00:00Z"));
    const ann = stats.find((item) => item.userId === "a")!;
    expect(ann).toMatchObject({ points: 70, monthPoints: 60, reports: 3, sites: 3, atolls: 3, bestStreak: 3 });
    expect(ann.badges).toEqual(["first-report", "atolls-3", "pathfinder", "streak-3", "site-scout"]);
    expect(leaderboard(stats, "month").map((row) => [row.nickname, row.rank])).toEqual([["Ann", 1]]);
    expect(leaderboard(stats, "all").map((row) => [row.nickname, row.rank, row.periodPoints])).toEqual([
      ["Bob", 1, 80],
      ["Ann", 2, 70],
    ]);
  });
});

describe("rating points", () => {
  it("gives points for each site rated, four a day, counted in the month they were saved", () => {
    const rating = (siteId: string, userId: string, updatedAt: string): Rating => ({ siteId, score: 4, updatedAt, userId });
    const ratings = [
      ...["s1", "s2", "s3", "s4", "s5"].map((id) => rating(id, "a", "2026-10-10T04:00:00Z")),
      rating("s6", "a", "2026-09-30T04:00:00Z"),
      { siteId: "s7", score: 5, updatedAt: "2026-10-10T04:00:00Z" },
    ];
    const stats = diverStats([], users, [], Date.parse("2026-10-15T00:00:00Z"), ratings);
    expect(stats).toHaveLength(1);
    expect(stats[0]).toMatchObject({ userId: "a", ratings: 5, points: 15, monthPoints: 12, reports: 0 });
    expect(leaderboard(stats, "month").map((row) => [row.nickname, row.periodPoints])).toEqual([["Ann", 12]]);
  });

  it("counts a changed or re-given rating on the day it was first given, and a removed one not at all", () => {
    const now = Date.parse("2026-10-15T00:00:00Z");
    // Rated in September, changed this month: still September's points, not this month's.
    const changed: Rating = { siteId: "s1", score: 2, userId: "a", firstRatedAt: "2026-09-20T04:00:00Z", updatedAt: "2026-10-12T04:00:00Z" };
    const removed: Rating = { siteId: "s2", score: 4, userId: "a", firstRatedAt: "2026-10-10T04:00:00Z", updatedAt: "2026-10-11T04:00:00Z", removedAt: "2026-10-11T04:00:00Z" };
    const stats = diverStats([], users, [], now, [changed, removed]);
    expect(stats[0]).toMatchObject({ ratings: 1, points: 3, monthPoints: 0 });
  });

  it("keeps the daily limit on first-rated days, so removing and re-rating never lifts it", () => {
    const day = "2026-10-10T04:00:00Z";
    // Four rated and removed, four more rated the same day, then the first four given again the next day.
    const again = ["s1", "s2", "s3", "s4"].map((id): Rating => ({ siteId: id, score: 4, userId: "a", firstRatedAt: day, updatedAt: "2026-10-11T04:00:00Z" }));
    const others = ["s5", "s6", "s7", "s8"].map((id): Rating => ({ siteId: id, score: 4, userId: "a", firstRatedAt: "2026-10-10T05:00:00Z", updatedAt: "2026-10-10T05:00:00Z" }));
    const stats = diverStats([], users, [], Date.parse("2026-10-15T00:00:00Z"), [...again, ...others]);
    expect(stats[0]).toMatchObject({ ratings: 4, points: 12 });
  });
});

describe("points for the map: texts, pins, added sites, reviews and photos", () => {
  const now = Date.parse("2026-10-15T00:00:00Z");
  const place = (siteId: string) => siteId;
  const edit = (id: string, over: Partial<SiteEdit> = {}): SiteEdit => ({
    id,
    siteId: id,
    userId: "a",
    createdAt: "2026-10-01T04:00:00Z",
    status: "approved",
    reviewedAt: "2026-10-01T05:00:00Z",
    reviewerId: "mod",
    changes: { description: "x".repeat(200) },
    based: {},
    replaced: { description: "" },
    ...over,
  });
  const move = (id: string, over: Partial<PinMove> = {}): PinMove => ({
    id,
    siteId: id,
    userId: "a",
    createdAt: "2026-10-01T04:00:00Z",
    status: "approved",
    reviewedAt: "2026-10-01T05:00:00Z",
    reviewerId: "mod",
    from: { lat: 4, lon: 73 },
    to: { lat: 4.01, lon: 73 },
    ...over,
  });
  const ann = (input: { reports?: Report[]; ratings?: Rating[]; edits?: SiteEdit[]; moves?: PinMove[]; added?: Parameters<typeof diverStats>[8]; who?: User[] }) =>
    diverStats(input.reports ?? [], input.who ?? users, [], now, input.ratings, input.edits, place, input.moves, input.added ?? []).find((item) => item.userId === "a");

  it("pays a site's first description more, when it is long enough and nothing stood there", () => {
    expect(ann({ edits: [edit("s1")] })).toMatchObject({ points: 15, monthPoints: 15, edits: 1, badges: ["first-edit"] });
    expect(ann({ edits: [edit("s1", { changes: { description: "x".repeat(199) } })] })!.points).toBe(5);
    expect(ann({ edits: [edit("s1", { replaced: { description: "Was here." } })] })!.points).toBe(5);
    expect(ann({ edits: [edit("s1", { changes: { howToDive: "x".repeat(300) }, replaced: { howToDive: "" } })] })!.points).toBe(5);
    expect(ann({ edits: [edit("s1", { revertedAt: "2026-10-02T00:00:00Z" })] })).toBeUndefined();
    expect(ann({ edits: [edit("s1", { reviewerId: "a" })] })).toBeUndefined();
    // Four sent over two days and all approved in one evening: the limit is on the days they were sent.
    const sent = ["s1", "s2", "s3", "s4"].map((id, index) => edit(id, { createdAt: index < 2 ? "2026-09-28T04:00:00Z" : "2026-09-29T04:00:00Z" }));
    expect(ann({ edits: sent })!.points).toBe(60);
    expect(ann({ edits: ["s1", "s2", "s3", "s4"].map((id) => edit(id)) })!.points).toBe(45);
  });

  it("pays approved pin fixes, one per site and three a day, never one's own or a banned diver's", () => {
    const four = ["s1", "s2", "s3", "s4"].map((id) => move(id));
    expect(ann({ moves: four })).toMatchObject({ points: 30, pinFixes: 3, badges: ["pins-3"] });
    expect(ann({ moves: four.map((item, index) => ({ ...item, createdAt: `2026-09-2${index}T04:00:00Z` })) })!.pinFixes).toBe(4);
    expect(ann({ moves: [move("m1", { siteId: "s1" }), move("m2", { siteId: "s1", reviewedAt: "2026-10-05T05:00:00Z" })] })!.pinFixes).toBe(1);
    expect(ann({ moves: [move("s1", { reviewerId: "a" }), move("s2", { status: "pending" }), move("s3", { status: "rejected" })] })).toBeUndefined();
    expect(ann({ moves: four, who: [{ ...users[0], bannedAt: "2026-10-02T00:00:00Z" }] })).toBeUndefined();
  });

  it("pays an added site at once, two a day, and more on another diver's first counted report there", () => {
    const at = "2026-09-30T20:00:00Z"; // 1 October in the Maldives.
    const added = ["s1", "s2", "s3"].map((id) => ({ id, addedBy: "a", addedAt: at }));
    expect(ann({ added })).toMatchObject({ points: 10, monthPoints: 10, sitesAdded: 3, badges: [] });
    expect(ann({ added: added.map((site) => ({ ...site, hidden: true })) })).toBeUndefined();
    const reports = [
      report("1", "b", "s1", "2026-10-02T09:00"),
      report("2", "b", "s1", "2026-10-03T09:00"),
      report("3", "b", "s2", "2026-10-04T09:00"),
      report("4", undefined, "s3", "2026-10-04T12:00"),
    ];
    expect(ann({ added, reports })).toMatchObject({ points: 30, badges: ["site-scout"] });
    expect(ann({ added, reports: [...reports, report("5", "b", "s3", "2026-10-05T09:00")] })).toMatchObject({
      points: 40,
      badges: ["site-scout", "sites-added-3"],
    });
    // One's own report at it is a report, not the bonus.
    expect(ann({ added: added.slice(0, 1), reports: [report("1", "a", "s1", "2026-10-02T09:00")] })!.points).toBe(5 + 20);
  });

  it("adds to a rating with a long review or a photo, once, and keeps the badges for counted ratings", () => {
    const rating = (siteId: string, day: number, over: Partial<Rating> = {}): Rating => ({
      siteId,
      score: 4,
      userId: "a",
      updatedAt: `2026-10-${String(day).padStart(2, "0")}T04:00:00Z`,
      ...over,
    });
    const photos = [{ id: "p", addedBy: "a", addedAt: "2026-10-01T04:00:00Z" }];
    expect(ann({ ratings: [rating("s1", 1, { review: "x".repeat(99) })] })!.points).toBe(3);
    expect(ann({ ratings: [rating("s1", 1, { review: "x".repeat(100), photos })] })!.points).toBe(5);
    const many = Array.from({ length: 10 }, (_, index) => rating(`s${index}`, index + 1, { review: "x".repeat(100), ...(index < 5 ? { photos } : {}) }));
    expect(ann({ ratings: many })).toMatchObject({ points: 50, badges: ["ratings-10", "photos-5", "reviews-10"] });
  });

  it("gives each badge its own id and label", () => {
    expect(new Set(BADGES.map((badge) => badge.id)).size).toBe(BADGES.length);
    expect(new Set(BADGES.map((badge) => badge.label)).size).toBe(BADGES.length);
    expect(POINTS.report + POINTS.fresh + POINTS.pathfinder).toBeGreaterThan(POINTS.edit + POINTS.firstDescription);
  });
});

describe("longestDayRun", () => {
  it("finds the longest run of consecutive days", () => {
    expect(longestDayRun([])).toBe(0);
    expect(longestDayRun(["2026-10-01", "2026-10-01", "2026-10-02", "2026-10-04", "2026-10-05", "2026-10-06"])).toBe(3);
    expect(longestDayRun(["2026-02-28", "2026-03-01"])).toBe(2);
  });
});
