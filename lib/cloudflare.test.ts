import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { R2Bucket, WorkerEnv } from "./cloudflare";
import { fakeD1 } from "../tests/fake-d1";
import type { Report, User } from "./types";

// The worker paths, with OpenNext's request context, the R2 bucket and the static assets faked in memory, and D1 on
// Node's SQLite.
type Context = { env: WorkerEnv; ctx: { waitUntil: (promise: Promise<unknown>) => void } };
let current: Context | null = null;
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => {
    if (!current) throw new Error("no Cloudflare context");
    return current;
  },
}));

type FakeBucket = R2Bucket & { objects: Map<string, { text: string }> };

function fakeBucket(): FakeBucket {
  const objects = new Map<string, { text: string }>();
  return {
    objects,
    async get(key) {
      const object = objects.get(key);
      return object
        ? { text: async () => object.text, arrayBuffer: async () => new TextEncoder().encode(object.text).buffer }
        : null;
    },
    async put(key, value) {
      objects.set(key, { text: typeof value === "string" ? value : new TextDecoder().decode(value) });
      return {};
    },
    async delete(keys) {
      for (const key of [keys].flat()) objects.delete(key);
      return {};
    },
    async list({ prefix }) {
      return { objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).sort().slice(0, 1000).map((key) => ({ key })) };
    },
  };
}

function fakeAssets(files: Record<string, string>): WorkerEnv["ASSETS"] {
  return {
    fetch: async (url) => {
      const name = new URL(url).pathname.replace("/_data/", "");
      return name in files ? new Response(files[name]) : new Response("not found", { status: 404 });
    },
  };
}

/** The Workers Cache API, in memory: text by key URL. */
function fakeEdgeCache() {
  const entries = new Map<string, string>();
  return {
    entries,
    async match(url: string) {
      const text = entries.get(url);
      return text === undefined ? undefined : new Response(text);
    },
    async put(url: string, response: Response) {
      entries.set(url, await response.text());
    },
  };
}

const background: Promise<unknown>[] = [];

function newRequest(env: WorkerEnv): Context {
  current = { env, ctx: { waitUntil: (promise) => background.push(promise) } };
  return current;
}

function report(id: string): Report {
  return { id, siteId: "banana-reef", time: "2026-09-23T10:00", direction: "incoming", strength: "mild" };
}

function user(id: string, email: string, nickname: string): User {
  return { id, email, nickname, createdAt: "2026-10-30T00:00:00Z" };
}

const realSites = fs.readFileSync(path.join(process.cwd(), "data", "sites.json"), "utf8");

beforeEach(() => {
  vi.resetModules();
  background.length = 0;
});

afterEach(() => {
  current = null;
});

describe("on a Cloudflare worker", () => {
  it("reads data files from the static assets once preloaded, and a missing one as ENOENT", async () => {
    const { preloadDataFiles, readDataFile } = await import("./data-files");
    newRequest({ ASSETS: fakeAssets({ "sites.json": realSites }), DATA: fakeBucket(), DB: fakeD1() });
    expect(() => readDataFile("sites.json")).toThrow(/before preloadDataFiles/);
    await preloadDataFiles();
    expect(readDataFile("sites.json")).toBe(realSites);
    expect(() => readDataFile("rims.json")).toThrow(expect.objectContaining({ code: "ENOENT" }));
  });

  it("copies store.json from R2 into D1 once, and keeps the R2 object", async () => {
    const bucket = fakeBucket();
    const legacy = { reports: [report("old")], users: [user("u1", "a@x.mv", "Ali")], ratings: [], sites: [], logins: [] };
    await bucket.put("store.json", JSON.stringify(legacy));
    const db = fakeD1();
    const env = { ASSETS: fakeAssets({}), DATA: bucket, DB: db };
    const store = await import("./store");
    newRequest(env);
    await store.refreshStore();
    expect(store.readStore().reports.map((item) => item.id)).toEqual(["old"]);
    expect(store.readStore().users.map((item) => item.nickname)).toEqual(["Ali"]);
    expect(bucket.objects.get("store.json")!.text).toBe(JSON.stringify(legacy));

    // A later change to the R2 copy is not imported again, by this isolate or a new one.
    await bucket.put("store.json", JSON.stringify({ reports: [report("old"), report("late")] }));
    vi.resetModules();
    const fresh = await import("./store");
    newRequest(env);
    await fresh.refreshStore();
    expect(fresh.readStore().reports.map((item) => item.id)).toEqual(["old"]);
  });

  it("stops on a corrupt store.json in R2 without importing anything, and tries again next time", async () => {
    const bucket = fakeBucket();
    await bucket.put("store.json", "{not json");
    const db = fakeD1();
    const env = { ASSETS: fakeAssets({}), DATA: bucket, DB: db };
    const store = await import("./store");
    newRequest(env);
    await expect(store.refreshStore()).rejects.toThrow(/not valid JSON/);
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM meta WHERE key = 'imported_r2_store'").all()[0].n).toBe(0);

    await bucket.put("store.json", JSON.stringify({ reports: [report("fixed")] }));
    newRequest(env);
    await store.refreshStore();
    expect(store.readStore().reports.map((item) => item.id)).toEqual(["fixed"]);
  });

  it("keeps the store in D1 and sees another isolate's write on the next request", async () => {
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1() };
    const store = await import("./store");
    newRequest(env);
    await store.refreshStore();
    expect(store.readStore().reports).toEqual([]);
    await store.addReport(report("first"));
    expect(store.readStore().reports.map((item) => item.id)).toEqual(["first"]);

    vi.resetModules();
    const other = await import("./store");
    newRequest(env);
    await other.addReport(report("elsewhere"));

    newRequest(env);
    await store.refreshStore();
    expect(store.readStore().reports.map((item) => item.id)).toEqual(["first", "elsewhere"]);
  });

  it("keeps dive plans in D1, one row per plan, only the owner replacing or deleting theirs", async () => {
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1() };
    const store = await import("./store");
    newRequest(env);
    await store.refreshStore();
    const plan = {
      id: "AbCdEfGhJkLmNpQr",
      ownerId: "u1",
      title: "Week one",
      boatSpeedKn: 8,
      days: [{ date: "2026-11-20", stops: [{ siteId: "banana-reef", time: "09:00" }] }],
      createdAt: "2026-11-15T00:00:00.000Z",
      updatedAt: "2026-11-15T00:00:00.000Z",
    };
    expect(await store.addPlanRecord(plan, 5)).toEqual({ id: plan.id });
    expect(await store.addPlanRecord({ ...plan, ownerId: "u2", title: "Taken" }, 5)).toBe("taken");
    expect(await store.updatePlanRecord({ ...plan, ownerId: "u2", title: "Taken" })).toBe("not-yours");
    expect(await store.updatePlanRecord({ ...plan, id: "ZzZzZzZzZzZzZzZz" })).toBe("missing");
    expect(await store.addPlanRecord({ ...plan, id: "YyYyYyYyYyYyYyYy", title: "Another" }, 1)).toBe("full");
    expect(await store.deletePlanRecord(plan.id, "u2")).toBe(false);

    vi.resetModules();
    const other = await import("./store");
    newRequest(env);
    await other.refreshStore();
    expect(other.findPlan(plan.id)?.title).toBe("Week one");
    expect(other.plansForOwner("u1").map((item) => item.id)).toEqual([plan.id]);
    expect(await other.deletePlanRecord(plan.id, "u1")).toBe(true);
    expect(other.findPlan(plan.id)).toBeNull();
  });

  it("writes only the records a change touched, so a write from an older read keeps newer records", async () => {
    const { storeChanges, loadD1Store } = await import("./store-d1");
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1() };
    const store = await import("./store");
    newRequest(env);
    const rating = (userId: string) => store.saveRating({ siteId: "banana-reef", score: 3, updatedAt: "2026-10-30T00:00:00Z", userId });
    await rating("u1");
    await rating("u2");

    // This isolate read the store, then another wrote a rating before this one's batch ran.
    const before = await loadD1Store(env.DB);
    await rating("u3");
    const after = structuredClone(before);
    after.ratings = [{ ...after.ratings[0], score: 5 }];
    await env.DB.batch(storeChanges(env.DB, before, after));

    const saved = await loadD1Store(env.DB);
    expect(saved.ratings.map((item) => [item.userId, item.score])).toEqual([["u1", 5], ["u3", 3]]);
  });

  it("reads again before adding a report when another isolate has just added one", async () => {
    const { storeChanges, loadD1Store } = await import("./store-d1");
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1() };
    const store = await import("./store");
    newRequest(env);
    await store.addReport(report("a"));
    const before = await loadD1Store(env.DB);
    await store.addReport(report("b"));
    const after = { ...before, reports: [...before.reports, report("c")] };
    await expect(env.DB.batch(storeChanges(env.DB, before, after))).rejects.toThrow();
    expect((await loadD1Store(env.DB)).reports.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("deletes saved hours long past, and nothing else", async () => {
    const { dropOldHours } = await import("./cache-bucket");
    const CACHE = fakeBucket();
    newRequest({ ASSETS: fakeAssets({}), DATA: fakeBucket(), CACHE, DB: fakeD1() });
    const kept = ["nowcast/2026-12-24T18-m56.json", "nowcast/2026-12-27T00-m56.json", "nowcast/notes.txt", "nowcast-week/m56.json", "flowfield/2026-01-01T00-m56.json", "marine-cache/a.json"];
    const old = ["nowcast/2026-10-01T05.json", "nowcast/2026-12-24T16-m56.json"];
    for (const key of [...kept, ...old]) await CACHE.put(key, "{}");
    // 17:00 on the 24th in the Maldives is 48 hours back.
    expect(await dropOldHours("nowcast/", Date.parse("2026-12-26T12:00:00Z"))).toBe(2);
    expect([...CACHE.objects.keys()].sort()).toEqual([...kept].sort());
  });

  it("keeps a changed record in its place and drops a removed one", async () => {
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1() };
    const store = await import("./store");
    newRequest(env);
    for (const id of ["u1", "u2", "u3"]) {
      await store.saveRating({ siteId: "banana-reef", score: 1, updatedAt: "2026-10-30T00:00:00Z", userId: id });
    }
    await store.saveRating({ siteId: "banana-reef", score: 4, updatedAt: "2026-10-31T00:00:00Z", userId: "u2" });
    await store.mutateStore((data) => {
      data.ratings = data.ratings.filter((item) => item.userId !== "u1");
    });
    newRequest(env);
    await store.refreshStore();
    expect(store.readStore().ratings.map((item) => [item.userId, item.score])).toEqual([
      ["u2", 4],
      ["u3", 1],
    ]);
  });

  it("turns a second account for the same email into a retry message, keeping the first", async () => {
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1() };
    const store = await import("./store");
    newRequest(env);
    await store.mutateStore((data) => void data.users.push(user("u1", "a@x.mv", "Ali")));
    await expect(store.mutateStore((data) => void data.users.push(user("u2", "a@x.mv", "Ali2")))).rejects.toThrow(
      /just created/,
    );
    newRequest(env);
    await store.refreshStore();
    expect(store.readStore().users.map((item) => item.id)).toEqual(["u1"]);
  });

  it("never loses a count when requests change the same record at once", async () => {
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1() };
    const store = await import("./store");
    newRequest(env);
    const login = { email: "a@x.mv", codeHash: "h", sentAt: "2026-10-30T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z", attempts: 0 };
    await store.mutateStore((data) => void data.logins.push(login));
    // Five wrong guesses sent together, each its own request: each reads attempts 0, but each write is checked
    // against the row it read.
    await Promise.all(
      Array.from({ length: 5 }, () => {
        newRequest(env);
        return store.mutateStore((data) => void (data.logins[0].attempts += 1));
      }),
    );
    newRequest(env);
    await store.refreshStore();
    expect(store.readStore().logins[0].attempts).toBe(5);
  });

  it("holds a limit counted over a list when requests add to it at once", async () => {
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1() };
    const store = await import("./store");
    newRequest(env);
    const results = await Promise.allSettled(
      ["a", "b", "c"].map((email) => {
        newRequest(env);
        return store.mutateStore((data) => {
          if (data.logins.length >= 1) throw new Error("limit");
          data.logins.push({ email, codeHash: email, sentAt: "2026-10-30T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z", attempts: 0 });
        });
      }),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    newRequest(env);
    await store.refreshStore();
    expect(store.readStore().logins).toHaveLength(1);
  });

  it("holds the plans-per-diver limit when two creates race", async () => {
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1() };
    const store = await import("./store");
    newRequest(env);
    await store.refreshStore();
    const plan = (id: string) => ({
      id,
      ownerId: "u1",
      title: id,
      boatSpeedKn: 8,
      days: [{ date: "2026-11-20", stops: [{ siteId: "banana-reef", time: "09:00" }] }],
      createdAt: "2026-11-15T00:00:00.000Z",
      updatedAt: "2026-11-15T00:00:00.000Z",
    });
    // Both requests read no plans, so both pass the count; the second write sees the list changed, reruns and is full.
    const results = await Promise.all(
      ["AbCdEfGhJkLmNpQr", "ZzZzZzZzZzZzZzZz"].map((id) => {
        newRequest(env);
        return store.addPlanRecord(plan(id), 1);
      }),
    );
    expect(results.filter((result) => result === "full")).toHaveLength(1);
    newRequest(env);
    await store.refreshStore();
    expect(store.plansForOwner("u1")).toHaveLength(1);
  });

  it("refuses a second diver with the same nickname at the database too", async () => {
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1() };
    const store = await import("./store");
    newRequest(env);
    await store.mutateStore((data) => void data.users.push(user("u1", "a@x.mv", "Ali")));
    await expect(store.mutateStore((data) => void data.users.push(user("u2", "b@x.mv", "ALI")))).rejects.toThrow(
      "That nickname is taken.",
    );
  });

  it("starts even when two accounts already share a nickname, without the unique index", async () => {
    const db = fakeD1();
    db.sqlite.exec("CREATE TABLE users (key TEXT PRIMARY KEY, data TEXT NOT NULL, email TEXT NOT NULL UNIQUE, nickname_key TEXT NOT NULL)");
    for (const [id, email] of [["u1", "a@x.mv"], ["u2", "b@x.mv"]]) {
      db.sqlite.prepare("INSERT INTO users VALUES (?, ?, ?, 'ali')").run(id, JSON.stringify(user(id, email, "Ali")), email);
    }
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: db };
    const store = await import("./store");
    newRequest(env);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await store.refreshStore();
    quiet.mockRestore();
    expect(store.readStore().users.map((item) => item.id)).toEqual(["u1", "u2"]);
  });

  it("reuses the isolate's copy of the store while nothing was written, reading only the version", async () => {
    const db = fakeD1();
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: db };
    const store = await import("./store");
    newRequest(env);
    await store.addReport(report("a"));
    newRequest(env);
    await store.refreshStore();
    const batches = vi.spyOn(db, "batch");
    newRequest(env);
    await store.refreshStore();
    expect(batches).not.toHaveBeenCalled();
    expect(store.readStore().reports.map((item) => item.id)).toEqual(["a"]);

    // Another isolate's write changes the version, so the next request reads the rows again.
    vi.resetModules();
    const other = await import("./store");
    newRequest(env);
    await other.addReport(report("b"));
    newRequest(env);
    await store.refreshStore();
    expect(store.readStore().reports.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("writes nothing when a batch fails", async () => {
    const db = fakeD1();
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: db };
    const store = await import("./store");
    newRequest(env);
    await store.refreshStore();
    db.failNextBatch = new Error("D1 down");
    await expect(store.addReport(report("lost"))).rejects.toThrow("D1 down");
    newRequest(env);
    await store.refreshStore();
    expect(store.readStore().reports).toEqual([]);
  });

  it("keeps each request's store snapshot when another request refreshes", async () => {
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1() };
    const store = await import("./store");
    const first = newRequest(env);
    await store.refreshStore();
    newRequest(env);
    await store.addReport(report("later"));
    await store.refreshStore();
    expect(store.readStore().reports.map((item) => item.id)).toEqual(["later"]);
    current = first;
    expect(store.readStore().reports).toEqual([]);
  });

  it("keeps series in the CACHE bucket when bound, and neither reads nor writes them in DATA", async () => {
    const { fetchMarine, marineCacheName } = await import("./marine");
    const data = fakeBucket();
    const cache = fakeBucket();
    const env = { ASSETS: fakeAssets({}), DATA: data, CACHE: cache, DB: fakeD1() };
    const key = `marine-cache/${marineCacheName(4, 73)}`;
    const hours = [{ time: "2026-10-30T10:00", seaLevelM: 0.4, currentVelocityMs: 0.2, currentDirectionDeg: 90 }];
    const old = JSON.stringify({ fetchedAt: Date.now() - 60 * 60 * 1000, hours });
    await data.put(key, old);
    const body = {
      hourly_units: { ocean_current_velocity: "m/s" },
      hourly: { time: ["2026-10-30T11:00"], sea_level_height_msl: [0.5], ocean_current_velocity: [0.3], ocean_current_direction: [80] },
    };
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify(body)));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      newRequest(env);
      // Only DATA has it: not looked at, so the series is fetched and written to CACHE alone.
      const fetched = await fetchMarine(4, 73);
      expect(fetched).toMatchObject({ ok: true, hours: [{ time: "2026-10-30T11:00" }] });
      expect(seriesRequests(fetchSpy)).toBe(1);
      await Promise.all(background);
      expect(cache.objects.has(key)).toBe(true);
      expect(await (await data.get(key))?.text()).toBe(old);
      // Another isolate reads it from CACHE.
      vi.resetModules();
      newRequest(env);
      expect(await (await import("./marine")).fetchMarine(4, 73)).toMatchObject({ ok: true, hours: [{ time: "2026-10-30T11:00" }] });
      expect(seriesRequests(fetchSpy)).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("caches Open-Meteo series in R2 and refreshes a stale one in the background", async () => {
    const { fetchMarine, marineCacheName } = await import("./marine");
    const bucket = fakeBucket();
    const env = { ASSETS: fakeAssets({}), DATA: bucket, DB: fakeD1() };
    const hours = [{ time: "2026-10-30T10:00", seaLevelM: 0.4, currentVelocityMs: 0.2, currentDirectionDeg: 90 }];
    const old = Date.now() - 7 * 60 * 60 * 1000;
    await bucket.put(`marine-cache/${marineCacheName(4, 73)}`, JSON.stringify({ fetchedAt: old, hours }));
    const fetchSpy = vi.fn(() => Promise.reject(new Error("offline")));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      newRequest(env);
      const result = await fetchMarine(4, 73);
      expect(result).toMatchObject({ ok: true, fetchedAt: old });
      // Past the 6-hour TTL (the model's run is unknown, its metadata offline): the refresh runs under waitUntil, beside
      // the model-run check, so the worker keeps both alive after the response.
      expect(background).toHaveLength(2);
      await Promise.all(background);
      expect(seriesRequests(fetchSpy)).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("waits for a refresh of a series older than refreshOlderThanMs, R2 first, then Open-Meteo", async () => {
    const { fetchMarine, marineCacheName } = await import("./marine");
    const bucket = fakeBucket();
    const env = { ASSETS: fakeAssets({}), DATA: bucket, DB: fakeD1() };
    const key = `marine-cache/${marineCacheName(4, 73)}`;
    const hours = [{ time: "2026-10-30T10:00", seaLevelM: 0.4, currentVelocityMs: 0.2, currentDirectionDeg: 90 }];
    const body = {
      hourly_units: { ocean_current_velocity: "m/s" },
      hourly: { time: ["2026-10-30T11:00"], sea_level_height_msl: [0.5], ocean_current_velocity: [0.3], ocean_current_direction: [80] },
    };
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify(body)));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      // Five and a half hours old: inside the TTL, but due for the warm-up.
      const due = Date.now() - 5.5 * 60 * 60 * 1000;
      await bucket.put(key, JSON.stringify({ fetchedAt: due, hours }));
      newRequest(env);
      expect(await fetchMarine(4, 73)).toMatchObject({ ok: true, fetchedAt: due });
      expect(seriesRequests(fetchSpy)).toBe(0);
      const reads: string[] = [];
      const get = bucket.get.bind(bucket);
      bucket.get = (name) => (reads.push(name), get(name));
      vi.resetModules();
      newRequest(env);
      const warmed = await (await import("./marine")).fetchMarine(4, 73, { refreshOlderThanMs: 5 * 60 * 60 * 1000 });
      // R2 is read once: the check before Open-Meteo reuses what this request just read.
      expect(reads).toEqual([key]);
      // One series request; the warm-up's model-run check (meta.json, free) is apart.
      expect(seriesRequests(fetchSpy)).toBe(1);
      expect(warmed.ok && warmed.fetchedAt).toBeGreaterThan(due);
      expect(JSON.parse(bucket.objects.get(key)!.text).hours[0].time).toBe("2026-10-30T11:00");
      // Fresh now: a second warm-up leaves Open-Meteo alone.
      await (await import("./marine")).fetchMarine(4, 73, { refreshOlderThanMs: 5 * 60 * 60 * 1000 });
      expect(seriesRequests(fetchSpy)).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not ask Open-Meteo again for a point whose refresh failed earlier in the same warm-up", async () => {
    const { fetchMarine, marineCacheName } = await import("./marine");
    const bucket = fakeBucket();
    const env = { ASSETS: fakeAssets({}), DATA: bucket, DB: fakeD1() };
    const hours = [{ time: "2026-10-30T10:00", seaLevelM: 0.4, currentVelocityMs: 0.2, currentDirectionDeg: 90 }];
    const due = Date.now() - 5.5 * 60 * 60 * 1000;
    await bucket.put(`marine-cache/${marineCacheName(4, 73)}`, JSON.stringify({ fetchedAt: due, hours }));
    const fetchSpy = vi.fn(async () => new Response("busy", { status: 429 }));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      newRequest(env);
      const options = { refreshOlderThanMs: 4.5 * 60 * 60 * 1000 };
      expect(await fetchMarine(4, 73, options)).toMatchObject({ ok: true, fetchedAt: due });
      const asked = fetchSpy.mock.calls.length;
      expect(asked).toBeGreaterThan(0);
      expect(await fetchMarine(4, 73, options)).toMatchObject({ ok: true, fetchedAt: due });
      expect(fetchSpy).toHaveBeenCalledTimes(asked);
      // The next run is a new request and tries again.
      newRequest(env);
      await fetchMarine(4, 73, options);
      expect(fetchSpy.mock.calls.length).toBeGreaterThan(asked);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("preloads every data file but the shelter grid, which loads only for the actions that name it", async () => {
    const { preloadDataFiles, readDataFile, CORE_DATA_FILES } = await import("./data-files");
    const asked: string[] = [];
    const assets = fakeAssets({ "sites.json": realSites, "shelter-grid.json": "{}" });
    const env = { ASSETS: { fetch: (url: string) => (asked.push(new URL(url).pathname), assets.fetch(url)) }, DATA: fakeBucket(), DB: fakeD1() };
    newRequest(env);
    await preloadDataFiles();
    expect(asked).not.toContain("/_data/shelter-grid.json");
    expect(asked).toHaveLength(CORE_DATA_FILES.length);
    expect(() => readDataFile("shelter-grid.json")).toThrow(/before preloadDataFiles/);
    await preloadDataFiles([...CORE_DATA_FILES, "shelter-grid.json"]);
    expect(readDataFile("shelter-grid.json")).toBe("{}");
    // Files already loaded are not fetched again.
    expect(asked).toHaveLength(CORE_DATA_FILES.length + 1);
  });

  it("reads Open-Meteo series from the data centre's copy before R2, and R2 once that copy is past the TTL", async () => {
    const edge = fakeEdgeCache();
    vi.stubGlobal("caches", { default: edge });
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
    try {
      const bucket = fakeBucket();
      const reads: string[] = [];
      const get = bucket.get.bind(bucket);
      bucket.get = (key) => (reads.push(key), get(key));
      const env = { ASSETS: fakeAssets({}), DATA: bucket, DB: fakeD1(), APP_URL: "https://50bar.app" };
      const hours = [{ time: "2026-10-30T10:00", seaLevelM: 0.4, currentVelocityMs: 0.2, currentDirectionDeg: 90 }];
      const { marineCacheName } = await import("./marine");
      const key = `marine-cache/${marineCacheName(4, 73)}`;
      const recent = Date.now() - 60 * 60 * 1000;
      await bucket.put(key, JSON.stringify({ fetchedAt: recent, hours }));

      // A worker that does not know its domain keeps no edge copy (appSetting falls back to the process env).
      vi.stubEnv("APP_URL", "");
      newRequest({ ...env, APP_URL: undefined } as unknown as WorkerEnv);
      expect(await (await import("./marine")).fetchMarine(4, 73)).toMatchObject({ ok: true, fetchedAt: recent });
      await Promise.all(background);
      expect(edge.entries.size).toBe(0);
      reads.length = 0;
      vi.resetModules();

      newRequest(env);
      expect(await (await import("./marine")).fetchMarine(4, 73)).toMatchObject({ ok: true, fetchedAt: recent });
      expect(reads).toEqual([key]);
      await Promise.all(background);
      expect([...edge.entries.keys()]).toEqual([`https://50bar.app/__r2-copy/marine-cache/${encodeURIComponent(marineCacheName(4, 73))}`]);

      // A fresh isolate in the same data centre: the edge copy answers, R2 is not read.
      vi.resetModules();
      newRequest(env);
      expect(await (await import("./marine")).fetchMarine(4, 73)).toMatchObject({ ok: true, fetchedAt: recent });
      expect(reads).toEqual([key]);

      // An edge copy past the TTL is not used while R2 may hold a newer series: R2 is read before the answer (once),
      // its series replaces the edge copy, and Open-Meteo is not asked. The map's list was built from such copies up
      // to 24 h old while the site page showed R2's.
      const old = Date.now() - 20 * 60 * 60 * 1000;
      for (const url of edge.entries.keys()) edge.entries.set(url, JSON.stringify({ fetchedAt: old, hours }));
      vi.resetModules();
      newRequest(env);
      expect(await (await import("./marine")).fetchMarine(4, 73)).toMatchObject({ ok: true, fetchedAt: recent, stale: false });
      await Promise.all(background);
      expect(reads).toEqual([key, key]);
      expect(seriesRequests(fetch as unknown as ReturnType<typeof vi.fn>)).toBe(0);
      vi.resetModules();
      newRequest(env);
      expect(await (await import("./marine")).fetchMarine(4, 73)).toMatchObject({ ok: true, fetchedAt: recent });
      expect(reads).toEqual([key, key]);

      // When R2 is older than a missed SMOC run (its refreshes have been failing), that series is still served, but
      // marked stale.
      const missed = Date.now() - 32 * 60 * 60 * 1000;
      await bucket.put(key, JSON.stringify({ fetchedAt: missed, hours }));
      for (const url of edge.entries.keys()) edge.entries.set(url, JSON.stringify({ fetchedAt: missed, hours }));
      vi.resetModules();
      newRequest(env);
      expect(await (await import("./marine")).fetchMarine(4, 73)).toMatchObject({ ok: true, fetchedAt: missed, stale: true });
      await Promise.all(background);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("reads a point past the TTL from the edge and R2 once per clock hour, however often it is asked", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-10-30T06:10:00Z") });
    const edge = fakeEdgeCache();
    let edgeMatches = 0;
    vi.stubGlobal("caches", { default: { match: (url: string) => (edgeMatches++, edge.match(url)), put: edge.put.bind(edge) } });
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
    try {
      const bucket = fakeBucket();
      const reads: string[] = [];
      const get = bucket.get.bind(bucket);
      bucket.get = (key) => (reads.push(key), get(key));
      const env = { ASSETS: fakeAssets({}), DATA: bucket, DB: fakeD1(), APP_URL: "https://50bar.app" };
      const hours = [{ time: "2026-10-30T10:00", seaLevelM: 0.4, currentVelocityMs: 0.2, currentDirectionDeg: 90 }];
      const { marineCacheName } = await import("./marine");
      const key = `marine-cache/${marineCacheName(4, 73)}`;
      // After an outage: R2 and the edge both hold a series past the TTL, older than a missed SMOC run.
      const old = Date.now() - 32 * 60 * 60 * 1000;
      await bucket.put(key, JSON.stringify({ fetchedAt: old, hours }));
      vi.resetModules();
      newRequest(env);
      const { fetchMarine } = await import("./marine");
      expect(await fetchMarine(4, 73)).toMatchObject({ ok: true, fetchedAt: old, stale: true });
      await Promise.all(background);
      edgeMatches = 0;
      reads.length = 0;
      // The next request asks for the point one after another, as a channel's lenders do: R2 was read a moment ago.
      newRequest(env);
      for (let ask = 0; ask < 5; ask += 1) expect(await fetchMarine(4, 73)).toMatchObject({ ok: true, fetchedAt: old });
      expect(edgeMatches).toBe(0);
      expect(reads).toEqual([]);
      await Promise.all(background);
      // Still 06:40: nothing is read. From 07:00, after the warm-up at :50, the edge and R2 are read again, once each.
      vi.setSystemTime(Date.parse("2026-10-30T06:40:00Z"));
      // (Only the refresh behind the response reads R2 now, Open-Meteo being down; the page reads neither.)
      newRequest(env);
      expect(await fetchMarine(4, 73)).toMatchObject({ ok: true, fetchedAt: old });
      expect(edgeMatches).toBe(0);
      await Promise.all(background);
      reads.length = 0;
      vi.setSystemTime(Date.parse("2026-10-30T07:01:00Z"));
      newRequest(env);
      for (let ask = 0; ask < 5; ask += 1) expect(await fetchMarine(4, 73)).toMatchObject({ ok: true, fetchedAt: old });
      expect(edgeMatches).toBe(1);
      expect(reads).toEqual([key]);
      await Promise.all(background);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("leaves a series due by the day's turn to the warm-up, and refreshes it behind a page once the warm-up missed it", async () => {
    // 00:30 Maldives time; R2 holds a series fetched at 23:30 that holds the newest SMOC run.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 16, 19, 30) });
    const series: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = String(input);
        if (url.includes("/static/meta.json")) return new Response(JSON.stringify({ last_run_availability_time: Date.UTC(2026, 11, 16, 5, 50) / 1000 }));
        series.push(url);
        return new Response(
          JSON.stringify({
            hourly_units: { ocean_current_velocity: "m/s" },
            hourly: { time: ["2026-12-17T00:00"], sea_level_height_msl: [0.5], ocean_current_velocity: [0.3], ocean_current_direction: [80] },
          }),
        );
      }),
    );
    try {
      const bucket = fakeBucket();
      // AUTH_SECRET set: the warm-up can run, so a page leaves it the first 75 minutes.
      const env = { ASSETS: fakeAssets({}), DATA: bucket, DB: fakeD1(), APP_URL: "https://50bar.app", AUTH_SECRET: "secret" };
      const hours = [{ time: "2026-12-16T23:00", seaLevelM: 0.4, currentVelocityMs: 0.2, currentDirectionDeg: 90 }];
      vi.resetModules();
      const { fetchMarine, marineCacheName } = await import("./marine");
      const fetchedAt = Date.UTC(2026, 11, 16, 18, 30);
      await bucket.put(`marine-cache/${marineCacheName(4.2, 73.2)}`, JSON.stringify({ fetchedAt, hours }));
      newRequest(env);
      expect(await fetchMarine(4.2, 73.2)).toMatchObject({ ok: true, fetchedAt });
      await Promise.all(background);
      // The warm-up at :50 brings the next day's window in: a page does not refresh it before then.
      expect(series).toHaveLength(0);
      // 01:20, and the warm-up has not refreshed it: the page gets the copy it has, and the refresh runs behind it.
      vi.setSystemTime(Date.UTC(2026, 11, 16, 20, 20));
      newRequest(env);
      expect(await fetchMarine(4.2, 73.2)).toMatchObject({ ok: true, fetchedAt });
      await Promise.all(background);
      await vi.waitFor(() => expect(series).toHaveLength(1));
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("waits for a model's run once per request, however many loads ask", async () => {
    // The metadata host hangs: a request waits out one deadline, then goes on without the run.
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    try {
      const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1(), APP_URL: "https://50bar.app" };
      vi.resetModules();
      const { checkModelRunWithin } = await import("./model-runs");
      newRequest(env);
      const started = Date.now();
      expect(await checkModelRunWithin("meteofrance_currents", 60)).toBeNull();
      expect(Date.now() - started).toBeGreaterThanOrEqual(50);
      const later = Date.now();
      expect(await checkModelRunWithin("meteofrance_currents", 60)).toBeNull();
      expect(Date.now() - later).toBeLessThan(30);
      // A new request gets its own wait.
      newRequest(env);
      const next = Date.now();
      expect(await checkModelRunWithin("meteofrance_currents", 60)).toBeNull();
      expect(Date.now() - next).toBeGreaterThanOrEqual(50);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("stops using the edge copy once a request has spent its Cache API budget", async () => {
    const edge = fakeEdgeCache();
    let calls = 0;
    const counted = {
      match: (url: string) => (calls++, edge.match(url)),
      put: (url: string, response: Response) => (calls++, edge.put(url, response)),
    };
    vi.stubGlobal("caches", { default: counted });
    try {
      const { edgeRead, edgeWrite, EDGE_CALLS_PER_REQUEST } = await import("./edge-cache");
      const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1(), APP_URL: "https://50bar.app" };
      newRequest(env);
      edgeWrite("marine-cache/a", "{}", 60);
      await Promise.all(background);
      for (let at = 0; at < EDGE_CALLS_PER_REQUEST + 50; at += 1) await edgeRead("marine-cache/a");
      expect(calls).toBe(EDGE_CALLS_PER_REQUEST);
      // A new request has its own budget.
      newRequest(env);
      expect(await edgeRead("marine-cache/a")).toBe("{}");
      expect(calls).toBe(EDGE_CALLS_PER_REQUEST + 1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not share in-flight promises between requests", async () => {
    const { perRequest } = await import("./cloudflare");
    const env = { ASSETS: fakeAssets({}), DATA: fakeBucket(), DB: fakeD1() };
    const state = perRequest(() => new Map<string, number>());
    newRequest(env);
    const first = state();
    expect(state()).toBe(first);
    newRequest(env);
    expect(state()).not.toBe(first);
  });
});

/** Calls to a fetch spy that asked for a series, leaving out Open-Meteo's model metadata (lib/model-runs.ts). */
function seriesRequests(spy: { mock: { calls: unknown[][] } }): number {
  return spy.mock.calls.filter(([url]) => !String(url).includes("/static/meta.json")).length;
}
