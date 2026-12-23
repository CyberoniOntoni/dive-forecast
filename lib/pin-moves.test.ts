import { describe, expect, it } from "vitest";
import { deleteAccountRecords } from "./accounts";
import { recentActivity } from "./activity";
import { banDiver, moderate } from "./moderation";
import { MOVES_PER_DAY, PENDING_MOVES_MAX, moveSummary } from "./pin-move-limits";
import {
  approveMoveRefusal,
  latestMoveBySite,
  MOVE_CHANGED,
  movesToApply,
  nextCatalogMove,
  pinMovedSince,
  proposeMove,
  readMoveInput,
  reviewMove,
  withdrawMove,
} from "./pin-moves";
import type { PinMove, Site, StoreData, User } from "./types";

const T0 = Date.parse("2026-12-21T04:00:00Z");
const PIN = { lat: 4.0, lon: 73.0 };
/** About 330 m north-east of PIN. */
const SPOT = { lat: 4.0021, lon: 73.0021 };

function user(id: string, extra: Partial<User> = {}): User {
  return { id, email: `${id}@example.com`, nickname: id.toUpperCase(), createdAt: "", acceptedTermsAt: "2026-11-01T00:00:00Z", ...extra };
}

function added(): Site {
  return { id: "my-pin", name: "My Pin", atollId: "x", lat: PIN.lat, lon: PIN.lon, sourceUrl: "user", addedBy: "ann" };
}

function store(): StoreData {
  return {
    reports: [],
    ratings: [],
    sites: [added()],
    users: [user("ann"), user("bob"), user("mod"), user("new", { acceptedTermsAt: undefined }), user("rev", { storeReview: true })],
    logins: [],
    plans: [],
    flags: [],
    siteEdits: [],
    pinMoves: [],
  };
}

const input = (to = SPOT, note?: string, siteId = "kandu") => readMoveInput({ siteId, lat: to.lat, lon: to.lon, note });

describe("reading a pin move", () => {
  it("takes numbers or numeric strings, rounds to six decimals and cleans the note", () => {
    expect(readMoveInput({ siteId: " kandu ", lat: "4.00210000009", lon: 73.0021, note: "  GPS from the boat \n" })).toEqual({
      siteId: "kandu",
      to: { lat: 4.0021, lon: 73.0021 },
      note: "GPS from the boat",
    });
  });

  it("refuses a missing site, a coordinate off the globe or not a number, and a long note", () => {
    expect(() => readMoveInput({ lat: 4, lon: 73 })).toThrow("Say which site.");
    expect(() => readMoveInput({ siteId: "a", lat: 91, lon: 73 })).toThrow("latitude");
    expect(() => readMoveInput({ siteId: "a", lat: 4, lon: "east" })).toThrow("longitude");
    expect(() => readMoveInput({ siteId: "a", lat: Number.NaN, lon: 73 })).toThrow("latitude");
    expect(() => readMoveInput({ siteId: "a", lat: 4, lon: 73, note: "x".repeat(301) })).toThrow("300 characters");
  });
});

describe("asking to move a pin", () => {
  it("queues a catalog move from where the pin is, without moving anything", () => {
    const data = store();
    const { move, created } = proposeMove(data, "ann", input(SPOT, "Dived it"), PIN, null, T0);
    expect(created).toBe(true);
    expect(move).toMatchObject({ status: "pending", from: PIN, to: SPOT, note: "Dived it", userId: "ann", siteId: "kandu" });
    expect(data.pinMoves).toHaveLength(1);
    expect(moveSummary(move.from, move.to)).toBe("330 m north-east");
  });

  it("refuses the same spot, a spot over 10 km off, no content rules, a ban or an unknown diver", () => {
    const data = store();
    expect(() => proposeMove(data, "ann", input({ lat: 4.00005, lon: 73 }), PIN, null, T0)).toThrow("where the pin is already");
    expect(() => proposeMove(data, "ann", input({ lat: 4.1, lon: 73 }), PIN, null, T0)).toThrow("new site");
    expect(() => proposeMove(data, "new", input(), PIN, null, T0)).toThrow("content rules");
    data.users[1].bannedAt = "2026-12-01T00:00:00Z";
    expect(() => proposeMove(data, "bob", input(), PIN, null, T0)).toThrow("cannot move pins");
    expect(() => proposeMove(data, "ghost", input(), PIN, null, T0)).toThrow("cannot move pins");
    expect(data.pinMoves).toHaveLength(0);
  });

  it("changes the diver's waiting request in place, taking no new slot", () => {
    const data = store();
    const first = proposeMove(data, "ann", input(SPOT, "first"), PIN, null, T0).move;
    const other = { lat: 4.003, lon: 73.001 };
    const second = proposeMove(data, "ann", input(other), PIN, null, T0 + 60_000);
    expect(second.created).toBe(false);
    expect(second.move.id).toBe(first.id);
    expect(second.move.to).toEqual(other);
    expect(second.move.note).toBeUndefined();
    expect(second.move.createdAt).toBe(new Date(T0 + 60_000).toISOString());
    expect(data.pinMoves).toHaveLength(1);
    expect(data.users[0].pinMoveProposals).toHaveLength(1);
  });

  it("holds a diver to the waiting and daily limits, and withdrawing gives no slot back", () => {
    const data = store();
    for (let index = 0; index < PENDING_MOVES_MAX; index += 1) proposeMove(data, "ann", input(SPOT, undefined, `s${index}`), PIN, null, T0);
    expect(() => proposeMove(data, "ann", input(SPOT, undefined, "one-more"), PIN, null, T0)).toThrow("waiting for review");
    const firstId = data.pinMoves[0].id;
    expect(withdrawMove(data, "ann", firstId)).toBe(true);
    expect(MOVES_PER_DAY).toBe(PENDING_MOVES_MAX);
    expect(() => proposeMove(data, "ann", input(SPOT, undefined, "one-more"), PIN, null, T0)).toThrow("a day");
    // A day later the log has room again.
    expect(proposeMove(data, "ann", input(SPOT, undefined, "one-more"), PIN, null, T0 + 25 * 3600_000).created).toBe(true);
  });

  it("moves the adder's own pin at once, with no review and no limit, and queues another diver's", () => {
    const data = store();
    const place = data.sites[0];
    for (let index = 0; index < MOVES_PER_DAY + 2; index += 1) {
      const spot = { lat: Math.round((SPOT.lat + index * 0.0005) * 1e6) / 1e6, lon: SPOT.lon };
      const { move } = proposeMove(data, "ann", input(spot, undefined, "my-pin"), { lat: place.lat, lon: place.lon }, place, T0);
      expect(move).toMatchObject({ status: "approved", reviewerId: "ann" });
      expect(place).toMatchObject(spot);
    }
    expect(data.users[0].pinMoveProposals).toBeUndefined();
    const bob = proposeMove(data, "bob", input(PIN, undefined, "my-pin"), { lat: place.lat, lon: place.lon }, place, T0);
    expect(bob.move.status).toBe("pending");
    expect(place.lat).not.toBe(PIN.lat);
  });

  it("moves an app-added pin at once for a moderator, and only approves a catalog one", () => {
    const data = store();
    const place = data.sites[0];
    const own = proposeMove(data, "mod", input(SPOT, undefined, "my-pin"), PIN, place, T0, { moderator: true });
    expect(own.move).toMatchObject({ status: "approved", reviewerId: "mod" });
    expect(place).toMatchObject({ lat: SPOT.lat, lon: SPOT.lon });
    const catalog = proposeMove(data, "mod", input(), PIN, null, T0, { moderator: true });
    expect(catalog.move.status).toBe("approved");
    expect(data.users[2].pinMoveProposals).toBeUndefined();
  });
});

describe("reviewing a pin move", () => {
  it("approves an app-added pin's move by moving it, and refuses a request changed since the page showed it", () => {
    const data = store();
    const place = data.sites[0];
    const { move } = proposeMove(data, "bob", input(SPOT, undefined, "my-pin"), PIN, place, T0);
    expect(place.lat).toBe(PIN.lat);
    expect(() => reviewMove(data, move.id, "approve", "mod", place, T0, undefined, "2026-01-01T00:00:00Z")).toThrow(MOVE_CHANGED);
    reviewMove(data, move.id, "approve", "mod", place, T0 + 1000, undefined, move.createdAt);
    expect(move).toMatchObject({ status: "approved", reviewerId: "mod" });
    expect(place).toMatchObject({ lat: SPOT.lat, lon: SPOT.lon });
    expect(() => reviewMove(data, move.id, "reject", "mod", place, T0)).toThrow("already looked at");
  });

  it("rejects with the reason the diver sees, leaving the pin", () => {
    const data = store();
    const place = data.sites[0];
    const { move } = proposeMove(data, "bob", input(SPOT, undefined, "my-pin"), PIN, place, T0);
    reviewMove(data, move.id, "reject", "mod", place, T0, "  That is the next reef. ");
    expect(move).toMatchObject({ status: "rejected", rejectReason: "That is the next reef." });
    expect(place.lat).toBe(PIN.lat);
    expect(withdrawMove(data, "bob", move.id)).toBe(false);
  });

  it("never approves the store-review account's, a banned diver's, a gone diver's or one on a taken-down site", () => {
    const data = store();
    const move = (userId: string, siteId = "kandu"): PinMove => ({ id: userId, siteId, userId, createdAt: "", status: "pending", from: PIN, to: SPOT });
    expect(approveMoveRefusal(data, move("ann"))).toBeNull();
    expect(approveMoveRefusal(data, move("rev"))).toContain("store-review");
    expect(approveMoveRefusal(data, move("ghost"))).toBe("That diver is gone.");
    data.users[1].bannedAt = "x";
    expect(approveMoveRefusal(data, move("bob"))).toBe("That diver is banned.");
    data.sites[0].hidden = true;
    expect(approveMoveRefusal(data, move("ann", "my-pin"))).toBe("That site was taken down.");
  });
});

describe("catalog moves still to apply", () => {
  const approved = (id: string, siteId: string, from = PIN, to = SPOT, reviewedAt = "2026-12-21T05:00:00Z"): PinMove => ({
    id,
    siteId,
    userId: "ann",
    createdAt: "2026-12-21T04:00:00Z",
    status: "approved",
    from,
    to,
    reviewedAt,
  });

  it("lists approved moves whose catalog pin still stands where the diver saw it, oldest first", () => {
    const pins: Record<string, { lat: number; lon: number }> = { a: PIN, b: PIN, done: SPOT, moved: { lat: 4.01, lon: 73 } };
    const moves = [
      approved("late", "a", PIN, SPOT, "2026-12-22T00:00:00Z"),
      approved("early", "b"),
      approved("applied", "done"),
      approved("overtaken", "moved"),
      approved("app-pin", "not-in-catalog"),
      { ...approved("waiting", "a"), status: "pending" as const },
    ];
    const waiting = movesToApply(moves, (siteId) => pins[siteId] ?? null);
    expect(waiting.map((move) => move.id)).toEqual(["early", "late"]);
    expect(pinMovedSince({ from: PIN }, { lat: 4.00003, lon: 73 })).toBe(false);
  });

  it("keeps a catalog move approved after the pin moved since on the list, measured from the pin then", () => {
    const data = store();
    const first = proposeMove(data, "ann", input(SPOT), PIN, null, T0).move;
    const second = proposeMove(data, "bob", input({ lat: 4.003, lon: 73.003 }), PIN, null, T0).move;
    reviewMove(data, first.id, "approve", "mod", null, T0, undefined, first.createdAt, PIN);
    // The catalog update wrote the first move; the second is approved over it.
    reviewMove(data, second.id, "approve", "mod", null, T0, undefined, second.createdAt, SPOT);
    expect(second.from).toEqual(SPOT);
    expect(movesToApply(data.pinMoves, () => SPOT).map((move) => move.id)).toEqual([second.id]);
  });

  it("refuses to approve a move the pin no longer needs, and drops one whose pin already stands at its spot", () => {
    const data = store();
    const near = { lat: SPOT.lat + 0.00002, lon: SPOT.lon };
    const first = proposeMove(data, "ann", input(SPOT), PIN, null, T0).move;
    const second = proposeMove(data, "bob", input(near), PIN, null, T0).move;
    reviewMove(data, first.id, "approve", "mod", null, T0, undefined, first.createdAt, PIN);
    // The catalog now has the first move: the second asks for (almost) where the pin already is.
    expect(() => reviewMove(data, second.id, "approve", "mod", null, T0, undefined, second.createdAt, SPOT)).toThrow(
      /already stands/,
    );
    expect(() => reviewMove(data, second.id, "approve", "mod", null, T0, undefined, second.createdAt, { lat: 4.2, lon: 73 })).toThrow(
      /over 10 km/,
    );
    expect(movesToApply(data.pinMoves, () => SPOT)).toEqual([]);
    expect(movesToApply(data.pinMoves, () => PIN).map((move) => move.id)).toEqual([first.id]);
  });

  it("writes the latest approved move when two wait on the same pin", () => {
    const first = approved("first", "a", PIN, SPOT, "2026-12-21T05:00:00Z");
    const second = approved("second", "a", PIN, { lat: 4.003, lon: 73.003 }, "2026-12-21T06:00:00Z");
    expect(latestMoveBySite([first, second]).get("a")).toBe(second);
    // What a diver is told waits is the move the update will make, not one overtaken by a later approval.
    expect(nextCatalogMove([second, first], "a", PIN)).toBe(second);
    expect(nextCatalogMove([first, second], "a", second.to)).toBeNull();
  });
});

describe("pin moves and the rest of moderation", () => {
  it("a ban rejects the diver's waiting moves", () => {
    const data = store();
    const { move } = proposeMove(data, "bob", input(), PIN, null, T0);
    banDiver(data, "bob", T0);
    expect(move).toMatchObject({ status: "rejected", rejectReason: "Account suspended." });
  });

  it("taking a site down rejects the moves waiting on it", () => {
    const data = store();
    const { move } = proposeMove(data, "bob", input(SPOT, undefined, "my-pin"), PIN, data.sites[0], T0);
    moderate(data, { kind: "site", siteId: "my-pin", userId: "ann" }, "remove", "mod", T0);
    expect(move.status).toBe("rejected");
  });

  it("deleting an account drops its waiting and rejected moves and keeps approved ones under no name", () => {
    const data = store();
    const waiting = proposeMove(data, "bob", input(SPOT, "note", "a"), PIN, null, T0).move;
    const rejected = proposeMove(data, "bob", input(SPOT, undefined, "b"), PIN, null, T0).move;
    reviewMove(data, rejected.id, "reject", "mod", null, T0);
    const kept = proposeMove(data, "bob", input(SPOT, "how I know", "c"), PIN, null, T0).move;
    reviewMove(data, kept.id, "approve", "mod", null, T0, undefined, kept.createdAt);
    deleteAccountRecords(data, "bob");
    expect(data.pinMoves.map((move) => move.id)).toEqual([kept.id]);
    expect(data.pinMoves.some((move) => move.id === waiting.id)).toBe(false);
    expect(kept.userId).toMatch(/^deleted-/);
    expect(kept.note).toBeUndefined();
  });

  it("shows pin moves in the moderators' activity feed among site edits", () => {
    const data = store();
    proposeMove(data, "ann", input(SPOT, "GPS"), PIN, null, T0);
    const items = recentActivity(data, () => ({ name: "Kandu", hidden: false }), T0 + 1000, { kinds: ["edit"], moderatorId: "mod" });
    expect(items.map((item) => item.summary)).toContain("Pin move 330 m north-east (waiting for review)");
  });
});
