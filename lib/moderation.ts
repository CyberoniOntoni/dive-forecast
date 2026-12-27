import { FLAG_KINDS, FLAG_REASONS, WIKI_FIELDS, type ContentFlag, type FlagKind, type FlagReason, type SiteEdit, type SitePhoto, type StoreData, type User, type WikiField } from "./types";

/**
 * Google Play's rules for user-generated content (and our own, at /terms): divers agree to the content rules before
 * they post, can report content and divers and block divers, and moderators act on reports. These are the store
 * changes; lib/moderation-actions.ts runs them for the signed-in diver.
 */

/** A write that posts content for others to see, by a diver who has not agreed to the content rules yet. */
export const TERMS_FIRST = "Agree to the content rules first (your account page).";
/** A banned diver's sign-in. */
export const BANNED = "This account is suspended for breaking the content rules.";

/** What taking a site down says on the edits waiting on it. */
export const SITE_REMOVED_EDIT_REASON = "The site was taken down.";

/** What a ban says on the site edits its diver had waiting. */
export const BANNED_EDIT_REASON = "Account suspended.";

export const FLAG_NOTE_MAX = 500;
/** Reports one diver can file in 24 hours. */
export const FLAGS_PER_DAY = 20;
/** Divers one diver can block. */
export const BLOCKS_MAX = 500;

export const FLAG_REASON_LABELS: Record<FlagReason, string> = {
  sexual: "Nudity or sexual content",
  violence: "Violence or gore",
  hate: "Hate, harassment or bullying",
  spam: "Spam or advertising",
  privacy: "Someone's private information",
  illegal: "Illegal or dangerous",
  other: "Something else",
};

/**
 * What Remove does to each kind of content (removeFlagged), as the feed's button on /moderation says it. Here, not in
 * lib/activity.ts, because a client component reads it and lib/activity.ts pulls in the forecast code.
 */
export const REMOVE_LABELS: Record<FlagKind, string> = {
  review: "Remove review",
  site: "Hide site",
  diver: "Reset profile",
  text: "Take back their text",
  plan: "Delete plan",
};

export function hasAcceptedTerms(user: Pick<User, "acceptedTermsAt"> | null | undefined): boolean {
  return Boolean(user?.acceptedTermsAt);
}

/** Throws TERMS_FIRST unless the diver has agreed to the content rules. */
export function requireTermsAccepted(store: StoreData, userId: string): void {
  const user = store.users.find((item) => item.id === userId);
  if (!hasAcceptedTerms(user)) throw new Error(TERMS_FIRST);
}

/** `field`: on a report of a site's texts, the one reported (its writer is filled in from the store). */
export type FlagInput = { kind: FlagKind; siteId?: string; userId?: string; planId?: string; field?: WikiField; reason: FlagReason; note?: string };

/** Reads a report from a request: a known kind and reason, the ids it needs, a note of at most FLAG_NOTE_MAX. */
export function readFlagInput(input: unknown): FlagInput {
  const record = (input ?? {}) as Record<string, unknown>;
  const kind = FLAG_KINDS.find((item) => item === record.kind);
  if (!kind) throw new Error("Say what you are reporting.");
  const reason = FLAG_REASONS.find((item) => item === record.reason);
  if (!reason) throw new Error("Pick a reason.");
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  const note = text(record.note);
  if (note && note.length > FLAG_NOTE_MAX) throw new Error(`Keep the note to ${FLAG_NOTE_MAX} characters.`);
  if (kind === "plan") {
    // Whose plan it is comes from the store (addFlag).
    const planId = text(record.planId);
    if (!planId) throw new Error("Say which plan.");
    return { kind, reason, planId, ...(note ? { note } : {}) };
  }
  const siteId = text(record.siteId);
  const userId = text(record.userId);
  if (kind !== "diver" && !siteId) throw new Error("Say which site.");
  // A site's texts name no diver: the report goes to whoever wrote the newest revision still standing (addFlag).
  if (kind !== "site" && kind !== "text" && !userId) throw new Error("Say which diver.");
  const field = kind === "text" ? WIKI_FIELDS.find((item) => item === record.field) : undefined;
  // A field that is not one of ours must not fall back to the newest revision's diver: that may be someone else.
  if (kind === "text" && record.field != null && !field) throw new Error("Say which text.");
  return { kind, reason, ...(siteId ? { siteId } : {}), ...(userId ? { userId } : {}), ...(field ? { field } : {}), ...(note ? { note } : {}) };
}

/** What a report is about, as one string: reports with the same key are on the same content. */
export function contentKey({ kind, siteId, userId, planId }: ModeratedContent): string {
  return [kind, siteId ?? "", userId ?? "", planId ?? ""].join("|");
}

/**
 * Files a report, filling in whose content it is from the store. "missing" when there is no such content, "own" for
 * one's own, "duplicate" when this diver already has an open report on it, "limit" past FLAGS_PER_DAY.
 */
export function addFlag(
  store: StoreData,
  reporterId: string,
  input: FlagInput,
  nowMs: number,
): { result: "saved"; flag: ContentFlag } | { result: "missing" | "own" | "duplicate" | "limit" } {
  let owner: string | undefined;
  if (input.kind === "review") {
    const rating = store.ratings.find((item) => item.siteId === input.siteId && item.userId === input.userId && !item.removedAt);
    if (!rating || (!rating.review && !rating.photos?.length)) return { result: "missing" };
    owner = rating.userId;
  } else if (input.kind === "site") {
    const site = store.sites.find((item) => item.id === input.siteId && !item.hidden);
    if (!site) return { result: "missing" };
    owner = site.addedBy;
  } else if (input.kind === "text") {
    // A site taken down shows no texts to report, as a report on the site itself is refused.
    if (store.sites.some((item) => item.id === input.siteId && item.hidden)) return { result: "missing" };
    // Filed against the diver whose revision the reported field shows now (the web card names them per field, the app
    // sends the field). With neither, the newest standing revision's.
    const live = liveSources(store, input.siteId!);
    const source = input.field
      ? live.get(input.field)
      : input.userId
        ? [...live.values()].find((edit) => edit.userId === input.userId)
        : standingEdits(store, (edit) => edit.siteId === input.siteId).at(-1);
    if (!source) return { result: "missing" };
    owner = source.userId;
  } else if (input.kind === "plan") {
    const plan = store.plans.find((item) => item.id === input.planId);
    if (!plan) return { result: "missing" };
    owner = plan.ownerId;
  } else {
    if (!store.users.some((user) => user.id === input.userId && !user.bannedAt)) return { result: "missing" };
    owner = input.userId;
  }
  if (owner && owner === reporterId) return { result: "own" };
  const same = (flag: ContentFlag) =>
    flag.reporterId === reporterId && !flag.resolvedAt && contentKey(flag) === contentKey({ kind: input.kind, siteId: input.siteId, userId: owner, planId: input.planId });
  if (store.flags.some(same)) return { result: "duplicate" };
  const since = nowMs - 24 * 60 * 60 * 1000;
  const today = store.flags.filter((flag) => flag.reporterId === reporterId && Date.parse(flag.createdAt) > since);
  if (today.length >= FLAGS_PER_DAY) return { result: "limit" };
  const flag: ContentFlag = {
    id: crypto.randomUUID(),
    reporterId,
    kind: input.kind,
    ...(input.siteId && input.kind !== "diver" ? { siteId: input.siteId } : {}),
    ...(owner ? { userId: owner } : {}),
    ...(input.planId ? { planId: input.planId } : {}),
    reason: input.reason,
    ...(input.note ? { note: input.note } : {}),
    createdAt: new Date(nowMs).toISOString(),
  };
  store.flags.push(flag);
  return { result: "saved", flag };
}

/** Blocks or unblocks a diver for this one. Returns false when either diver is unknown or it is oneself. */
export function setBlocked(store: StoreData, userId: string, targetId: string, blocked: boolean): boolean {
  const user = store.users.find((item) => item.id === userId);
  if (!user || userId === targetId || !store.users.some((item) => item.id === targetId)) return false;
  const list = (user.blocked ?? []).filter((id) => id !== targetId);
  if (blocked) {
    if (list.length >= BLOCKS_MAX) throw new Error(`You can block at most ${BLOCKS_MAX} divers.`);
    list.push(targetId);
  }
  if (list.length) user.blocked = list;
  else delete user.blocked;
  return true;
}

/** Who this diver blocked; empty when signed out. */
export function blockedIds(store: StoreData, userId: string | null | undefined): Set<string> {
  if (!userId) return new Set();
  return new Set(store.users.find((user) => user.id === userId)?.blocked ?? []);
}

/** A photo to delete from storage once the rows naming it are gone. */
export type StoredPhoto = { siteId: string; photo: SitePhoto };

/** Takes a review and its photos down (the rating row stays as removed, like the diver's own "Remove"). */
function removeReview(store: StoreData, siteId: string, userId: string, nowIso: string): StoredPhoto[] {
  const rating = store.ratings.find((item) => item.siteId === siteId && item.userId === userId && !item.removedAt);
  if (!rating) return [];
  const photos = (rating.photos ?? []).map((photo) => ({ siteId, photo }));
  rating.firstRatedAt ??= rating.updatedAt;
  rating.removedAt = nowIso;
  rating.updatedAt = nowIso;
  delete rating.review;
  delete rating.photos;
  return photos;
}

/** Hides a site added in the app and drops its photos and notes. */
function removeSite(store: StoreData, siteId: string): StoredPhoto[] {
  const site = store.sites.find((item) => item.id === siteId && item.sourceUrl === "user");
  if (!site) return [];
  const photos = (site.photos ?? []).map((photo) => ({ siteId, photo }));
  site.hidden = true;
  delete site.photos;
  delete site.howToDive;
  // Edits waiting on it close: there is no page left for them to go on.
  for (const edit of store.siteEdits) {
    if (edit.siteId !== siteId || edit.status !== "pending") continue;
    edit.status = "rejected";
    edit.reviewedAt = new Date().toISOString();
    edit.rejectReason = SITE_REMOVED_EDIT_REASON;
  }
  for (const move of store.pinMoves) {
    if (move.siteId !== siteId || move.status !== "pending") continue;
    move.status = "rejected";
    move.reviewedAt = new Date().toISOString();
    move.rejectReason = SITE_REMOVED_EDIT_REASON;
  }
  return photos;
}

/** Clears a diver's About me and gives them a plain nickname in place of one that broke the rules. */
function resetProfile(store: StoreData, userId: string): void {
  const user = store.users.find((item) => item.id === userId);
  if (!user) return;
  delete user.about;
  let name = "";
  do name = `Diver ${crypto.randomUUID().slice(0, 6)}`;
  while (store.users.some((item) => item.nickname.toLowerCase() === name.toLowerCase()));
  user.nickname = name;
}

/** Approved site edits not taken back that match, oldest live first (lib/site-wiki.ts orders them the same way). */
function standingEdits(store: StoreData, match: (edit: SiteEdit) => boolean): SiteEdit[] {
  return store.siteEdits
    .filter((edit) => edit.status === "approved" && !edit.revertedAt && match(edit))
    .sort((a, b) => (a.reviewedAt ?? a.createdAt).localeCompare(b.reviewedAt ?? b.createdAt) || a.id.localeCompare(b.id));
}

/** The revision each field of a site's texts shows now (lib/site-wiki.ts liveTexts' `source`), by field. */
export function liveSources(store: StoreData, siteId: string): Map<WikiField, SiteEdit> {
  const sources = new Map<WikiField, SiteEdit>();
  for (const edit of standingEdits(store, (item) => item.siteId === siteId)) {
    for (const field of WIKI_FIELDS) if (edit.changes[field] != null) sources.set(field, edit);
  }
  return sources;
}

/**
 * Takes the diver's text off a site, or (no siteId) off every site: while a field shows a revision of theirs, that
 * revision is taken back, so the field falls back to the one before (again, if that is theirs too). A revision of
 * theirs that someone else already wrote over stays, like a moderator's own Take back (revertEdit): the later text
 * holds the whole field, perhaps still with their words, so /moderation points the moderator at the history.
 */
function takeBackTexts(store: StoreData, userId: string, siteId: string | undefined, nowIso: string): void {
  const sites = siteId != null ? [siteId] : [...new Set(standingEdits(store, (item) => item.userId === userId).map((item) => item.siteId))];
  for (const site of sites) {
    for (;;) {
      const theirs = [...new Set(liveSources(store, site).values())].filter((edit) => edit.userId === userId);
      if (theirs.length === 0) break;
      for (const edit of theirs) edit.revertedAt = nowIso;
    }
  }
}

/** Revisions by other divers that wrote over this diver's still standing ones on a site (see takeBackTexts). */
export function laterOverTheirs(store: StoreData, userId: string, siteId: string): number {
  const edits = standingEdits(store, (item) => item.siteId === siteId);
  const later = new Set<string>();
  edits.forEach((edit, index) => {
    if (edit.userId !== userId) return;
    for (const next of edits.slice(index + 1)) {
      if (next.userId !== userId && WIKI_FIELDS.some((field) => edit.changes[field] != null && next.changes[field] != null)) later.add(next.id);
    }
  });
  return later.size;
}

/** Takes down what a report is about. Returns the photos to delete. */
export function removeFlagged(store: StoreData, flag: ModeratedContent, nowIso: string): StoredPhoto[] {
  if (flag.kind === "review" && flag.siteId && flag.userId) return removeReview(store, flag.siteId, flag.userId, nowIso);
  if (flag.kind === "site" && flag.siteId) return removeSite(store, flag.siteId);
  if (flag.kind === "diver" && flag.userId) resetProfile(store, flag.userId);
  if (flag.kind === "text" && flag.siteId && flag.userId) takeBackTexts(store, flag.userId, flag.siteId, nowIso);
  if (flag.kind === "plan" && flag.planId) store.plans = store.plans.filter((plan) => plan.id !== flag.planId);
  return [];
}

/**
 * Bans a diver: signs them out everywhere, refuses their sign-in from now on, and removes every review, photo and site
 * they posted, their dive plans (public to anyone with the link) and their profile text, takes back their live site
 * texts and rejects the site edits they had waiting. Their dive reports stay. Returns the photos to delete.
 */
export function banDiver(store: StoreData, userId: string, nowMs: number): StoredPhoto[] | null {
  const user = store.users.find((item) => item.id === userId);
  if (!user) return null;
  const nowIso = new Date(nowMs).toISOString();
  user.bannedAt = nowIso;
  user.sessionsValidFrom = nowMs;
  const photos: StoredPhoto[] = [];
  for (const rating of store.ratings.filter((item) => item.userId === userId && !item.removedAt)) {
    photos.push(...removeReview(store, rating.siteId, userId, nowIso));
  }
  for (const site of store.sites.filter((item) => item.addedBy === userId && !item.hidden)) {
    photos.push(...removeSite(store, site.id));
  }
  // Edits they had waiting for review close, and their live revisions are taken back (moderators still see them in
  // the site's history).
  takeBackTexts(store, userId, undefined, nowIso);
  for (const edit of store.siteEdits) {
    if (edit.userId !== userId || edit.status !== "pending") continue;
    edit.status = "rejected";
    edit.reviewedAt = nowIso;
    edit.rejectReason = BANNED_EDIT_REASON;
  }
  for (const move of store.pinMoves) {
    if (move.userId !== userId || move.status !== "pending") continue;
    move.status = "rejected";
    move.reviewedAt = nowIso;
    move.rejectReason = BANNED_EDIT_REASON;
  }
  store.plans = store.plans.filter((plan) => plan.ownerId !== userId);
  resetProfile(store, userId);
  return photos;
}

/**
 * Why a moderator may not ban this diver, or null when they may: not oneself, not another moderator (`moderatorEmails`,
 * the MODERATOR_EMAILS setting: one moderator must not lock another out; take them off the list instead), not a diver
 * already banned or gone, and never the store-review account, whose sign-in details are written down in Play Console
 * (CLOUDFLARE.md § Store-review account: a ban would lock out the next review). The one rule for the buttons and the
 * server alike.
 */
export function banRefusal(store: StoreData, userId: string | undefined, moderatorId: string, moderatorEmails: string | null = null): string | null {
  if (!userId) return "No diver to ban.";
  if (userId === moderatorId) return "You cannot ban yourself.";
  const user = store.users.find((item) => item.id === userId);
  if (!user) return "That diver is gone.";
  if (user.storeReview) return "The store-review account cannot be banned.";
  if (isModeratorEmail(user.email, moderatorEmails)) return "Moderators cannot ban each other.";
  if (user.bannedAt) return "That diver is already banned.";
  return null;
}

/** The content a report, or a moderator acting from the activity feed, names. */
export type ModeratedContent = Pick<ContentFlag, "kind" | "siteId" | "userId" | "planId">;

/**
 * A moderator's Remove or Ban on some content, with or without a report: bans its diver (banRefusal first, and throws
 * its reason) or takes it down, then closes every open report on it. Returns the photos to delete.
 */
export function moderate(
  store: StoreData,
  content: ModeratedContent,
  action: "remove" | "ban",
  moderatorId: string,
  nowMs: number,
  moderatorEmails: string | null = null,
): StoredPhoto[] {
  const nowIso = new Date(nowMs).toISOString();
  if (action === "ban") {
    const refusal = banRefusal(store, content.userId, moderatorId, moderatorEmails);
    if (refusal) throw new Error(refusal);
    const removed = banDiver(store, content.userId!, nowMs) ?? [];
    resolveFlags(store, content, "banned", nowIso);
    return removed;
  }
  const removed = removeFlagged(store, content, nowIso);
  resolveFlags(store, content, "removed", nowIso);
  return removed;
}

/**
 * Hides a dive report a moderator judges malicious or made up, or shows it again: hidden, it stops teaching the
 * forecast and leaves verify, points and listings (countedReports), but the row stays. False when there is no such report.
 */
export function setReportHidden(store: StoreData, reportId: string, hidden: boolean, nowIso: string): boolean {
  const report = store.reports.find((item) => item.id === reportId);
  if (!report) return false;
  if (hidden) report.hiddenAt ??= nowIso;
  else delete report.hiddenAt;
  return true;
}

/** Hides every dive report a diver filed that is not hidden yet (one who sent made-up currents). Returns how many. */
export function hideReportsBy(store: StoreData, userId: string, nowIso: string): number {
  let count = 0;
  for (const report of store.reports) {
    if (report.userId !== userId || report.hiddenAt) continue;
    report.hiddenAt = nowIso;
    count += 1;
  }
  return count;
}

/** Closes every open report on the same content as `flag` with this resolution. */
export function resolveFlags(store: StoreData, flag: ModeratedContent, resolution: NonNullable<ContentFlag["resolution"]>, nowIso: string): void {
  for (const item of store.flags) {
    if (item.resolvedAt) continue;
    const sameContent = contentKey(item) === contentKey(flag);
    const sameDiver = resolution === "banned" && item.userId === flag.userId;
    if (sameContent || sameDiver) {
      item.resolvedAt = nowIso;
      item.resolution = resolution;
    }
  }
}

/**
 * Moderators: the signed-in divers whose email is in MODERATOR_EMAILS (comma-separated). Never the store-review
 * account (`reviewEmail`, lib/review-account.ts), whose code is written down in Play Console.
 */
export function isModeratorEmail(email: string, setting: string | null, reviewEmail: string | null = null): boolean {
  if (!setting) return false;
  if (reviewEmail && email.toLowerCase() === reviewEmail) return false;
  return setting
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
    .includes(email.toLowerCase());
}
