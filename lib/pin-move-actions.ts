"use server";

import { appUrl, currentSession, requireSession } from "./auth";
import { appSetting, runInBackground } from "./cloudflare";
import { sendNotice } from "./email";
import { hasAcceptedTerms } from "./moderation";
import { moderatorId } from "./moderator";
import { MOVE_ALREADY_LOOKED_AT } from "./pin-move-limits";
import {
  approveMoveRefusal,
  moveSummary,
  movesToApply,
  ownPin,
  pinMovedSince,
  pinOf,
  proposeMove,
  readMoveInput,
  reviewMove,
  nextCatalogMove,
  withdrawMove,
} from "./pin-moves";
import { ready } from "./ready";
import { addedPinRecord, catalogSite, findSite, listMergedSites, mutateStore, readStore } from "./store";
import type { LatLon, PinMove, StoreData } from "./types";

/**
 * "Wrong pin?" (lib/pin-moves.ts): the site page's card and map, the moderators' queue at /moderation, and the list of
 * approved catalog moves still to write into data/sites.json. Every write returns its refusal as a value.
 */

export type MyPinMove = {
  id: string;
  status: PinMove["status"];
  to: LatLon;
  note: string | null;
  rejectReason: string | null;
  /** Approved, on a catalog site whose pin has not moved there yet: it moves with the next catalog update. */
  waitingForCatalog: boolean;
  /** ISO UTC: when it was asked for, or looked at. */
  at: string;
};

export type PinMoveView = {
  siteId: string;
  /** Where the pin is now. */
  pin: LatLon;
  /** A catalog site: an approved move waits for the next catalog update rather than moving the pin at once. */
  catalog: boolean;
  signedIn: boolean;
  /** Signed in, not banned, and agreed to the content rules: the form can be sent. */
  canAsk: boolean;
  /** Signed in but has not agreed to the content rules yet. */
  needsTerms: boolean;
  /** A moderator's move is approved at once. */
  moderator: boolean;
  /** The viewer added this pin: their move needs no review and moves it at once. */
  own: boolean;
  /** Their request waiting for review, or the last one looked at (shown for 30 days). */
  mine: MyPinMove | null;
};

const MY_MOVE_SHOWN_DAYS = 30;

function pinMoveView(store: StoreData, siteId: string, pin: LatLon, viewerId: string | null, moderator: boolean): PinMoveView {
  const viewer = viewerId ? store.users.find((user) => user.id === viewerId) : undefined;
  const catalog = catalogSite(siteId);
  const since = Date.now() - MY_MOVE_SHOWN_DAYS * 24 * 60 * 60 * 1000;
  const own = viewerId
    ? store.pinMoves
        .filter((move) => move.siteId === siteId && move.userId === viewerId)
        .filter((move) => move.status === "pending" || Date.parse(move.reviewedAt ?? move.createdAt) > since)
        .sort((a, b) => (b.reviewedAt ?? b.createdAt).localeCompare(a.reviewedAt ?? a.createdAt))
    : [];
  const latest = own.find((move) => move.status === "pending") ?? own[0] ?? null;
  return {
    siteId,
    pin,
    catalog: catalog != null,
    signedIn: viewer != null,
    canAsk: Boolean(viewer && !viewer.bannedAt && hasAcceptedTerms(viewer)),
    needsTerms: Boolean(viewer && !hasAcceptedTerms(viewer)),
    moderator,
    own: ownPin(addedPinRecord(store, siteId), viewerId),
    mine: latest
      ? {
          id: latest.id,
          status: latest.status,
          to: latest.to,
          note: latest.note ?? null,
          rejectReason: latest.rejectReason ?? null,
          waitingForCatalog: catalog != null && nextCatalogMove(store.pinMoves, siteId, pinOf(catalog))?.id === latest.id,
          at: latest.reviewedAt ?? latest.createdAt,
        }
      : null,
  };
}

/** Where the site's pin is, and the signed-in diver's own request to move it. Null for an unknown site. */
export async function getPinMove(siteId: string): Promise<PinMoveView | null> {
  await ready();
  const site = typeof siteId === "string" ? findSite(siteId) : null;
  if (!site) return null;
  const session = await currentSession();
  const moderator = session ? (await moderatorId()) != null : false;
  return pinMoveView(readStore(), site.id, pinOf(site), session?.userId ?? null, moderator);
}

export type PinMoveResult = { ok: boolean; error: string | null; view: PinMoveView | null; moved: boolean };

function failed(caught: unknown, fallback: string): PinMoveResult {
  return { ok: false, error: caught instanceof Error && caught.message ? caught.message : fallback, view: null, moved: false };
}

/**
 * Asks to move a site's pin: `{ siteId, lat, lon, note? }`. Asking again while it waits changes that request. A
 * moderator's request is approved at once. Moderators get an email for each new one.
 */
export async function askPinMove(input: unknown): Promise<PinMoveResult> {
  await ready();
  try {
    const session = await requireSession();
    const move = readMoveInput(input);
    const site = findSite(move.siteId);
    if (!site) return failed(null, "That site is gone.");
    const moderator = (await moderatorId()) === session.userId;
    const own = ownPin(addedPinRecord(readStore(), site.id), session.userId);
    // The pin's spot is read inside the change, so a retry on a conflict (D1) measures from where it stands then.
    const outcome = await mutateStore((store) => {
      const place = addedPinRecord(store, site.id);
      return proposeMove(store, session.userId, move, place ? pinOf(place) : pinOf(site), place, Date.now(), { moderator });
    });
    const reviewer = readStore().users.find((user) => user.id === session.userId)?.storeReview;
    if (outcome.created && !moderator && !own && !reviewer) {
      runInBackground(notifyModerators(site.name, outcome.move).catch((error) => console.error("Moderator email failed", error)));
    }
    const moved = outcome.move.status === "approved" && !catalogSite(site.id);
    const pin = moved ? outcome.move.to : pinOf(site);
    return { ok: true, error: null, view: pinMoveView(readStore(), site.id, pin, session.userId, moderator), moved };
  } catch (caught) {
    return failed(caught, "Could not send your request.");
  }
}

async function notifyModerators(siteName: string, move: PinMove): Promise<void> {
  const to = (appSetting("MODERATOR_EMAILS") ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (to.length === 0) return;
  const base = (await appUrl()) ?? "https://50bar.app";
  const text = [
    `A diver says the pin of ${siteName} is wrong and should move ${moveSummary(move.from, move.to)}.`,
    move.note ? `Their note: ${move.note}` : null,
    "",
    `Review it at ${base}/moderation#pin-moves`,
  ]
    .filter((line) => line !== null)
    .join("\n");
  for (const address of to) await sendNotice(address, `50Bar pin move: ${siteName}`, text);
}

/** The diver takes back their own request while it waits for review. */
export async function withdrawPinMove(moveId: unknown): Promise<PinMoveResult> {
  await ready();
  try {
    const session = await requireSession();
    if (typeof moveId !== "string" || !moveId) return failed(null, "Unknown request.");
    const move = readStore().pinMoves.find((item) => item.id === moveId);
    if (!move || move.userId !== session.userId) return failed(null, "Unknown request.");
    if (move.status !== "pending") return failed(null, MOVE_ALREADY_LOOKED_AT);
    const done = await mutateStore((store) => withdrawMove(store, session.userId, moveId));
    if (!done) return failed(null, MOVE_ALREADY_LOOKED_AT);
    const site = findSite(move.siteId);
    if (!site) return failed(null, "That site is gone.");
    const moderator = (await moderatorId()) != null;
    return { ok: true, error: null, view: pinMoveView(readStore(), site.id, pinOf(site), session.userId, moderator), moved: false };
  } catch (caught) {
    return failed(caught, "Could not withdraw that.");
  }
}

export type PendingMoveView = {
  id: string;
  site: { id: string; name: string; catalog: boolean };
  diver: { userId: string; nickname: string; storeReview: boolean } | null;
  note: string | null;
  createdAt: string;
  /** Where the pin was when the diver asked. */
  from: LatLon;
  /** Where the diver says the site is. */
  to: LatLon;
  /** Where the pin is now (it differs from `from` when another move went through since). */
  current: LatLon;
  movedSince: boolean;
  /** "350 m north-east", from the pin now. */
  summary: string;
  /** Why Approve is not offered (approveMoveRefusal), or null. */
  cannotApprove: string | null;
};

/** Moves waiting for review, oldest first, for /moderation. Null for anyone but a moderator. */
export async function listPendingMoves(): Promise<PendingMoveView[] | null> {
  await ready();
  if (!(await moderatorId())) return null;
  const store = readStore();
  const sites = new Map(listMergedSites().map((site) => [site.id, site]));
  return store.pinMoves
    .filter((move) => move.status === "pending")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((move) => {
      const site = sites.get(move.siteId);
      const current = site ? pinOf(site) : move.from;
      const user = store.users.find((item) => item.id === move.userId);
      return {
        id: move.id,
        site: { id: move.siteId, name: site?.name ?? move.siteId, catalog: catalogSite(move.siteId) != null },
        diver: user ? { userId: user.id, nickname: user.nickname, storeReview: Boolean(user.storeReview) } : null,
        note: move.note ?? null,
        createdAt: move.createdAt,
        from: move.from,
        to: move.to,
        current,
        movedSince: pinMovedSince(move, current),
        summary: moveSummary(current, move.to),
        cannotApprove: site ? approveMoveRefusal(store, move) : "That site is gone.",
      };
    });
}

export type MoveToApplyView = {
  id: string;
  site: { id: string; name: string };
  from: LatLon;
  to: LatLon;
  summary: string;
  /** ISO UTC, when it was approved. */
  approvedAt: string;
};

/**
 * Approved moves of catalog pins that data/sites.json does not have yet, oldest first: `npm run pin-moves` writes them
 * in. Null for anyone but a moderator.
 */
export async function listMovesToApply(): Promise<MoveToApplyView[] | null> {
  await ready();
  if (!(await moderatorId())) return null;
  const store = readStore();
  return movesToApply(store.pinMoves, (siteId) => {
    const site = catalogSite(siteId);
    return site ? pinOf(site) : null;
  }).map((move) => ({
    id: move.id,
    site: { id: move.siteId, name: catalogSite(move.siteId)?.name ?? move.siteId },
    from: move.from,
    to: move.to,
    summary: moveSummary(move.from, move.to),
    approvedAt: move.reviewedAt ?? move.createdAt,
  }));
}

export type MoveReviewResult = { ok: boolean; error: string | null };

/**
 * A moderator approves or rejects a move waiting for review; a rejection can carry a reason for the diver. Approve
 * takes `shownAt`, the request's `createdAt` as the moderator's page showed it, and is refused when the diver changed
 * it since.
 */
export async function reviewPinMove(moveId: unknown, action: unknown, reason?: unknown, shownAt?: unknown): Promise<MoveReviewResult> {
  await ready();
  try {
    const moderator = await moderatorId();
    if (!moderator) return { ok: false, error: "Only moderators can do that." };
    if (typeof moveId !== "string" || !moveId) return { ok: false, error: "Unknown request." };
    if (action !== "approve" && action !== "reject") return { ok: false, error: "Unknown action." };
    if (action === "approve" && (typeof shownAt !== "string" || !shownAt)) return { ok: false, error: "Reload the page and try again." };
    await mutateStore((store) => {
      const siteId = store.pinMoves.find((move) => move.id === moveId)?.siteId;
      const site = siteId ? findSite(siteId) : null;
      if (action === "approve" && siteId && !site) throw new Error("That site is gone.");
      const place = siteId ? addedPinRecord(store, siteId) : null;
      return reviewMove(
        store,
        moveId,
        action,
        moderator,
        place,
        Date.now(),
        typeof reason === "string" ? reason : undefined,
        typeof shownAt === "string" ? shownAt : undefined,
        place ? pinOf(place) : site ? pinOf(site) : null,
      );
    });
    return { ok: true, error: null };
  } catch (caught) {
    return { ok: false, error: caught instanceof Error && caught.message ? caught.message : "Could not do that." };
  }
}

