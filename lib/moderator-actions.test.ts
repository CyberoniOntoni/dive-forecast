import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authSecret, SESSION_COOKIE } from "./auth";
import { askPinMove, getPinMove, listMovesToApply, listPendingMoves, reviewPinMove } from "./pin-move-actions";
import { MOVE_CHANGED } from "./pin-moves";
import { signSession } from "./session-token";
import { EDIT_CHANGED } from "./site-wiki";
import { catalogSite, findSite, mutateStore, readStore, setStorePath } from "./store";
import { diffWords } from "./text-diff";
import type { User } from "./types";
import { getSiteWiki, listPendingEdits, proposeSiteEdit, reviewSiteEdit, revertSiteEdit } from "./wiki-actions";

// What a moderator does at /moderation with divers' text edits and pin moves, through the server actions the page calls.

const DATA_DIR = path.join(process.cwd(), "data");
const SITE = "banana-reef";
const ONLY_MODERATORS = { ok: false, error: "Only moderators can do that." };

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
    delete: (name: string) => jar.delete(name),
  }),
  headers: async () => new Headers(),
}));

let testFile = "";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-20T04:00:00Z") });
  vi.stubEnv("MODERATOR_EMAILS", "mod@example.com, banned-mod@example.com");
  // The emails that tell moderators of a new request go nowhere.
  vi.stubEnv("MAILGUN_API_KEY", "key-test");
  vi.stubEnv("MAILGUN_DOMAIN", "mg.example.com");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  testFile = `.store-test-${crypto.randomUUID()}.json`;
  setStorePath(testFile);
  jar.clear();
  const user = (id: string, extra: Partial<User> = {}): User => ({
    id,
    email: `${id}@example.com`,
    nickname: id,
    createdAt: "2026-09-01T00:00:00Z",
    acceptedTermsAt: "2026-09-01T00:00:00Z",
    ...extra,
  });
  await mutateStore((store) => {
    store.users.push(user("ann"), user("bob"), user("mod"), user("banned-mod", { bannedAt: "2026-12-01T00:00:00Z" }));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const name of fs.readdirSync(DATA_DIR)) {
    // Only this process's temp files: another test file's worker may be mid-write to its own.
    if (name === testFile || (name.startsWith(`.store.${process.pid}.`) && name.endsWith(".tmp"))) {
      fs.rmSync(path.join(DATA_DIR, name), { force: true });
    }
  }
  setStorePath("store.json");
});

async function as(userId: string | null) {
  jar.clear();
  if (userId) jar.set(SESSION_COOKIE, await signSession({ userId, nickname: userId, issuedAt: Date.now() }, authSecret()!));
}

/** Runs the check as each visitor who is not a moderator: signed out, a diver, and a moderator who was banned. */
async function asOthers(check: () => Promise<void>) {
  for (const visitor of [null, "bob", "banned-mod"]) {
    await as(visitor);
    await check();
  }
}

async function propose(userId: string, description: string): Promise<string> {
  await as(userId);
  vi.setSystemTime(Date.now() + 60_000);
  const result = await proposeSiteEdit({ siteId: SITE, texts: { description }, based: {} });
  expect(result).toMatchObject({ ok: true, live: false });
  return result.wiki!.mine!.id;
}

const shownText = async () => (await getSiteWiki(SITE))!.texts.description;
const editRow = (id: string) => readStore().siteEdits.find((edit) => edit.id === id)!;
const moveRow = (id: string) => readStore().pinMoves.find((move) => move.id === id)!;

describe("listPendingEdits", () => {
  it("lists waiting edits oldest first, each against the text shown now, to a moderator alone", async () => {
    const first = await propose("ann", "A thila off the airport.");
    const second = await propose("bob", "Bannerfish all year.");
    await as("mod");
    const before = await shownText();
    const listed = (await listPendingEdits())!;
    expect(listed.map((edit) => edit.id)).toEqual([first, second]);
    expect(listed[0]).toMatchObject({
      site: { id: SITE, name: catalogSite(SITE)!.name },
      diver: { userId: "ann", nickname: "ann", storeReview: false },
      changes: [{ field: "description", diff: diffWords(before, "A thila off the airport."), cleared: false }],
      cannotApprove: null,
    });
    await asOthers(async () => expect(await listPendingEdits()).toBeNull());
  });
});

describe("reviewSiteEdit", () => {
  it("puts an approved edit on the site and takes it off the list", async () => {
    const id = await propose("ann", "A thila off the airport.");
    await as("mod");
    expect(await shownText()).not.toBe("A thila off the airport.");
    expect(await reviewSiteEdit(id, "approve", undefined, editRow(id).createdAt)).toEqual({ ok: true, error: null });
    expect(await shownText()).toBe("A thila off the airport.");
    expect(editRow(id)).toMatchObject({ status: "approved", reviewerId: "mod" });
    expect(await listPendingEdits()).toEqual([]);
    expect(await reviewSiteEdit(id, "reject")).toMatchObject({ ok: false });
  });

  it("rejects with the reason its diver sees, leaving the text", async () => {
    const id = await propose("ann", "Nonsense.");
    await as("mod");
    const before = await shownText();
    expect(await reviewSiteEdit(id, "reject", "Not about this site.")).toEqual({ ok: true, error: null });
    expect(await shownText()).toBe(before);
    await as("ann");
    expect((await getSiteWiki(SITE))!.mine).toMatchObject({ id, status: "rejected", rejectReason: "Not about this site." });
  });

  it("refuses anyone but a moderator, and changes nothing", async () => {
    const id = await propose("ann", "A thila off the airport.");
    await asOthers(async () => {
      expect(await reviewSiteEdit(id, "approve", undefined, editRow(id).createdAt)).toEqual(ONLY_MODERATORS);
      expect(await reviewSiteEdit(id, "reject")).toEqual(ONLY_MODERATORS);
    });
    expect(editRow(id).status).toBe("pending");
  });

  it("approves only the text the page showed, and refuses an unknown edit or action", async () => {
    const id = await propose("ann", "First words.");
    const shownAt = editRow(id).createdAt;
    await propose("ann", "Swapped in later.");
    await as("mod");
    expect(await reviewSiteEdit(id, "approve", undefined, shownAt)).toEqual({ ok: false, error: EDIT_CHANGED });
    expect(await reviewSiteEdit(id, "approve")).toEqual({ ok: false, error: "Reload the page and try again." });
    expect(await reviewSiteEdit(id, "publish", undefined, shownAt)).toEqual({ ok: false, error: "Unknown action." });
    expect(await reviewSiteEdit(null, "reject")).toEqual({ ok: false, error: "Unknown edit." });
    expect(await reviewSiteEdit("no-such-edit", "reject")).toEqual({ ok: false, error: "That edit is gone." });
    expect(editRow(id).status).toBe("pending");
  });
});

describe("revertSiteEdit", () => {
  it("takes back the live edit, showing the text before it, for a moderator alone", async () => {
    const original = await shownText();
    const id = await propose("ann", "Vandalism.");
    await as("mod");
    expect(await reviewSiteEdit(id, "approve", undefined, editRow(id).createdAt)).toMatchObject({ ok: true });
    await asOthers(async () => expect(await revertSiteEdit(id)).toEqual(ONLY_MODERATORS));
    expect(await shownText()).toBe("Vandalism.");

    await as("mod");
    expect(await revertSiteEdit(id)).toEqual({ ok: true, error: null });
    expect(await shownText()).toBe(original);
    expect(await revertSiteEdit(id)).toEqual({ ok: false, error: "That revision is not live." });
    expect(await revertSiteEdit(undefined)).toEqual({ ok: false, error: "Unknown edit." });
  });
});

/** A spot about 330 m north-east of the site's pin. */
function spotNear(siteId: string) {
  const pin = findSite(siteId)!;
  return { lat: Math.round((pin.lat + 0.002) * 1e6) / 1e6, lon: Math.round((pin.lon + 0.0022) * 1e6) / 1e6 };
}

async function ask(userId: string, siteId: string, to = spotNear(siteId)): Promise<string> {
  await as(userId);
  vi.setSystemTime(Date.now() + 60_000);
  const result = await askPinMove({ siteId, ...to });
  expect(result).toMatchObject({ ok: true, moved: false });
  return result.view!.mine!.id;
}

/** A pin Bob added in the app. */
async function addedPin(): Promise<string> {
  const near = catalogSite(SITE)!;
  await mutateStore((store) => {
    store.sites.push({ id: "bobs-pin", name: "Bob's Pin", atollId: near.atollId, lat: near.lat + 0.01, lon: near.lon, sourceUrl: "user", addedBy: "bob" });
  });
  return "bobs-pin";
}

describe("listPendingMoves", () => {
  it("lists waiting moves oldest first, with how far each goes, to a moderator alone", async () => {
    const pinId = await addedPin();
    const first = await ask("ann", SITE);
    const second = await ask("ann", pinId);
    await as("mod");
    const listed = (await listPendingMoves())!;
    expect(listed.map((move) => move.id)).toEqual([first, second]);
    const pin = { lat: catalogSite(SITE)!.lat, lon: catalogSite(SITE)!.lon };
    expect(listed[0]).toMatchObject({
      site: { id: SITE, name: catalogSite(SITE)!.name, catalog: true },
      diver: { userId: "ann", nickname: "ann", storeReview: false },
      from: pin,
      current: pin,
      to: spotNear(SITE),
      movedSince: false,
      summary: "330 m north-east",
      cannotApprove: null,
    });
    expect(listed[1].site).toEqual({ id: pinId, name: "Bob's Pin", catalog: false });
    await asOthers(async () => expect(await listPendingMoves()).toBeNull());
  });
});

describe("reviewPinMove", () => {
  it("moves a pin added in the app as soon as its move is approved", async () => {
    const pinId = await addedPin();
    const to = spotNear(pinId);
    const id = await ask("ann", pinId, to);
    await as("mod");
    expect(findSite(pinId)).not.toMatchObject(to);
    expect(await reviewPinMove(id, "approve", undefined, moveRow(id).createdAt)).toEqual({ ok: true, error: null });
    expect(findSite(pinId)).toMatchObject(to);
    expect(moveRow(id)).toMatchObject({ status: "approved", reviewerId: "mod" });
    expect(await listPendingMoves()).toEqual([]);
    // Done at once: nothing is left to write into the catalog.
    expect(await listMovesToApply()).toEqual([]);
  });

  it("rejects with the reason its diver sees, leaving the pin", async () => {
    const pinId = await addedPin();
    const before = findSite(pinId)!;
    const id = await ask("ann", pinId);
    await as("mod");
    expect(await reviewPinMove(id, "reject", "That is the next reef.")).toEqual({ ok: true, error: null });
    expect(findSite(pinId)).toMatchObject({ lat: before.lat, lon: before.lon });
    await as("ann");
    expect((await getPinMove(pinId))!.mine).toMatchObject({ id, status: "rejected", rejectReason: "That is the next reef." });
  });

  it("refuses anyone but a moderator, the pin's own adder too, and changes nothing", async () => {
    const pinId = await addedPin();
    const before = findSite(pinId)!;
    const id = await ask("ann", pinId);
    await asOthers(async () => {
      expect(await reviewPinMove(id, "approve", undefined, moveRow(id).createdAt)).toEqual(ONLY_MODERATORS);
      expect(await reviewPinMove(id, "reject")).toEqual(ONLY_MODERATORS);
    });
    expect(moveRow(id).status).toBe("pending");
    expect(findSite(pinId)).toMatchObject({ lat: before.lat, lon: before.lon });
  });

  it("approves only the spot the page showed, and refuses an unknown move or action", async () => {
    const id = await ask("ann", SITE);
    const shownAt = moveRow(id).createdAt;
    const to = spotNear(SITE);
    expect(await ask("ann", SITE, { ...to, lat: to.lat + 0.01 })).toBe(id);
    await as("mod");
    expect(await reviewPinMove(id, "approve", undefined, shownAt)).toEqual({ ok: false, error: MOVE_CHANGED });
    expect(await reviewPinMove(id, "approve")).toEqual({ ok: false, error: "Reload the page and try again." });
    expect(await reviewPinMove(id, "publish", undefined, shownAt)).toEqual({ ok: false, error: "Unknown action." });
    expect(await reviewPinMove(null, "reject")).toEqual({ ok: false, error: "Unknown request." });
    expect(await reviewPinMove("no-such-move", "reject")).toEqual({ ok: false, error: "That request is gone." });
    expect(moveRow(id).status).toBe("pending");
  });
});

describe("listMovesToApply", () => {
  it("lists an approved catalog move, whose pin stays put until the catalog is rewritten, to a moderator alone", async () => {
    const to = spotNear(SITE);
    const id = await ask("ann", SITE);
    await as("mod");
    expect(await listMovesToApply()).toEqual([]);
    expect(await reviewPinMove(id, "approve", undefined, moveRow(id).createdAt)).toEqual({ ok: true, error: null });
    const pin = { lat: catalogSite(SITE)!.lat, lon: catalogSite(SITE)!.lon };
    expect(findSite(SITE)).toMatchObject(pin);
    expect(await listMovesToApply()).toEqual([
      { id, site: { id: SITE, name: catalogSite(SITE)!.name }, from: pin, to, summary: "330 m north-east", approvedAt: moveRow(id).reviewedAt },
    ]);
    await asOthers(async () => expect(await listMovesToApply()).toBeNull());
  });
});
