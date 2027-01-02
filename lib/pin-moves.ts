import { toMaldivesWall } from "./forecast";
import { requireTermsAccepted } from "./moderation";
import {
  metresBetween,
  moveDistanceRefusal,
  MOVES_PER_DAY,
  PENDING_MOVES_MAX,
  PIN_MOVE_MAX_KM,
  PIN_MOVE_MIN_M,
  PIN_NOTE_MAX,
  SAME_SPOT_M,
} from "./pin-move-limits";
import { cleanText } from "./site-details";
import type { LatLon, PinMove, Site, StoreData, User } from "./types";

export { metresBetween, moveDistanceRefusal, moveSummary } from "./pin-move-limits";

/**
 * "Wrong pin?": a signed-in diver who agreed to the content rules puts a site's pin where they say the site is, and a
 * moderator approves or rejects the move at /moderation, seeing both spots on a map. Approving moves a pin added in the
 * app at once (its type and model follow from the new spot, withCurrentPlace in lib/store.ts). A catalog pin is not
 * moved by the app: its depths, gap width, bearing and sample point are worked out from the position by scripts and
 * the forecast model is versioned, so an approved catalog move waits until `npm run pin-moves` writes it into
 * data/sites.json, and counts as done once the catalog pin stands where it asked. lib/pin-move-actions.ts runs these.
 */

export type MoveInput = { siteId: string; to: LatLon; note?: string };

function readCoordinate(value: unknown, limit: number, name: string): number {
  const number = typeof value === "string" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number) || Math.abs(number) > limit) throw new Error(`Give a ${name}.`);
  // Six decimals is ~0.1 m: more says nothing about where a reef is.
  return Math.round(number * 1e6) / 1e6;
}

/** Reads a move from a request: the site, the new spot and an optional note, held to its length. */
export function readMoveInput(input: unknown): MoveInput {
  const record = (input ?? {}) as Record<string, unknown>;
  const siteId = typeof record.siteId === "string" ? record.siteId.trim() : "";
  if (!siteId) throw new Error("Say which site.");
  const to = { lat: readCoordinate(record.lat, 90, "latitude"), lon: readCoordinate(record.lon, 180, "longitude") };
  const note = typeof record.note === "string" ? cleanText(record.note) : "";
  if (note.length > PIN_NOTE_MAX) throw new Error(`Keep the note to ${PIN_NOTE_MAX} characters.`);
  return { siteId, to, ...(note ? { note } : {}) };
}

function findUser(store: Pick<StoreData, "users">, userId: string): User | undefined {
  return store.users.find((user) => user.id === userId);
}

/** Where the site's pin is now: an app-added pin's own spot, or the catalog's. */
export function pinOf(site: Pick<Site, "lat" | "lon">): LatLon {
  return { lat: site.lat, lon: site.lon };
}

/** The diver added this pin in the app themselves: they move it with no review. */
export function ownPin(place: Pick<Site, "addedBy"> | null, userId: string | null | undefined): boolean {
  return place != null && userId != null && place.addedBy === userId;
}

export type MoveOutcome = { move: PinMove; created: boolean };

/**
 * Saves a diver's request to move a site's pin from `current` (where it is now) to `input.to`. A diver's own request
 * still waiting on the same site is changed in place rather than queued twice. The diver who added the pin moves it at
 * once, with no review and no limit (the owner's rule: only other divers' pins and the catalog's need a moderator), and
 * a moderator's request is approved at once (they would only approve it themselves). `place` is the store's record of
 * a pin added in the app, moved then; null for a catalog site. Throws the refusal in words.
 */
export function proposeMove(
  store: StoreData,
  userId: string,
  input: MoveInput,
  current: LatLon,
  place: Site | null,
  nowMs: number,
  { moderator = false }: { moderator?: boolean } = {},
): MoveOutcome {
  const user = findUser(store, userId);
  if (!user || user.bannedAt) throw new Error("This account cannot move pins.");
  requireTermsAccepted(store, userId);
  const refusal = moveDistanceRefusal(current, input.to);
  if (refusal) throw new Error(refusal);
  const mine = store.pinMoves.find((move) => move.siteId === input.siteId && move.userId === userId && move.status === "pending");
  const nowIso = new Date(nowMs).toISOString();
  const own = ownPin(place, userId);
  if (!mine && !moderator && !own) {
    const waiting = store.pinMoves.filter((move) => move.userId === userId && move.status === "pending").length;
    if (waiting >= PENDING_MOVES_MAX) throw new Error(`You have ${PENDING_MOVES_MAX} pin moves waiting for review. Try again once they are looked at.`);
    // Counted from the diver's own log, not the rows kept, so withdrawing one never gives the slot back.
    const since = nowMs - 24 * 60 * 60 * 1000;
    const today = (user.pinMoveProposals ?? []).filter((at) => Date.parse(at) > since);
    if (today.length >= MOVES_PER_DAY) throw new Error(`You can ask for ${MOVES_PER_DAY} pin moves a day. Try again tomorrow.`);
    user.pinMoveProposals = [...today, nowIso];
  }
  const move: PinMove = mine ?? { id: crypto.randomUUID(), siteId: input.siteId, userId, createdAt: nowIso, status: "pending", from: current, to: input.to };
  move.createdAt = nowIso;
  move.from = { ...current };
  move.to = { ...input.to };
  if (input.note) move.note = input.note;
  else delete move.note;
  if (!mine) store.pinMoves.push(move);
  if (moderator || own) approve(move, place, userId, nowIso);
  return { move, created: !mine };
}

function approve(move: PinMove, place: Site | null, reviewerId: string, nowIso: string, current?: LatLon | null): void {
  // Measured from where the pin stands when approved, so a catalog move approved after the pin moved since stays on the
  // list to apply (movesToApply compares the catalog pin with `from`) rather than reading as overtaken.
  if (current) move.from = { ...current };
  move.status = "approved";
  move.reviewedAt = nowIso;
  move.reviewerId = reviewerId;
  delete move.rejectReason;
  if (!place) return;
  // The pin added in the app moves now; its atoll, type and model follow from the new spot when the store is read.
  place.lat = move.to.lat;
  place.lon = move.to.lon;
  // Other divers' requests on the same pin were made from where it stood: they stay for the moderator, who then sees
  // that the pin moved since (pinMovedSince).
}

/** Why a moderator may not approve this move, or null when they may. */
export function approveMoveRefusal(store: Pick<StoreData, "users" | "sites">, move: PinMove): string | null {
  if (store.sites.some((site) => site.id === move.siteId && site.hidden)) return "That site was taken down.";
  const author = findUser(store, move.userId);
  if (!author) return "That diver is gone.";
  if (author.storeReview) return "The store-review account's requests are only for trying the form.";
  if (author.bannedAt) return "That diver is banned.";
  return null;
}

/** Approve refused because the diver changed the request after the moderator's page showed it. */
export const MOVE_CHANGED = "The diver changed this request since you opened it. Reload the page to see the new spot.";

/**
 * A moderator approves (a pin added in the app moves now; a catalog one waits for `npm run pin-moves`) or rejects
 * (with an optional reason the diver sees) a move that is waiting. `place`: the store's record of a pin added in the
 * app, null for a catalog site. `current`: where the pin stands now (approving measures the move from there). Throws
 * the refusal in words.
 */
export function reviewMove(
  store: StoreData,
  moveId: string,
  action: "approve" | "reject",
  moderatorId: string,
  place: Site | null,
  nowMs: number,
  reason?: string,
  shownAt?: string,
  current?: LatLon | null,
): PinMove {
  const move = store.pinMoves.find((item) => item.id === moveId);
  if (!move) throw new Error("That request is gone.");
  if (move.status !== "pending") throw new Error("That request was already looked at.");
  const nowIso = new Date(nowMs).toISOString();
  if (action === "approve") {
    if (shownAt != null && shownAt !== move.createdAt) throw new Error(MOVE_CHANGED);
    const refusal = approveMoveRefusal(store, move);
    if (refusal) throw new Error(refusal);
    const pinNow = current ?? (place ? pinOf(place) : null);
    // The pin may have moved since the diver asked: the move must still be one to make from where it stands now.
    const distance = pinNow ? metresBetween(pinNow, move.to) : null;
    if (distance != null && distance < PIN_MOVE_MIN_M) throw new Error("The pin already stands at this spot: reject this request.");
    if (distance != null && distance > PIN_MOVE_MAX_KM * 1000) {
      throw new Error(`The pin now stands over ${PIN_MOVE_MAX_KM} km from this spot: reject this request.`);
    }
    approve(move, place, moderatorId, nowIso, pinNow);
    return move;
  }
  const words = reason ? cleanText(reason) : "";
  if (words.length > PIN_NOTE_MAX) throw new Error(`Keep the reason to ${PIN_NOTE_MAX} characters.`);
  move.status = "rejected";
  move.reviewedAt = nowIso;
  move.reviewerId = moderatorId;
  if (words) move.rejectReason = words;
  return move;
}

/**
 * The Maldives day each diver's approved pin moves that earn points were approved: one per site, and at most `perDay`
 * sent on one day (not approved on one: a moderator may read many at once). A move approved by the one who asked (their
 * own added pin, or a moderator's own) earns nothing.
 */
export function countedMoves(moves: readonly PinMove[], perDay: number): Map<string, { day: string }[]> {
  const byUser = new Map<string, { day: string }[]>();
  const perUserDay = new Map<string, number>();
  const seen = new Set<string>();
  const ordered = moves
    .filter((move) => move.status === "approved" && move.reviewedAt && move.reviewerId !== move.userId)
    .sort((a, b) => a.reviewedAt!.localeCompare(b.reviewedAt!) || a.id.localeCompare(b.id));
  for (const move of ordered) {
    const day = toMaldivesWall(move.reviewedAt!).slice(0, 10);
    const siteKey = `${move.userId}|${move.siteId}`;
    const dayKey = `${move.userId}|${toMaldivesWall(move.createdAt).slice(0, 10)}`;
    const today = perUserDay.get(dayKey) ?? 0;
    if (seen.has(siteKey) || today >= perDay) continue;
    seen.add(siteKey);
    perUserDay.set(dayKey, today + 1);
    byUser.set(move.userId, [...(byUser.get(move.userId) ?? []), { day }]);
  }
  return byUser;
}

/** The diver takes back their own request while it is still waiting. False when there is no such request of theirs. */
export function withdrawMove(store: StoreData, userId: string, moveId: string): boolean {
  const index = store.pinMoves.findIndex((move) => move.id === moveId && move.userId === userId && move.status === "pending");
  if (index < 0) return false;
  store.pinMoves.splice(index, 1);
  return true;
}

/** The pin is no longer where the diver saw it when they asked (another move went through since). */
export function pinMovedSince(move: Pick<PinMove, "from">, current: LatLon): boolean {
  return metresBetween(move.from, current) > SAME_SPOT_M;
}

/**
 * An approved catalog move that data/sites.json does not have yet: the catalog pin still stands where it was when the
 * move was approved, and not already at the move's spot. One whose pin stands at its spot is done; one whose pin went
 * somewhere else since was overtaken by a later fix, and is not done again.
 */
export function waitsForCatalog(move: Pick<PinMove, "status" | "from" | "to">, pin: LatLon): boolean {
  return move.status === "approved" && !pinMovedSince(move, pin) && metresBetween(pin, move.to) > SAME_SPOT_M;
}

/**
 * Approved moves of catalog pins that data/sites.json does not have yet (`waitsForCatalog`), oldest first.
 * `catalogPin` gives a catalog site's pin, or null for a site not in it.
 */
export function movesToApply(moves: readonly PinMove[], catalogPin: (siteId: string) => LatLon | null): PinMove[] {
  return moves
    .filter((move) => {
      const pin = catalogPin(move.siteId);
      return pin != null && waitsForCatalog(move, pin);
    })
    .sort((a, b) => (a.reviewedAt ?? a.createdAt).localeCompare(b.reviewedAt ?? b.createdAt) || a.id.localeCompare(b.id));
}

/** The approved move that a catalog site's pin will make at the next update: another diver's later one overtakes it. */
export function nextCatalogMove(moves: readonly PinMove[], siteId: string, pin: LatLon): PinMove | null {
  const onSite = moves.filter((move) => move.siteId === siteId);
  return latestMoveBySite(movesToApply(onSite, () => pin)).get(siteId) ?? null;
}

/**
 * The move to write into the catalog for each site: the latest approved one, when several wait on the same pin.
 * Others on that site were approved before it and are overtaken by it.
 */
export function latestMoveBySite(moves: readonly PinMove[]): Map<string, PinMove> {
  const latest = new Map<string, PinMove>();
  for (const move of moves) latest.set(move.siteId, move);
  return latest;
}
