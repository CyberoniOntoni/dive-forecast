import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addReport, addUserSite, findSite, forecastReportsForFlow, forecastReportsForFlows, listMergedSites, mutateStore, readCatalog, readStore, reportPlaceOf, saveRating, setStoreDir, setStorePath } from "./store";
import { diverStats, reportAwards } from "./points";
import { UNSEEDED_ATOLL_ID, type Report, type Site } from "./types";

// The store under test lives in a fresh temp dir per test, never in data/ (CLAUDE.md § Tests layout).
let DATA_DIR = "";
let testFile = "";

beforeEach(() => {
  DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "store-test-"));
  testFile = `.store-test-${crypto.randomUUID()}.json`;
  setStoreDir(DATA_DIR);
  setStorePath(testFile);
});

afterEach(() => {
  setStorePath("store.json");
  setStoreDir(null);
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function sampleReport(id: string): Report {
  return {
    id,
    siteId: "banana-reef",
    time: "2026-09-23T10:00",
    direction: "incoming",
    strength: "mild",
  };
}

function sampleSite(id: string): Site {
  return {
    id,
    name: id,
    atollId: "north-male",
    lat: 4.3,
    lon: 73.5,
    sourceUrl: "user",
  };
}

function tmpLeftovers() {
  return fs.readdirSync(DATA_DIR).filter((name) => /^\.store\..*\.tmp$/.test(name));
}

describe("forecastReportsForFlow", () => {
  it("gives a channel and the pins that show its forecast every report at any of them, and others only their own", async () => {
    const catalogPin = (id: string, extra: Partial<Site> = {}): Site => ({ ...sampleSite(id), sourceUrl: "https://example.com", siteType: "pass", ...extra });
    const channel = catalogPin("channel");
    const follower = catalogPin("garden", { flowFromSiteId: "channel" });
    const other = catalogPin("other");
    const sites = [channel, follower, other];
    for (const [id, siteId] of [["a", "channel"], ["b", "garden"], ["c", "other"]]) {
      await addReport({ ...sampleReport(id), siteId });
    }
    const ids = (site: Site) => forecastReportsForFlow(site, sites).map((report) => report.id).sort();
    expect(ids(channel)).toEqual(["a", "b"]);
    expect(ids(follower)).toEqual(["a", "b"]);
    expect(ids(other)).toEqual(["c"]);
    // For a whole list at once, the same reports in the same order.
    const pin = { ...sampleSite("pin"), sourceUrl: "user", flowFromSiteId: "channel" };
    const list = [...sites, pin];
    expect(forecastReportsForFlows(list, sites)).toEqual(list.map((site) => forecastReportsForFlow(site, sites)));
  });

  it("teaches one forecast with the reports at every dive site in one reef opening, a pin added in the app included", async () => {
    const catalog = readCatalog();
    const inGap = (id: string) => catalog.sites.find((site) => site.id === id)!;
    const thila = inGap("furana-thila");
    // Two pins of one wide opening, one in the next opening, and an app pin beside the first.
    await addUserSite({ ...thila, id: "app-pin", name: "App Kandu", lat: thila.lat + 0.0005, sourceUrl: "user", diverSiteType: "pass" });
    const reports = { a: "furana-thila", b: "furana-north", c: "furana-south", d: "app-pin" };
    for (const [id, siteId] of Object.entries(reports)) await addReport({ ...sampleReport(id), siteId });
    const list = [thila, inGap("furana-north"), inGap("furana-south"), findSite("app-pin")!];
    const taught = forecastReportsForFlows(list, catalog.sites).map((own) => own.map((report) => report.id).sort());
    expect(taught).toEqual([["a", "b", "d"], ["a", "b", "d"], ["c"], ["a", "b", "d"]]);
  });

  it("stops a report teaching any channel once its pin is moved to another opening, and leaves later ones alone", async () => {
    const catalog = readCatalog();
    const at = (id: string) => catalog.sites.find((site) => site.id === id)!;
    const [north, south] = [at("furana-north"), at("furana-south")];
    await addUserSite({ ...north, id: "app-pin", name: "App Kandu", sourceUrl: "user", diverSiteType: "pass" });
    await addReport({ ...sampleReport("before"), siteId: "app-pin", filedAt: "2026-12-10T05:00:00Z" });
    await addReport({ ...sampleReport("after"), siteId: "app-pin", filedAt: "2026-12-12T05:00:00Z" });
    const taught = (site: Site) => forecastReportsForFlow(site, catalog.sites).map((report) => report.id);
    const move = (id: string, from: Site, to: Site, reviewedAt: string) =>
      mutateStore((store) => {
        const spot = ({ lat, lon }: Site) => ({ lat, lon });
        store.pinMoves.push({ id, siteId: "app-pin", userId: "a", createdAt: reviewedAt, reviewedAt, status: "approved", from: spot(from), to: spot(to) });
        Object.assign(store.sites.find((site) => site.id === "app-pin")!, spot(to));
      });
    // Moved within its own opening: nothing changes.
    await move("m0", { ...north, lat: north.lat + 0.0003 }, north, "2026-12-11T04:00:00Z");
    expect(taught(north)).toEqual(["before", "after"]);
    await move("m1", north, south, "2026-12-11T05:00:00Z");
    expect(taught(north)).toEqual([]);
    expect(taught(south)).toEqual(["after"]);
    expect(taught(findSite("app-pin")!)).toEqual(["after"]);
  });
});

describe("readCatalog", () => {
  it("parses the catalog once: a flow or map build reads it for every site", () => {
    expect(readCatalog()).toBe(readCatalog());
  });
});

describe("reportPlaceOf", () => {
  it("counts the dive sites in one reef opening as one place, so a dive at two of them earns once", () => {
    const placeOf = reportPlaceOf();
    expect(placeOf("lankan-caves")).toBe(placeOf("furana-north"));
    expect(placeOf("lankan-caves")).not.toBe(placeOf("furana-south"));
    expect(placeOf("gone")).toBe("gone");
    const report = (id: string, siteId: string, time: string, userId = "a"): Report => ({ id, siteId, time, direction: "incoming", strength: "mild", userId });
    const reports = [
      report("1", "lankan-caves", "2026-12-01T09:00"),
      report("2", "furana-north", "2026-12-01T10:00"),
      report("3", "furana-north", "2026-12-02T10:00", "b"),
    ];
    const awards = reportAwards(reports, placeOf);
    expect(awards.get("2")).toMatchObject({ points: 0, uncounted: "same-dive" });
    expect(awards.get("3")?.reasons).toEqual(["report"]);
    // The atoll still counts: a place is a reef opening's id, which no site has.
    const user = { id: "a", email: "a@x.co", nickname: "Ann", createdAt: "" };
    const [ann] = diverStats(reports, [user], readCatalog().sites, Date.parse("2026-12-15T00:00:00Z"), [], [], placeOf);
    expect(ann).toMatchObject({ reports: 1, sites: 1, atolls: 1 });
  });
});

describe("readStore", () => {
  it("returns an empty store when the file is missing", () => {
    expect(readStore()).toEqual({ reports: [], ratings: [], sites: [], users: [], logins: [], plans: [], flags: [], siteEdits: [], pinMoves: [] });
  });

  it("quarantines truncated JSON and returns an empty store", () => {
    const truncated = '{"reports":[{"id":"r1"';
    fs.writeFileSync(path.join(DATA_DIR, testFile), truncated);
    expect(readStore()).toEqual({ reports: [], ratings: [], sites: [], users: [], logins: [], plans: [], flags: [], siteEdits: [], pinMoves: [] });
    const corrupt = fs.readdirSync(DATA_DIR).filter((name) => name.startsWith(`${testFile}.corrupt.`));
    expect(corrupt).toHaveLength(1);
    expect(fs.readFileSync(path.join(DATA_DIR, corrupt[0]), "utf8")).toBe(truncated);
    expect(fs.existsSync(path.join(DATA_DIR, testFile))).toBe(false);
  });

  it("returns empty store when quarantine rename fails", () => {
    const truncated = '{"reports":[{"id":"r1"';
    fs.writeFileSync(path.join(DATA_DIR, testFile), truncated);
    const renameError = new Error("rename failed");
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw renameError;
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(readStore()).toEqual({ reports: [], ratings: [], sites: [], users: [], logins: [], plans: [], flags: [], siteEdits: [], pinMoves: [] });
      expect(errorSpy).toHaveBeenCalledWith("Failed to quarantine corrupt store file", renameError);
      expect(fs.existsSync(path.join(DATA_DIR, testFile))).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("throws other IO errors", () => {
    fs.mkdirSync(path.join(DATA_DIR, testFile));
    expect(() => readStore()).toThrow();
  });
});

describe("writeStore", () => {
  it("leaves no leftover .store.*.tmp after a write", async () => {
    await addReport(sampleReport("r1"));
    expect(tmpLeftovers()).toEqual([]);
    expect(fs.existsSync(path.join(DATA_DIR, testFile))).toBe(true);
  });
});

describe("mutateStore", () => {
  it("keeps all 15 concurrent addReport calls", async () => {
    const ids = Array.from({ length: 15 }, (_, index) => `r${index}`);
    await Promise.all(ids.map((id) => addReport(sampleReport(id))));
    const stored = readStore()
      .reports.map((report) => report.id)
      .sort();
    expect(stored).toEqual([...ids].sort());
    expect(tmpLeftovers()).toEqual([]);
  });

  it("skips a duplicate user site id", async () => {
    const site = sampleSite("user-pass");
    await addUserSite(site);
    await addUserSite({ ...site, name: "Other" });
    expect(readStore().sites).toEqual([site]);
  });

  it("replaces a rating for the same site, keeping when it was first given", async () => {
    await saveRating({ siteId: "banana-reef", score: 3, updatedAt: "2026-09-23T10:00:00.000Z" });
    await saveRating({ siteId: "banana-reef", score: 5, updatedAt: "2026-09-23T11:00:00.000Z" });
    expect(readStore().ratings).toEqual([
      { siteId: "banana-reef", score: 5, updatedAt: "2026-09-23T11:00:00.000Z", firstRatedAt: "2026-09-23T10:00:00.000Z" },
    ]);
  });
});

describe("listMergedSites atoll for app-added pins", () => {
  it("re-derives a stored pin's atoll from where it sits", async () => {
    const wrong = { ...sampleSite("pin-a"), atollId: "vaavu", lat: 4.2342, lon: 73.534, sourceUrl: "user" };
    // Haa Alif Atoll, which has no seeded outline.
    const far = { ...sampleSite("pin-b"), atollId: "vaavu", lat: 6.95, lon: 72.95, sourceUrl: "user" };
    await addUserSite(wrong);
    await addUserSite(far);
    const merged = listMergedSites();
    expect(merged.find((site) => site.id === "pin-a")?.atollId).toBe("north-male");
    expect(merged.find((site) => site.id === "pin-b")?.atollId).toBe(UNSEEDED_ATOLL_ID);
  });
});

describe("divers' site texts", () => {
  it("lays an approved edit over a catalog site, never a waiting one, and leaves the catalog record alone", async () => {
    const before = findSite("banana-reef")!;
    const edit = (id: string, status: "approved" | "pending", description: string) => ({
      id,
      siteId: "banana-reef",
      userId: "ann",
      createdAt: "2026-11-25T00:00:00Z",
      status,
      changes: { description },
      based: { description: "" },
      ...(status === "approved" ? { reviewedAt: "2026-11-25T01:00:00Z", reviewerId: "mod" } : {}),
    });
    await mutateStore((store) => {
      store.siteEdits.push(edit("e1", "approved", "A sheltered reef."), edit("e2", "pending", "Spam"));
    });
    const after = findSite("banana-reef")!;
    expect(after.description).toBe("A sheltered reef.");
    expect(after.howToDive).toBe(before.howToDive);
    expect(listMergedSites().filter((site) => site.description === "Spam")).toEqual([]);
  });
});
