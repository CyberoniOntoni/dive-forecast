import { moveSummary } from "./pin-moves";
import { countedReports } from "./accounts";
import { parseWall } from "./forecast";
import { banRefusal, contentKey, FLAG_REASON_LABELS, liveSources, type ModeratedContent } from "./moderation";
import { strengthLabel } from "./nowcast-glance";
import { photoUrl } from "./site-photos-limits";
import { WIKI_LABELS } from "./site-wiki-limits";
import type { ContentFlag, DivePlan, FlagKind, Report, StoreData, User, WikiField } from "./types";

/**
 * Everything divers did lately, newest first, for moderators at /moderation: dive reports, ratings and reviews with
 * their photos, sites added in the app, edits to site texts, dive plans, sign-ups and content reports. Built from the store as it stands;
 * nothing here is shown to anyone but a moderator, and never an email.
 */

export const ACTIVITY_KINDS = ["report", "review", "rating", "site", "edit", "plan", "signup", "flag"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/** The filter tabs on /moderation, each a set of kinds. */
export const ACTIVITY_FILTERS = {
  all: { label: "Everything", kinds: ACTIVITY_KINDS },
  reports: { label: "Dive reports", kinds: ["report"] },
  reviews: { label: "Reviews and ratings", kinds: ["review", "rating"] },
  sites: { label: "New sites", kinds: ["site"] },
  edits: { label: "Site edits", kinds: ["edit"] },
  plans: { label: "Dive plans", kinds: ["plan"] },
  divers: { label: "Sign-ups", kinds: ["signup"] },
  flags: { label: "Content reports", kinds: ["flag"] },
} as const satisfies Record<string, { label: string; kinds: readonly ActivityKind[] }>;
export type ActivityFilter = keyof typeof ACTIVITY_FILTERS;

export const ACTIVITY_DAYS = 30;
/** Items to a page on /moderation; older ones are on the next pages, so the whole window can be read. */
export const ACTIVITY_PAGE_SIZE = 100;

export type ActivityDiver = {
  userId: string;
  nickname: string;
  banned: boolean;
  /** The store-review account (lib/review-account.ts): its content is hidden from everyone else. */
  storeReview: boolean;
};

/** What a moderator can take down from the feed, in the shape of a content report (ContentFlag). */
export type ActivityTarget = ModeratedContent;

export type ActivityItem = {
  key: string;
  kind: ActivityKind;
  /** ISO UTC. */
  at: string;
  /** Who did it. Null for a deleted account or a rating from before sign-in. */
  diver: ActivityDiver | null;
  site: { id: string; name: string; hidden: boolean } | null;
  /** One line: what happened. */
  summary: string;
  /** The diver's own words, if any: review, site notes, About me, plan notes, a content report's note. */
  text: string | null;
  photos: string[];
  /** A page to open, besides the site and the diver. */
  href: string | null;
  /** What "Remove" takes down; null when there is nothing to remove. */
  removable: ActivityTarget | null;
  /**
   * What "Ban diver" sends, when it is offered for whoever did it (banRefusal: never oneself or the store-review
   * account); null otherwise. Apart from `removable`, so a dive report or a hidden site can still ban its diver.
   */
  banTarget: ActivityTarget | null;
  /** Who to name when `diver` is null: a rating from before sign-in, or an account since deleted. */
  noDiver: string;
  /**
   * On a dive report: its id, the id it was filed under (a deleted account keeps its `deleted-…` id), whether a
   * moderator hid it, and how many of that id's reports still teach the forecast (countedReports, for "Hide all their
   * reports"). Null on every other kind.
   */
  report: { id: string; userId: string | null; hidden: boolean; diverVisible: number } | null;
  /** Open content reports on the same thing. */
  openFlags: number;
};

export type ActivitySiteLookup = (siteId: string) => { name: string; hidden?: boolean } | null | undefined;

/** When a report was filed, ISO UTC; reports from before filedAt was kept fall back to the dive time (UTC+5). */
function reportAt(report: Report): string | null {
  if (report.filedAt) return report.filedAt;
  // parseWall reads Maldives wall time as if it were UTC; the Maldives are 5 hours ahead.
  const ms = parseWall(report.time) - 5 * 60 * 60 * 1000;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/**
 * Recent activity, newest first: the last `days` days of the given kinds. Ban is offered on items whose diver
 * `moderatorId` may ban (none without one).
 */
export function recentActivity(
  store: StoreData,
  lookupSite: ActivitySiteLookup,
  nowMs: number,
  {
    days = ACTIVITY_DAYS,
    kinds = ACTIVITY_KINDS,
    moderatorId,
    moderatorEmails = null,
  }: { days?: number; kinds?: readonly ActivityKind[]; moderatorId?: string; moderatorEmails?: string | null } = {},
): ActivityItem[] {
  const since = nowMs - days * 24 * 60 * 60 * 1000;
  const recent = (at: string | null | undefined): at is string => {
    const ms = at ? Date.parse(at) : NaN;
    return Number.isFinite(ms) && ms > since && ms <= nowMs + 60_000;
  };
  const wanted = new Set(kinds);
  const users = new Map(store.users.map((user) => [user.id, user]));
  const diver = (id: string | undefined): ActivityDiver | null => {
    const user: User | undefined = id ? users.get(id) : undefined;
    return user ? { userId: user.id, nickname: user.nickname, banned: Boolean(user.bannedAt), storeReview: Boolean(user.storeReview) } : null;
  };
  const siteCache = new Map<string, ActivityItem["site"]>();
  const site = (id: string | undefined): ActivityItem["site"] => {
    if (!id) return null;
    if (!siteCache.has(id)) {
      const found = store.sites.find((item) => item.id === id) ?? lookupSite(id);
      siteCache.set(id, found ? { id, name: found.name, hidden: Boolean(found.hidden) } : { id, name: id, hidden: false });
    }
    return siteCache.get(id)!;
  };
  const openFlags = (target: ActivityTarget) =>
    store.flags.filter((flag) => !flag.resolvedAt && contentKey(flag) === contentKey(target)).length;
  const items: ActivityItem[] = [];
  // Content reports name their reporter as the diver; banning is for whose content it is, so they get no Ban.
  // `subject` is what content reports on this item would name; it counts open ones even when nothing is left to remove.
  const visibleBy = new Map<string, number>();
  for (const report of countedReports(store)) {
    if (report.userId) visibleBy.set(report.userId, (visibleBy.get(report.userId) ?? 0) + 1);
  }
  const push = (item: Omit<ActivityItem, "openFlags" | "banTarget" | "noDiver" | "report"> & { report?: ActivityItem["report"] }, userId: string | undefined, subject: ActivityTarget | null = null) => {
    const bannable = moderatorId != null && item.kind !== "flag" && item.diver != null && banRefusal(store, item.diver.userId, moderatorId, moderatorEmails) == null;
    items.push({
      ...item,
      openFlags: subject ? openFlags(subject) : 0,
      banTarget: bannable ? { kind: "diver", userId: item.diver!.userId } : null,
      noDiver: userId ? "Deleted account" : "No account",
      report: item.report ?? null,
    });
  };

  if (wanted.has("report")) {
    for (const report of store.reports) {
      const at = reportAt(report);
      if (!recent(at)) continue;
      const shown = report.predicted?.shown;
      const said = report.predicted?.hindcast ? "hindcast (worked out after the dive) said" : "forecast said";
      const forecast = shown ? `; ${said} ${shown.direction}, ${strengthLabel(shown.strength)}` : "";
      push({
        key: `report:${report.id}`,
        kind: "report",
        at,
        diver: diver(report.userId),
        site: site(report.siteId),
        summary: `Dive report: ${report.direction}, ${strengthLabel(report.strength)} at ${report.time.replace("T", " ")} (Maldives)${forecast}${report.hiddenAt ? "; hidden, not in the forecast" : ""}`,
        text: null,
        photos: [],
        href: null,
        removable: null,
        report: { id: report.id, userId: report.userId ?? null, hidden: Boolean(report.hiddenAt), diverVisible: report.userId ? (visibleBy.get(report.userId) ?? 0) : 0 },
      }, report.userId);
    }
  }

  if (wanted.has("review") || wanted.has("rating")) {
    for (const rating of store.ratings) {
      if (rating.removedAt || !recent(rating.updatedAt)) continue;
      const written = Boolean(rating.review || rating.photos?.length);
      if (!wanted.has(written ? "review" : "rating")) continue;
      const photos = (rating.photos ?? []).map((photo) => photoUrl(rating.siteId, photo.id));
      const subject: ActivityTarget | null = rating.userId ? { kind: "review", siteId: rating.siteId, userId: rating.userId } : null;
      push({
        key: `rating:${rating.siteId}:${rating.userId ?? "anonymous"}`,
        kind: written ? "review" : "rating",
        at: rating.updatedAt,
        diver: diver(rating.userId),
        site: site(rating.siteId),
        summary: written
          ? `Review, ${rating.score}/5${photos.length ? `, ${plural(photos.length, "photo")}` : ""}`
          : `Rating, ${rating.score}/5`,
        text: rating.review ?? null,
        photos,
        href: null,
        removable: written ? subject : null,
      }, rating.userId, subject);
    }
  }

  if (wanted.has("site")) {
    for (const added of store.sites) {
      if (added.sourceUrl !== "user" || !recent(added.addedAt)) continue;
      const photos = (added.photos ?? []).map((photo) => photoUrl(added.id, photo.id));
      const subject: ActivityTarget = { kind: "site", siteId: added.id, ...(added.addedBy ? { userId: added.addedBy } : {}) };
      const depths = added.diveTopM != null || added.diveMaxM != null ? `, ${added.diveTopM ?? "?"}–${added.diveMaxM ?? "?"} m` : "";
      push({
        key: `site:${added.id}`,
        kind: "site",
        at: added.addedAt,
        diver: diver(added.addedBy),
        site: site(added.id),
        summary: `New site${added.diverSiteType ? ` (${added.diverSiteType.replace(/-/g, " ")})` : ""}${depths}${photos.length ? `, ${plural(photos.length, "photo")}` : ""}${added.hidden ? ", hidden" : ""}`,
        text: added.howToDive ?? null,
        photos,
        href: null,
        removable: added.hidden ? null : subject,
      }, added.addedBy, subject);
    }
  }

  if (wanted.has("edit")) {
    // The revisions each site's fields show now: only those can be taken back (takeBackTexts in lib/moderation.ts).
    // A site taken down shows none.
    const takenDown = new Set(store.sites.filter((site) => site.hidden).map((site) => site.id));
    const shown = new Map<string, Set<string>>();
    const showsNow = (siteId: string, editId: string) => {
      if (takenDown.has(siteId)) return false;
      if (!shown.has(siteId)) shown.set(siteId, new Set([...liveSources(store, siteId).values()].map((item) => item.id)));
      return shown.get(siteId)!.has(editId);
    };
    for (const edit of store.siteEdits) {
      // Dated by its last step (proposed, reviewed, taken back), so a late approval still shows in the feed.
      const last = [edit.createdAt, edit.reviewedAt, edit.revertedAt].filter((at): at is string => Boolean(at)).sort().at(-1)!;
      if (!recent(last)) continue;
      const fields = (Object.keys(edit.changes) as WikiField[]).map((field) => WIKI_LABELS[field]).join(" and ");
      const reviewer = edit.reviewerId && edit.reviewerId !== edit.userId ? diver(edit.reviewerId)?.nickname : null;
      const live = edit.status === "approved" && !edit.revertedAt && showsNow(edit.siteId, edit.id);
      const status =
        edit.status === "pending"
          ? "waiting for review"
          : edit.status === "rejected"
            ? `rejected${reviewer ? ` by ${reviewer}` : ""}${edit.rejectReason ? `: ${edit.rejectReason}` : ""}`
            : edit.revertedAt
              ? "approved, then taken back"
              : takenDown.has(edit.siteId)
                ? "approved, site taken down"
                : !live
                  ? "approved, since written over"
                  : edit.reviewerId === edit.userId
                    ? "live (a moderator's own)"
                    : `approved${reviewer ? ` by ${reviewer}` : ""}`;
      const texts = (Object.keys(edit.changes) as WikiField[]).map((field) => `${WIKI_LABELS[field]}: ${edit.changes[field] || "(cleared)"}`);
      push({
        key: `edit:${edit.id}`,
        kind: "edit",
        at: last,
        diver: diver(edit.userId),
        site: site(edit.siteId),
        summary: `Edit to ${fields} (${status})`,
        text: [edit.note ? `Note: ${edit.note}` : null, ...texts].filter(Boolean).join("\n") || null,
        photos: [],
        href: edit.status === "approved" ? `/sites/${edit.siteId}/history` : edit.status === "pending" ? "/moderation#site-edits" : null,
        // Take back their text (removeFlagged, kind "text"): only while a field shows this revision. One written over
        // stays, as takeBackTexts leaves it, so the button would do nothing (or take back another of theirs).
        removable: live ? { kind: "text", siteId: edit.siteId, userId: edit.userId } : null,
      }, edit.userId, { kind: "text", siteId: edit.siteId, userId: edit.userId });
    }
    for (const move of store.pinMoves) {
      const last = [move.createdAt, move.reviewedAt].filter((at): at is string => Boolean(at)).sort().at(-1)!;
      if (!recent(last)) continue;
      const reviewer = move.reviewerId && move.reviewerId !== move.userId ? diver(move.reviewerId)?.nickname : null;
      const status =
        move.status === "pending"
          ? "waiting for review"
          : move.status === "rejected"
            ? `rejected${reviewer ? ` by ${reviewer}` : ""}${move.rejectReason ? `: ${move.rejectReason}` : ""}`
            : move.reviewerId === move.userId
              ? store.sites.some((added) => added.id === move.siteId && added.addedBy === move.userId)
                ? "their own pin, moved at once"
                : "approved (a moderator's own)"
              : `approved${reviewer ? ` by ${reviewer}` : ""}`;
      push({
        key: `pin:${move.id}`,
        kind: "edit",
        at: last,
        diver: diver(move.userId),
        site: site(move.siteId),
        summary: `Pin move ${moveSummary(move.from, move.to)} (${status})`,
        text: move.note ? `Note: ${move.note}` : null,
        photos: [],
        href: move.status === "pending" ? "/moderation#pin-moves" : null,
        removable: null,
      }, move.userId, null);
    }
  }

  if (wanted.has("plan")) {
    for (const plan of store.plans) {
      if (!recent(plan.updatedAt)) continue;
      const dives = plan.days.reduce((sum, day) => sum + day.stops.length, 0);
      const subject: ActivityTarget = { kind: "plan", planId: plan.id, userId: plan.ownerId };
      const edited = plan.updatedAt !== plan.createdAt;
      push({
        key: `plan:${plan.id}`,
        kind: "plan",
        at: plan.updatedAt,
        diver: diver(plan.ownerId),
        site: null,
        summary: `Dive plan ${edited ? "edited" : "made"}: “${plan.title}”, ${plural(plan.days.length, "day")}, ${plural(dives, "dive")}`,
        text: planNotes(plan),
        photos: [],
        href: `/plans/${plan.id}`,
        removable: subject,
      }, plan.ownerId, subject);
    }
  }

  if (wanted.has("signup")) {
    for (const user of store.users) {
      if (!recent(user.createdAt)) continue;
      push({
        key: `signup:${user.id}`,
        kind: "signup",
        at: user.createdAt,
        diver: diver(user.id),
        site: null,
        summary: `Signed up${user.acceptedTermsAt ? "" : " (has not agreed to the content rules)"}`,
        text: user.about ? `About me: ${user.about}` : null,
        photos: [],
        href: null,
        removable: user.bannedAt ? null : { kind: "diver", userId: user.id },
      }, user.id, { kind: "diver", userId: user.id });
    }
  }

  if (wanted.has("flag")) {
    const what: Record<FlagKind, string> = { review: "a review", site: "an added site", diver: "a diver's profile", text: "a site's text", plan: "a dive plan" };
    for (const flag of store.flags as ContentFlag[]) {
      if (!recent(flag.createdAt)) continue;
      const owner = diver(flag.userId);
      const status = flag.resolvedAt ? `closed: ${flag.resolution ?? "done"}` : "open";
      push({
        key: `flag:${flag.id}`,
        kind: "flag",
        at: flag.createdAt,
        diver: diver(flag.reporterId),
        site: site(flag.siteId),
        summary: `Reported ${what[flag.kind]}${owner ? ` by ${owner.nickname}` : ""}: ${FLAG_REASON_LABELS[flag.reason]} (${status})`,
        text: flag.note ?? null,
        photos: [],
        href: null,
        removable: null,
      }, flag.reporterId);
    }
  }

  return items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.key.localeCompare(b.key));
}

/** The plan's notes and each dive's note, a line each: all shown on its public share page. Null when it has none. */
export function planNotes(plan: DivePlan): string | null {
  const stopNotes = plan.days.flatMap((day) => day.stops.flatMap((stop) => (stop.note ? [`${day.date} ${stop.time}: ${stop.note}`] : [])));
  return [plan.notes, ...stopNotes].filter(Boolean).join("\n") || null;
}

/** Counts of recent activity by kind, for the filter tabs. */
export function activityCounts(items: readonly ActivityItem[]): Record<ActivityKind, number> {
  const counts = Object.fromEntries(ACTIVITY_KINDS.map((kind) => [kind, 0])) as Record<ActivityKind, number>;
  for (const item of items) counts[item.kind] += 1;
  return counts;
}

export function readActivityFilter(value: unknown): ActivityFilter {
  return typeof value === "string" && Object.hasOwn(ACTIVITY_FILTERS, value) ? (value as ActivityFilter) : "all";
}
