import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as requestCode } from "@/app/api/v1/sign-in/code/route";
import { POST as getToken } from "@/app/api/v1/sign-in/token/route";
import { PUT as rate } from "@/app/api/v1/sites/[id]/rating/route";
import { PUT as writeReview } from "@/app/api/v1/sites/[id]/review/route";
import { GET as getReviews } from "@/app/api/v1/sites/[id]/reviews/route";
import { DELETE as unblock, POST as block } from "@/app/api/v1/divers/[nickname]/block/route";
import { GET as getDiver } from "@/app/api/v1/divers/[nickname]/route";
import { POST as flag } from "@/app/api/v1/flags/route";
import { GET as planSites } from "@/app/api/v1/plan-sites/route";
import { POST as createPlan } from "@/app/api/v1/plans/route";
import { PUT as updatePlan } from "@/app/api/v1/plans/[id]/route";
import { GET as listSitesRoute, POST as addSite } from "@/app/api/v1/sites/route";
import { GET as getSite } from "@/app/api/v1/sites/[id]/route";
import { GET as getMe } from "@/app/api/v1/me/route";
import { POST as agree } from "@/app/api/v1/me/terms/route";
import { listOpenFlags, listRecentActivity, moderateContent, moderateFlag, moderateReports } from "@/lib/moderation-actions";
import { forecastReportsForSite, mutateStore, readStore, setStorePath, visibleReportsForSite } from "@/lib/store";

const DATA_DIR = path.join(process.cwd(), "data");

/** The request's cookies and headers, as next/headers reads them in a route handler. */
const jar = vi.hoisted(() => new Map<string, string>());
const incoming = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
    delete: (name: string) => jar.delete(name),
  }),
  headers: async () => incoming.headers,
}));

let testFile = "";
let sent: URLSearchParams[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-28T00:00:00Z") });
  testFile = `.store-test-${crypto.randomUUID()}.json`;
  setStorePath(testFile);
  jar.clear();
  incoming.headers = new Headers();
  sent = [];
  vi.stubEnv("MAILGUN_API_KEY", "key-test");
  vi.stubEnv("MAILGUN_DOMAIN", "mg.example.com");
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    sent.push(init.body as URLSearchParams);
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
  for (const name of fs.readdirSync(DATA_DIR)) {
    if (name === testFile || (name.startsWith(`.store.${process.pid}.`) && name.endsWith(".tmp"))) {
      fs.rmSync(path.join(DATA_DIR, name), { force: true });
    }
  }
  setStorePath("store.json");
});

/** A request as the app sends it; next/headers sees the same headers, as in a real route handler. */
function call(url: string, init: { method?: string; body?: unknown; token?: string; type?: string } = {}): Request {
  const headers = new Headers();
  if (init.body !== undefined) headers.set("content-type", init.type ?? "application/json");
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  incoming.headers = headers;
  return new Request(`https://50bar.app${url}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    body:
      init.body === undefined
        ? undefined
        : typeof init.body === "string" || init.body instanceof Uint8Array
          ? (init.body as BodyInit)
          : JSON.stringify(init.body),
  });
}

const site = (id: string) => ({ params: Promise.resolve({ id }) });

function codeFromEmail(): string {
  return /code is (\d{6})/.exec(sent[sent.length - 1].get("text") ?? "")![1];
}

async function signInApp(email: string, nickname: string): Promise<string> {
  const asked = await requestCode(call("/api/v1/sign-in/code", { body: { email } }));
  expect(asked.status).toBe(200);
  const response = await getToken(call("/api/v1/sign-in/token", { body: { email, code: codeFromEmail(), nickname, acceptTerms: true } }));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toMatchObject({ apiVersion: 1, nickname, token: expect.any(String), expiresAt: expect.any(Number) });
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return body.token;
}

const diver = (nickname: string) => ({ params: Promise.resolve({ nickname }) });

async function review(token: string, text: string) {
  expect((await rate(call("/api/v1/sites/banana-reef/rating", { method: "PUT", body: { score: 2 }, token }), site("banana-reef"))).status).toBe(200);
  expect((await writeReview(call("/api/v1/sites/banana-reef/review", { method: "PUT", body: { text }, token }), site("banana-reef"))).status).toBe(200);
}

describe("API v1 reports, blocks and moderation", () => {
  it("reports a review, blocks its author, and a moderator bans them", async () => {
    vi.stubEnv("MODERATOR_EMAILS", "mod@example.com");
    const rude = await signInApp("rude@example.com", "Rude");
    await review(rude, "Offensive words");
    const ann = await signInApp("ann@example.com", "Ann");

    const report = { kind: "review", siteId: "banana-reef", nickname: "Rude", reason: "hate", note: "Insults" };
    const sentBefore = sent.length;
    expect((await flag(call("/api/v1/flags", { body: report, token: ann }))).status).toBe(201);
    // Moderators hear of it by email.
    await vi.waitFor(() => expect(sent.length).toBe(sentBefore + 1));
    expect(sent[sent.length - 1].get("to")).toBe("mod@example.com");
    expect((await flag(call("/api/v1/flags", { body: { ...report, reason: "nope" }, token: ann }))).status).toBe(400);
    expect((await flag(call("/api/v1/flags", { body: report, token: rude }))).status).toBe(400);
    expect((await flag(call("/api/v1/flags", { body: report }))).status).toBe(401);

    expect((await block(call("/api/v1/divers/Rude/block", { method: "POST", token: ann }), diver("Rude"))).status).toBe(200);
    const hidden = await (await getReviews(call("/api/v1/sites/banana-reef/reviews", { token: ann }), site("banana-reef"))).json();
    expect(JSON.stringify(hidden)).not.toContain("Offensive");
    expect(await (await getMe(call("/api/v1/me", { token: ann }))).json()).toMatchObject({ acceptedTerms: true, blocked: ["Rude"] });
    expect(await (await getDiver(call("/api/v1/divers/Rude", { token: ann }), diver("Rude"))).json()).toMatchObject({ blockedByMe: true });
    expect((await unblock(call("/api/v1/divers/Rude/block", { method: "DELETE", token: ann }), diver("Rude"))).status).toBe(200);
    const shown = await (await getReviews(call("/api/v1/sites/banana-reef/reviews", { token: ann }), site("banana-reef"))).json();
    expect(JSON.stringify(shown)).toContain("Offensive");

    // Only a moderator sees and acts on reports.
    call("/api/v1/me", { token: ann });
    expect(await listOpenFlags()).toBeNull();
    const mod = await signInApp("mod@example.com", "Mod");
    call("/api/v1/me", { token: mod });
    const open = await listOpenFlags();
    expect(open).toHaveLength(1);
    expect(open![0]).toMatchObject({ kind: "review", reason: "hate", review: { text: "Offensive words" }, diver: { nickname: "Rude" } });
    call("/api/v1/me", { token: ann });
    expect(await moderateFlag(open![0].id, "ban")).toMatchObject({ ok: false });
    call("/api/v1/me", { token: mod });
    expect(await moderateFlag(open![0].id, "ban")).toEqual({ ok: true, error: null });
    expect(await listOpenFlags()).toEqual([]);

    // Banned: signed out, the review gone, and no new sign-in.
    expect((await getMe(call("/api/v1/me", { token: rude }))).status).toBe(401);
    const after = await (await getReviews(call("/api/v1/sites/banana-reef/reviews"), site("banana-reef"))).json();
    expect(JSON.stringify(after)).not.toContain("Offensive");
    await requestCode(call("/api/v1/sign-in/code", { body: { email: "rude@example.com" } }));
    const again = await getToken(call("/api/v1/sign-in/token", { body: { email: "rude@example.com", code: codeFromEmail(), acceptTerms: true } }));
    expect(again.status).toBe(400);
    expect(readStore().users.find((user) => user.email === "rude@example.com")?.bannedAt).toBeTruthy();
  });

  it("asks for the content rules at sign-in, and lets a diver from before them agree", async () => {
    await requestCode(call("/api/v1/sign-in/code", { body: { email: "new@example.com" } }));
    const code = codeFromEmail();
    const refused = await getToken(call("/api/v1/sign-in/token", { body: { email: "new@example.com", code, nickname: "Newbie" } }));
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.code).toBe("needs_terms");

    const token = await signInApp("old@example.com", "Old");
    const store = readStore();
    delete store.users.find((user) => user.nickname === "Old")!.acceptedTermsAt;
    fs.writeFileSync(path.join(DATA_DIR, testFile), JSON.stringify(store));
    const blocked = await writeReview(call("/api/v1/sites/banana-reef/review", { method: "PUT", body: { text: "Nice" }, token }), site("banana-reef"));
    expect([400, 409]).toContain(blocked.status);
    expect((await agree(call("/api/v1/me/terms", { method: "POST", token }))).status).toBe(200);
    await review(token, "Nice");
  });

  it("shows moderators recent activity and lets them take a review down or ban without a report", async () => {
    vi.stubEnv("MODERATOR_EMAILS", "mod@example.com");
    const rude = await signInApp("rude@example.com", "Rude");
    await review(rude, "Offensive words");
    const ann = await signInApp("ann@example.com", "Ann");

    call("/api/v1/me", { token: ann });
    expect(await listRecentActivity()).toBeNull();
    expect(await moderateContent({ kind: "review", siteId: "banana-reef", userId: "x" }, "remove")).toMatchObject({ ok: false });

    const mod = await signInApp("mod@example.com", "Mod");
    call("/api/v1/me", { token: mod });
    const view = (await listRecentActivity())!;
    expect(view.counts).toMatchObject({ review: 1, signup: 3 });
    expect(view).toMatchObject({ page: 1, pages: 1 });
    expect(JSON.stringify(view)).not.toContain("@example.com");
    const written = view.items.find((item) => item.kind === "review")!;
    expect(written).toMatchObject({ text: "Offensive words", diver: { nickname: "Rude" }, site: { id: "banana-reef" } });
    expect((await listRecentActivity("divers"))!.items.map((item) => item.kind)).toEqual(["signup", "signup", "signup"]);

    const modId = readStore().users.find((user) => user.nickname === "Mod")!.id;
    expect(await moderateContent({ kind: "diver", userId: modId }, "ban")).toMatchObject({ ok: false, error: "You cannot ban yourself." });
    // The store-review account is never banned, even by a direct call.
    const annId = readStore().users.find((user) => user.nickname === "Ann")!.id;
    await mutateStore((store) => {
      store.users.find((user) => user.id === annId)!.storeReview = true;
    });
    expect(await moderateContent({ kind: "diver", userId: annId }, "ban")).toMatchObject({ ok: false, error: expect.stringContaining("store-review") });
    expect(readStore().users.find((user) => user.id === annId)?.bannedAt).toBeUndefined();
    expect(await moderateContent(written.removable, "remove")).toEqual({ ok: true, error: null });
    expect((await listRecentActivity("reviews"))!.items).toEqual([]);
    const rudeId = readStore().users.find((user) => user.nickname === "Rude")!.id;
    vi.setSystemTime(Date.now() + 1000);
    // Ban from an item with nothing to remove (their plain rating is gone, so use their sign-up's ban target).
    const signup = (await listRecentActivity("divers"))!.items.find((item) => item.diver?.userId === rudeId)!;
    expect(signup.banTarget).toEqual({ kind: "diver", userId: rudeId });
    expect((await listRecentActivity("all", Number.NaN))!.page).toBe(1);
    expect((await listRecentActivity("__proto__" as never))!.items.length).toBeGreaterThan(0);
    expect(await moderateContent(signup.banTarget, "ban")).toEqual({ ok: true, error: null });
    expect(readStore().users.find((user) => user.id === rudeId)?.bannedAt).toBeTruthy();
    expect((await getMe(call("/api/v1/me", { token: rude }))).status).toBe(401);
  });

  it("lets only a moderator hide a dive report from the forecast, show it again, or hide all of a diver's", async () => {
    vi.stubEnv("MODERATOR_EMAILS", "mod@example.com");
    const troll = await signInApp("troll@example.com", "Troll");
    const trollId = readStore().users.find((user) => user.nickname === "Troll")!.id;
    await mutateStore((store) => {
      for (const id of ["t1", "t2"]) {
        store.reports.push({ id, siteId: "banana-reef", time: "2026-09-27T09:00", direction: "outgoing", strength: "too_strong", filedAt: "2026-09-27T05:00:00Z", userId: trollId });
      }
    });
    call("/api/v1/me", { token: troll });
    expect(await moderateReports("t1", "hide")).toMatchObject({ ok: false });

    const mod = await signInApp("mod@example.com", "Mod");
    call("/api/v1/me", { token: mod });
    const item = (await listRecentActivity("reports"))!.items.find((entry) => entry.key === "report:t1")!;
    expect(item.report).toMatchObject({ id: "t1", hidden: false, diverVisible: 2 });
    expect(await moderateReports("t1", "hide")).toEqual({ ok: true, error: null });
    expect(forecastReportsForSite("banana-reef").map((report) => report.id)).toEqual(["t2"]);
    expect(visibleReportsForSite("banana-reef", null).map((report) => report.id)).toEqual(["t2"]);
    expect(await moderateReports("t1", "show")).toEqual({ ok: true, error: null });
    expect(forecastReportsForSite("banana-reef").map((report) => report.id)).toEqual(["t1", "t2"]);
    expect(await moderateReports(trollId, "hide-all")).toEqual({ ok: true, error: null });
    expect(forecastReportsForSite("banana-reef")).toEqual([]);
    // A second Hide all (another moderator got there first) finds nothing left but is no error; an unknown id is.
    expect(await moderateReports(trollId, "hide-all")).toEqual({ ok: true, error: null });
    expect(await moderateReports("deleted-nobody", "hide-all")).toMatchObject({ ok: false, error: "No such report." });
    expect(await moderateReports("nope", "hide")).toMatchObject({ ok: false, error: "No such report." });
    expect(await moderateReports("t1", "delete")).toMatchObject({ ok: false, error: "Unknown action." });
  });

  it("reports a dive plan by its id, and a moderator deletes that plan alone, from the report or the feed", async () => {
    vi.stubEnv("MODERATOR_EMAILS", "mod@example.com");
    const rude = await signInApp("rude@example.com", "Rude");
    const plan = (title: string) => ({ title, notes: "Rude notes", boatSpeedKn: 8, days: [{ date: "2026-09-29", stops: [{ siteId: "banana-reef", time: "09:00", note: "Rude stop" }] }] });
    const ids: string[] = [];
    for (const title of ["One", "Two", "Three"]) ids.push((await (await createPlan(call("/api/v1/plans", { body: plan(title), token: rude }))).json()).id);
    const ann = await signInApp("ann@example.com", "Ann");

    for (const planId of [ids[0], ids[0], ids[1]]) {
      expect((await flag(call("/api/v1/flags", { body: { kind: "plan", planId, reason: "hate" }, token: ann }))).status).toBe(201);
    }
    // One report a plan, though both plans are one diver's.
    expect(readStore().flags.map((item) => item.planId)).toEqual([ids[0], ids[1]]);
    for (const body of [{ kind: "plan", reason: "hate" }, { kind: "plan", planId: "nope", reason: "hate" }]) {
      expect((await flag(call("/api/v1/flags", { body, token: ann }))).status).toBe(400);
    }
    expect((await flag(call("/api/v1/flags", { body: { kind: "plan", planId: ids[2], reason: "hate" }, token: rude }))).status).toBe(400);

    const mod = await signInApp("mod@example.com", "Mod");
    call("/api/v1/me", { token: mod });
    const open = (await listOpenFlags())!;
    expect(open).toHaveLength(2);
    expect(open[0]).toMatchObject({ kind: "plan", diver: { nickname: "Rude" }, site: null, alsoReported: 0, canBan: true });
    expect(open[0].plan).toEqual({ id: ids[0], title: "One", notes: "Rude notes\n2026-09-29 09:00: Rude stop" });
    expect(await moderateFlag(open[0].id, "remove")).toEqual({ ok: true, error: null });
    expect(readStore().plans.map((item) => item.title)).toEqual(["Two", "Three"]);
    expect((await listOpenFlags())!.map((item) => item.plan?.title)).toEqual(["Two"]);

    const feed = (await listRecentActivity("plans"))!.items;
    const two = feed.find((item) => item.key === `plan:${ids[1]}`)!;
    expect(two.openFlags).toBe(1);
    expect(feed.find((item) => item.key === `plan:${ids[2]}`)!.openFlags).toBe(0);
    expect(await moderateContent({ kind: "plan", userId: two.diver!.userId }, "remove")).toMatchObject({ ok: false });
    expect(await moderateContent(two.removable, "remove")).toEqual({ ok: true, error: null });
    expect(readStore().plans.map((item) => item.title)).toEqual(["Three"]);
    expect(await listOpenFlags()).toEqual([]);

    // A plan its owner deleted meanwhile: the report still shows and closes.
    call("/api/v1/me", { token: ann });
    await flag(call("/api/v1/flags", { body: { kind: "plan", planId: ids[2], reason: "spam" }, token: ann }));
    await mutateStore((store) => {
      store.plans = [];
    });
    call("/api/v1/me", { token: mod });
    const gone = (await listOpenFlags())!;
    expect(gone).toMatchObject([{ kind: "plan", plan: null }]);
    expect(await moderateFlag(gone[0].id, "remove")).toEqual({ ok: true, error: null });
    expect(await listOpenFlags()).toEqual([]);
  });

  it("lists the store-review account's sites only to itself, and never caches such a list", async () => {
    vi.stubEnv("REVIEW_EMAIL", "store-review@example.com");
    vi.stubEnv("REVIEW_CODE", "424242");
    await requestCode(call("/api/v1/sign-in/code", { body: { email: "store-review@example.com" } }));
    const response = await getToken(call("/api/v1/sign-in/token", { body: { email: "store-review@example.com", code: "424242", nickname: "Reviewer", acceptTerms: true } }));
    const reviewer = (await response.json()).token as string;
    const added = await (await addSite(call("/api/v1/sites", { body: { name: "Test Reef", lat: 4.2, lon: 73.5 }, token: reviewer }))).json();
    const ann = await signInApp("ann@example.com", "Ann");
    const id = added.site.id as string;
    await addSite(call("/api/v1/sites", { body: { name: "Ann's Reef", lat: 4.21, lon: 73.5 }, token: ann }));

    for (const [url, list, cached] of [
      ["/api/v1/sites", listSitesRoute, "public, max-age=300, stale-while-revalidate=86400"],
      ["/api/v1/plan-sites", planSites, "public, max-age=300"],
    ] as const) {
      for (const token of [undefined, ann, "not-a-token"]) {
        call(url, { token });
        const seen = await list();
        expect(seen.status).toBe(200);
        expect(seen.headers.get("cache-control")).toBe(cached);
        const text = await seen.text();
        expect(text).not.toContain(id);
        expect(text).toContain("Ann's Reef");
      }
      call(url, { token: reviewer });
      const own = await list();
      expect(own.headers.get("cache-control")).toBe("private, no-store");
      expect(await own.text()).toContain(id);
    }
    // By its own id it opens for anyone: the app reads a site without saying who asks.
    expect((await getSite(call(`/api/v1/sites/${id}`), site(id))).status).toBe(200);
    // Nor can another diver plan a dive there.
    const plan = { title: "Trip", boatSpeedKn: 8, days: [{ date: "2026-09-29", stops: [{ siteId: id, time: "09:00" }] }] };
    expect((await createPlan(call("/api/v1/plans", { body: plan, token: ann }))).status).toBe(400);
    expect((await createPlan(call("/api/v1/plans", { body: plan, token: reviewer }))).status).toBe(201);
    // But a plan that already holds it can still be changed.
    const mine = { ...plan, days: [{ date: "2026-09-29", stops: [{ siteId: "banana-reef", time: "09:00" }] }] };
    const planId = (await (await createPlan(call("/api/v1/plans", { body: mine, token: ann }))).json()).id as string;
    await mutateStore((store) => void (store.plans.find((item) => item.id === planId)!.days[0].stops[0].siteId = id));
    const again = await updatePlan(call(`/api/v1/plans/${planId}`, { method: "PUT", body: { ...plan, title: "New title" }, token: ann }), site(planId));
    expect(again.status).toBe(200);
  });
});
