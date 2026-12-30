import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forecastSite,
  addReport,
  addReportAction,
  addReviewPhoto,
  addSite,
  addSitePhoto,
  getBoatRoute,
  getSiteReviews,
  removeMyRating,
  removeReviewPhoto,
  saveReview,
  submitRating,
  submitSite,
} from "./actions";
import { authSecret, SESSION_COOKIE } from "./auth";
import { signSession } from "./session-token";
import { inwardBearingDeg } from "./bearing";
import { FORECAST_MODEL_VERSION } from "./forecast";
import { marineCacheDir, seawardPoint } from "./marine";
import { seawardKmFor } from "./seaward-floor";
import { clearRingMemo, ringSamples } from "./atoll-ring";
import { alongHeadingFor, clearLagoonMemo, flowSite } from "./load-site";
import { rimForAtoll } from "./rim";
import { findSite, mutateStore, readCatalog, readStore, setStorePath } from "./store";
import { newPhotoId, readPhotoBytes } from "./site-photos";
import { UNSEEDED_ATOLL_ID } from "./types";
import { withdrawSiteEdit } from "./wiki-actions";
import { EDIT_ALREADY_LOOKED_AT } from "./site-wiki-limits";

const DATA_DIR = path.join(process.cwd(), "data");
const LIVE_STORE = path.join(DATA_DIR, "store.json");

/** The request's cookies, as next/headers would read them. */
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
    delete: (name: string) => jar.delete(name),
  }),
  headers: async () => new Headers(),
}));

/** Signs a diver in, adding them to the store first: a session whose diver is not there no longer counts. */
async function signInAs(userId: string, nickname = userId) {
  await mutateStore((store) => {
    if (!store.users.some((user) => user.id === userId)) {
      store.users.push({ id: userId, email: `${userId}@example.com`, nickname, createdAt: "2026-09-01T00:00:00Z", acceptedTermsAt: "2026-09-01T00:00:00Z" });
    }
  });
  jar.set(SESSION_COOKIE, await signSession({ userId, nickname, issuedAt: Date.now() }, authSecret()!));
}

let testFile = "";
let liveSnapshot: string | null = null;

/** The machine's own store, which no test may touch; null where there is none (it is not in the repo). */
function liveStore(): string | null {
  return fs.existsSync(LIVE_STORE) ? fs.readFileSync(LIVE_STORE, "utf8") : null;
}

beforeEach(async () => {
  // The day after the fixture reports' dives, so they are inside the reporting window (REPORT_MAX_AGE_DAYS).
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-28T00:00:00Z") });
  liveSnapshot = liveStore();
  testFile = `.store-test-${crypto.randomUUID()}.json`;
  setStorePath(testFile);
  jar.clear();
  await signInAs("diver-1");
});

afterEach(() => {
  vi.useRealTimers();
  for (const name of fs.readdirSync(DATA_DIR)) {
    // Only this process's temp files: another test file's worker may be mid-write to its own.
    const ownTmp = name.startsWith(`.store.${process.pid}.`) && name.endsWith(".tmp");
    if (name === testFile || name.startsWith(`${testFile}.corrupt.`) || ownTmp) {
      fs.rmSync(path.join(DATA_DIR, name), { recursive: true, force: true });
    }
  }
  setStorePath("store.json");
  expect(liveStore()).toBe(liveSnapshot);
});

function addSiteUnknown(input: unknown) {
  return addSite(input as { name: string; lat: number; lon: number });
}

async function rejection(run: Promise<unknown>): Promise<unknown> {
  try {
    await run;
  } catch (error) {
    return error;
  }
  throw new Error("expected rejection");
}

describe("addSite", () => {
  it("rejects null and an empty object without TypeError", async () => {
    // C4
    const fromNull = await rejection(addSiteUnknown(null));
    const fromEmpty = await rejection(addSiteUnknown({}));
    expect(fromNull).toBeInstanceOf(Error);
    expect(fromNull).not.toBeInstanceOf(TypeError);
    expect(fromEmpty).toBeInstanceOf(Error);
    expect(fromEmpty).not.toBeInstanceOf(TypeError);
  });

  it("gives back the same diver's site sent again, and refuses it with other details", async () => {
    const first = await addSite({ name: "Twice Reef", lat: 4.3, lon: 73.5, howToDive: "Drop north.", rating: 4 });
    const again = await addSite({ name: "twice  reef ", lat: 4.30001, lon: 73.5, howToDive: "Drop north.", rating: 4 });
    expect(again.id).toBe(first.id);
    expect(readStore().sites).toHaveLength(1);
    expect(await submitSite({ name: "Twice Reef", lat: 4.3, lon: 73.5, howToDive: "Drop south." })).toEqual({
      ok: false,
      error: "You already added Twice Reef here. Open its page to change it.",
    });
    // Another spot, or another diver, is another site.
    await addSite({ name: "Twice Reef", lat: 4.32, lon: 73.5 });
    await signInAs("diver-2");
    await addSite({ name: "Twice Reef", lat: 4.3, lon: 73.5, howToDive: "Drop north." });
    expect(readStore().sites).toHaveLength(3);
  });

  it("rejects a 5000-character name", async () => {
    // C4
    await expect(addSite({ name: "n".repeat(5000), lat: 4.3, lon: 73.5 })).rejects.toThrow();
  });

  it("puts a name on one line, without control characters or bidi overrides", async () => {
    const site = await addSite({ name: " Manta\r\nPoint\u202e  Reef\u0007 ", lat: 4.2342, lon: 73.534 });
    expect(site.name).toBe("Manta Point Reef");
    await expect(addSite({ name: "\n\u202e\t", lat: 4.2342, lon: 73.534 })).rejects.toThrow("Site name is required");
  });

  it("rejects latitude 85 and longitude 150 with Maldives-bounds wording", async () => {
    // C4
    await expect(addSite({ name: "North", lat: 85, lon: 73.5 })).rejects.toThrow(/Maldives.*bounds/i);
    await expect(addSite({ name: "East", lat: 4.3, lon: 150 })).rejects.toThrow(/Maldives.*bounds/i);
  });
});

describe("addSite atoll matching", () => {
  it("puts a pin on a seeded reef in that atoll", async () => {
    const site = await addSite({ name: "Test Reef", lat: 4.2342, lon: 73.534 });
    expect(site.atollId).toBe("north-male");
  });

  it("marks a pin in an unseeded atoll instead of assigning a far atoll", async () => {
    // Haa Alif Atoll: over 100 km from Raa, the nearest seeded atoll.
    const site = await addSite({ name: "Haa Alif Test", lat: 6.95, lon: 72.95 });
    expect(site.atollId).toBe(UNSEEDED_ATOLL_ID);
  });
});

/** The smallest byte string cleanJpeg takes, with an EXIF segment for it to drop. */
function tinyJpeg(): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe1, 0x00, 0x06, 0x45, 0x78, 0x69, 0x66,
    0xff, 0xc0, 0x00, 0x0b, 8, 0, 1, 0, 1, 1, 1, 0x11, 0,
    0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0,
    0x12, 0x34,
    0xff, 0xd9,
  ]);
}

function photoForm(bytes: Uint8Array = tinyJpeg()): FormData {
  const form = new FormData();
  form.append("photo", new Blob([bytes as BlobPart], { type: "image/jpeg" }), "photo.jpg");
  return form;
}

describe("addSite details", () => {
  it("saves the diver's kind, depths and notes on the pin, and their rating, without setting the forecast's type", async () => {
    const site = await addSite({
      name: "Detail Thila",
      lat: 4.2342,
      lon: 73.534,
      diverSiteType: "lagoon",
      diveTopM: "8",
      diveMaxM: "24",
      howToDive: "Drop on the north side.",
      rating: 4,
    });
    expect(site).toMatchObject({ diverSiteType: "lagoon", diveTopM: 8, diveMaxM: 24, howToDive: "Drop on the north side." });
    expect(site.siteType).toBeUndefined();
    expect(findSite(site.id)?.howToDive).toBe("Drop on the north side.");
    expect((await getSiteReviews(site.id)).summary).toEqual({ average: 4, count: 1, mine: 4 });
  });

  it("saves nothing when a detail or the rating is bad, and submitSite says why", async () => {
    const result = await submitSite({ name: "Bad Depth", lat: 4.2342, lon: 73.534, diveTopM: 30, diveMaxM: 10 });
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/shallowest/) });
    await expect(addSite({ name: "Bad Rating", lat: 4.2342, lon: 73.534, rating: 6 })).rejects.toThrow(/Rating/);
    expect(readStoreSites()).toEqual([]);
  });
});

function readStoreSites(): unknown[] {
  const file = path.join(DATA_DIR, testFile);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).sites : [];
}

describe("addSitePhoto", () => {
  it("saves a JPEG for the adder without its EXIF, and lists it on the site", async () => {
    const site = await addSite({ name: "Photo Reef", lat: 4.2342, lon: 73.534 });
    const result = await addSitePhoto(site.id, photoForm());
    if (!result.ok) throw new Error(result.error);
    expect(result.url).toBe(`/site-photos/${site.id}/${result.photo.id}.jpg`);
    expect(findSite(site.id)?.photos).toEqual([result.photo]);
    const saved = await readPhotoBytes(site.id, result.photo.id);
    expect(saved?.length).toBe(tinyJpeg().length - 8);
  });

  it("takes a photo sent again after its answer was lost as the one already saved, on a full site too", async () => {
    const keyed = (key: string) => {
      const form = photoForm();
      form.append("key", key);
      return form;
    };
    const site = await addSite({ name: "Retry Reef", lat: 4.2342, lon: 73.534 });
    const keys = Array.from({ length: 6 }, () => crypto.randomUUID());
    const first = await addSitePhoto(site.id, keyed(keys[0]));
    for (const key of keys.slice(1)) await addSitePhoto(site.id, keyed(key));
    expect(await addSitePhoto(site.id, keyed(keys[0]))).toEqual(first);
    expect(findSite(site.id)?.photos).toHaveLength(6);
    if (!first.ok) throw new Error(first.error);
    expect(await readPhotoBytes(site.id, first.photo.id)).not.toBeNull();
  });

  it("keeps a site's photo when the same picture is refused for, or taken off, the diver's review", async () => {
    const site = await addSite({ name: "Twice Pictured Reef", lat: 4.2342, lon: 73.534 });
    const key = crypto.randomUUID();
    const send = () => {
      const form = photoForm();
      form.append("key", key);
      return form;
    };
    const kept = await addSitePhoto(site.id, send());
    if (!kept.ok) throw new Error(kept.error);
    // Not rated yet: refused, and its file dropped again.
    expect((await addReviewPhoto(site.id, send())).ok).toBe(false);
    expect(await readPhotoBytes(site.id, kept.photo.id)).not.toBeNull();
    await submitRating(site.id, 5);
    const reviewed = await addReviewPhoto(site.id, send());
    if (!reviewed.ok) throw new Error(reviewed.error);
    await removeReviewPhoto(site.id, reviewed.photo.id);
    expect(await readPhotoBytes(site.id, kept.photo.id)).not.toBeNull();
  });

  it("keeps a photo's file when saving its record fails, since a retry may be about to use it", async () => {
    const site = await addSite({ name: "Shaky Reef", lat: 4.2342, lon: 73.534 });
    const key = crypto.randomUUID();
    const form = photoForm();
    form.append("key", key);
    const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    expect((await addSitePhoto(site.id, form)).ok).toBe(false);
    rename.mockRestore();
    expect(await readPhotoBytes(site.id, await newPhotoId(site.id, "diver-1", key))).not.toBeNull();
  });

  it("refuses another diver, a catalog site, a non-JPEG and a seventh photo", async () => {
    const site = await addSite({ name: "Busy Reef", lat: 4.2342, lon: 73.534 });
    expect(await addSitePhoto(site.id, photoForm(new Uint8Array([0x89, 0x50, 0x4e, 0x47])))).toEqual({
      ok: false,
      error: "That photo is not a JPEG.",
    });
    const catalogId = readCatalog().sites[0].id;
    expect((await addSitePhoto(catalogId, photoForm())).ok).toBe(false);
    for (let index = 0; index < 6; index += 1) expect((await addSitePhoto(site.id, photoForm())).ok).toBe(true);
    expect(await addSitePhoto(site.id, photoForm())).toEqual({ ok: false, error: "A site can have at most 6 photos." });

    await signInAs("diver-2");
    const other = await addSitePhoto(site.id, photoForm());
    expect(other).toEqual({ ok: false, error: "Only the diver who added this site can add photos." });
  });
});

describe("addReport", () => {
  it("saves the way the diver meant when the site's heading has turned round since the form loaded", async () => {
    // A wall: its heading comes from the outline, so no forecast is needed.
    const catalog = readCatalog();
    const heading = (id: string) => alongHeadingFor(findSite(id)!, catalog.sites, catalog.atolls.find((atoll) => atoll.id === findSite(id)!.atollId));
    const wall = catalog.sites.find((site) => site.siteType === "outer-reef" && heading(site.id) != null)!;
    const now = heading(wall.id)!;
    const file = (time: string, shown: unknown) =>
      addReport({ siteId: wall.id, time, direction: "incoming", strength: "mild", heading: shown }).then((report) => report.direction);
    expect(await file("2026-09-27T06:00", now)).toBe("incoming");
    expect(await file("2026-09-27T08:00", (now + 170) % 360)).toBe("outgoing");
    expect(await file("2026-09-27T10:00", undefined)).toBe("incoming");
    expect(await file("2026-09-27T12:00", "north")).toBe("incoming");

    // A first send whose answer was lost, saved before the heading turned: sent again, it is still the same report.
    await mutateStore((store) => {
      const saved = store.reports.find((report) => report.time === "2026-09-27T06:00")!;
      saved.alongHeadingDeg = Math.round((now + 180) % 360);
    });
    await expect(file("2026-09-27T06:00", (now + 180) % 360)).rejects.toThrow("already saved");
    // From an app version that sends no heading too.
    await expect(file("2026-09-27T06:00", undefined)).rejects.toThrow("already saved");
  });

  it("keeps the heading the form showed when the forecast that gives it is down", async () => {
    vi.stubGlobal("fetch", async () => new Response("down", { status: 503 }));
    const lagoon = readCatalog().sites.find((site) => site.id === "banana-reef")!;
    const report = await addReport({ siteId: lagoon.id, time: "2026-09-27T06:00", direction: "incoming", strength: "mild", heading: 180 });
    expect(report).toMatchObject({ direction: "incoming", alongHeadingDeg: 180 });
  });

  it("saves no heading for a form that showed in and out", async () => {
    const catalog = readCatalog();
    const wall = catalog.sites.find((site) => site.siteType === "outer-reef")!;
    const report = await addReport({ siteId: wall.id, time: "2026-09-27T06:00", direction: "incoming", strength: "mild", heading: null });
    expect(report.direction).toBe("incoming");
    expect(report.alongHeadingDeg).toBeUndefined();
  });

  it("rejects null with Error and not TypeError", async () => {
    const fromNull = await rejection(addReport(null));
    expect(fromNull).toBeInstanceOf(Error);
    expect(fromNull).not.toBeInstanceOf(TypeError);
  });
});

/** Where a catalog site's marine series is fetched: its channel's seaward sample point, as the app resolves it. */
function samplePointFor(siteId: string): { lat: number; lon: number } {
  const catalog = readCatalog();
  const site = flowSite(catalog.sites.find((item) => item.id === siteId)!, catalog.sites);
  const atoll = catalog.atolls.find((item) => item.id === site.atollId)!;
  const bearing = inwardBearingDeg(site, catalog.sites, { lat: atoll.oceanLat, lon: atoll.oceanLon }, rimForAtoll(atoll));
  return seawardPoint(site.lat, site.lon, bearing, seawardKmFor(site.id));
}

/**
 * Writes a semidiurnal tide of `count` hours from `start` at a site's sample point into the test marine cache, under
 * `prefix` ("" for the week's series, "past_" for the long past window).
 */
function seedSyntheticSeries(siteId: string, prefix: string, start: string, count: number, fetchedAt = Date.now()): void {
  const point = samplePointFor(siteId);
  fs.mkdirSync(marineCacheDir(), { recursive: true });
  fs.writeFileSync(
    path.join(marineCacheDir(), `${prefix}${point.lat.toFixed(4)}_${point.lon.toFixed(4)}.`),
    JSON.stringify({ fetchedAt, hours: syntheticHours(start, count) }),
  );
}

/** The same synthetic tide at every ring sample round a site's atoll, so the site has a ring level (atoll-ring.ts). */
function seedRing(siteId: string, prefix: string, start: string, count: number): string[] {
  const catalog = readCatalog();
  const atoll = catalog.atolls.find((item) => item.id === findSite(siteId)!.atollId)!;
  clearRingMemo();
  return ringSamples(rimForAtoll(atoll)!).map((sample) => {
    const file = path.join(marineCacheDir(), `${prefix}${sample.seaward.lat.toFixed(4)}_${sample.seaward.lon.toFixed(4)}.`);
    fs.writeFileSync(file, JSON.stringify({ fetchedAt: Date.now(), hours: syntheticHours(start, count) }));
    return file;
  });
}

/** A semidiurnal tide of `count` hours from `start` (Maldives wall clock). */
function syntheticHours(start: string, count: number) {
  const startMs = Date.parse(`${start}:00Z`);
  return Array.from({ length: count }, (_, index) => ({
    time: new Date(startMs + index * 3_600_000).toISOString().slice(0, 16),
    seaLevelM: 0.5 * Math.sin((2 * Math.PI * index) / 12.42),
    currentVelocityMs: 0.2,
    currentDirectionDeg: 270,
  }));
}

/** A fetch that answers only long-past-window requests, with the synthetic tide from `start`, and counts them. */
function pastWindowFetch(start: string, count: number) {
  const hours = syntheticHours(start, count);
  const body = {
    hourly_units: { ocean_current_velocity: "m/s" },
    hourly: {
      time: hours.map((hour) => hour.time),
      sea_level_height_msl: hours.map((hour) => hour.seaLevelM),
      ocean_current_velocity: hours.map((hour) => hour.currentVelocityMs),
      ocean_current_direction: hours.map((hour) => hour.currentDirectionDeg),
    },
  };
  return vi.fn(async (url: string | URL | Request) => {
    if (!String(url).includes(`past_days=16`)) throw new Error("Network is disabled in tests");
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
}

/** Puts a site's committed benchmark fixture in the test marine cache, under the name the cache reader looks for. */
function seedMarineCache(siteId: string): void {
  const point = samplePointFor(siteId);
  const fixtureName = `${point.lat.toFixed(4)}_${point.lon.toFixed(4)}.json`;
  const fixture = JSON.parse(
    fs.readFileSync(path.join(DATA_DIR, "benchmark-marine-cache", fixtureName), "utf8"),
  ) as { hours: unknown[] };
  fs.mkdirSync(marineCacheDir(), { recursive: true });
  // The live cache reader strips letters from its file names, so its files have no extension.
  fs.writeFileSync(
    path.join(marineCacheDir(), fixtureName.replace(/[^0-9.+_-]/g, "")),
    JSON.stringify({ fetchedAt: Date.now(), hours: fixture.hours }),
  );
}

describe("addReport saves the prediction", () => {
  it("stores what the page showed and what the model alone said for the report hour", async () => {
    seedMarineCache("kandooma-thila");
    const report = await addReport({
      siteId: "kandooma-thila",
      time: "2026-09-27T08:00",
      direction: "incoming",
      strength: "strong",
    });
    expect(report.predicted).toBeDefined();
    expect(report.predicted?.modelVersion).toBe(FORECAST_MODEL_VERSION);
    expect(report.predicted?.bearingDeg).toBe(297);
    expect(report.predicted?.bearingSource).toBe("rim-derived");
    expect(report.predicted?.shown.direction).toMatch(/^(incoming|outgoing)$/);
    expect(report.predicted?.modelOnly).not.toBeNull();
    expect(report.predicted?.issuedAt).toEqual(expect.any(Number));
    // The day's tide range is saved beside the slope window, so the report can be graded after it leaves the series.
    expect(report.slopeWindowM).toHaveLength(13);
    expect(report.rangeM).toEqual(expect.any(Number));
    expect(report.throughflowM).toEqual(expect.any(Number));
  });

  it("the modelOnly prediction ignores earlier reports; the shown one may not", async () => {
    seedMarineCache("kandooma-thila");
    const first = await addReport({ siteId: "kandooma-thila", time: "2026-09-27T08:00", direction: "incoming", strength: "strong" });
    // A second diver at the same hour: not the same report filed twice, which is refused.
    const second = await addReport({ siteId: "kandooma-thila", time: "2026-09-27T08:00", direction: "incoming", strength: "mild" });
    expect(second.predicted?.modelOnly).toEqual(first.predicted?.modelOnly);
  });

  it("a back-dated report's shown prediction uses only reports from before its dive", async () => {
    seedMarineCache("kandooma-thila");
    // Later dives filed first. They must not tune the forecast for an earlier dive filed after them.
    for (let index = 0; index < 3; index += 1) {
      // Three divers a minute apart; the identical report filed again would be refused as a double submission.
      await addReport({ siteId: "kandooma-thila", time: `2026-09-27T14:0${index}`, direction: "outgoing", strength: "too_strong" });
    }
    const backDated = await addReport({ siteId: "kandooma-thila", time: "2026-09-27T06:00", direction: "incoming", strength: "mild" });
    expect(backDated.predicted?.modelOnly).not.toBeNull();
    expect(backDated.predicted?.shown).toEqual({ ...backDated.predicted!.modelOnly, confidence: "low" });
  });

  it("reads a late report's tide from the long past window and marks its prediction a hindcast", async () => {
    // The week's series as fetched on 27 Sep (one past day), and the long past window from 11 Sep.
    seedSyntheticSeries("kandooma-thila", "", "2026-09-26T00:00", 8 * 24);
    seedSyntheticSeries("kandooma-thila", "past_", "2026-09-11T00:00", 19 * 24);
    // Eight days back: long gone from the week's series, inside the 14-day reporting window.
    const late = await addReport({ siteId: "kandooma-thila", time: "2026-09-20T08:00", direction: "incoming", strength: "strong" });
    expect(late.slopeWindowM).toHaveLength(13);
    expect(late.slopeWindowM?.every((slope) => typeof slope === "number")).toBe(true);
    expect(late.slopeM).toEqual(expect.any(Number));
    expect(late.rangeM).toEqual(expect.any(Number));
    expect(late.predicted?.hindcast).toBe(true);
    expect(late.predicted?.modelOnly).not.toBeNull();
    // A dive the week's series still holds whole keeps the forecast it had, not a hindcast.
    const fresh = await addReport({ siteId: "kandooma-thila", time: "2026-09-27T20:00", direction: "incoming", strength: "strong" });
    expect(fresh.slopeWindowM?.every((slope) => typeof slope === "number")).toBe(true);
    expect(fresh.predicted).toBeDefined();
    expect(fresh.predicted?.hindcast).toBeUndefined();
  });

  it("keeps a channel dive from yesterday morning on the week's series, which has its tide and its solved flow back to its start", async () => {
    seedSyntheticSeries("kandooma-thila", "", "2026-09-26T00:00", 8 * 24);
    seedSyntheticSeries("kandooma-thila", "past_", "2026-09-11T00:00", 19 * 24);
    const ring = [
      ...seedRing("kandooma-thila", "", "2026-09-26T00:00", 8 * 24),
      ...seedRing("kandooma-thila", "past_", "2026-09-11T00:00", 19 * 24),
    ];
    try {
      // The week's series starts at midnight on the 26th: the dive's window, 04:00 to 16:00, is in it whole.
      const morning = await addReport({ siteId: "kandooma-thila", time: "2026-09-26T10:00", direction: "incoming", strength: "strong" });
      expect(morning.slopeWindowM?.every((slope) => typeof slope === "number")).toBe(true);
      expect(morning.headWindowM).toHaveLength(13);
      expect(morning.headWindowM?.every((head) => typeof head === "number")).toBe(true);
      expect(morning.predicted?.hindcast).toBeUndefined();
    } finally {
      for (const file of ring) fs.rmSync(file, { force: true });
      clearRingMemo();
      clearLagoonMemo();
    }
  });

  it("keeps a dive from yesterday morning on the week's series where no head is saved", async () => {
    // No ring level round the atoll: the harmonic tide is the whole of what is saved, and it reaches back to 04:00.
    clearRingMemo();
    clearLagoonMemo();
    seedSyntheticSeries("kandooma-thila", "", "2026-09-26T00:00", 8 * 24);
    const fetchSpy = pastWindowFetch("2026-09-11T00:00", 19 * 24);
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const morning = await addReport({ siteId: "kandooma-thila", time: "2026-09-26T10:00", direction: "incoming", strength: "strong" });
      expect(morning.slopeWindowM?.every((slope) => typeof slope === "number")).toBe(true);
      expect(morning.headWindowM ?? null).toBeNull();
      expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("past_days=16"))).toBe(false);
      expect(morning.predicted?.hindcast).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refreshes a long past window cached days ago before reading a late report's tide from it", async () => {
    seedSyntheticSeries("kandooma-thila", "", "2026-09-26T00:00", 8 * 24);
    // Fetched on 16 Sep, so it ends on 18 Sep: before the dive. Nothing warms the past window.
    const fetchedAt = Date.parse("2026-09-16T00:00:00Z");
    seedSyntheticSeries("kandooma-thila", "past_", "2026-08-31T00:00", 18 * 24, fetchedAt);
    // Its atoll's ocean point too, which a stale site series falls back to.
    const atoll = readCatalog().atolls.find((item) => item.id === findSite("kandooma-thila")!.atollId)!;
    fs.writeFileSync(
      path.join(marineCacheDir(), `past_${atoll.oceanLat.toFixed(4)}_${atoll.oceanLon.toFixed(4)}.`),
      JSON.stringify({ fetchedAt, hours: syntheticHours("2026-08-31T00:00", 18 * 24) }),
    );
    const fetchSpy = pastWindowFetch("2026-09-11T00:00", 19 * 24);
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const late = await addReport({ siteId: "kandooma-thila", time: "2026-09-20T08:00", direction: "incoming", strength: "strong" });
      expect(fetchSpy).toHaveBeenCalled();
      expect(late.slopeWindowM?.every((slope) => typeof slope === "number")).toBe(true);
      expect(late.predicted?.hindcast).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not try the long past window for a recent dive whose window has a gap in the series", async () => {
    // The week's series with one hour missing two hours after the dive: the past window would not fill it. (A missing
    // sea level alone leaves no gap since model 45: the harmonic tide is known at every hour.)
    seedSyntheticSeries("kandooma-thila", "", "2026-09-26T00:00", 8 * 24);
    const point = samplePointFor("kandooma-thila");
    const file = path.join(marineCacheDir(), `${point.lat.toFixed(4)}_${point.lon.toFixed(4)}.`);
    const cached = JSON.parse(fs.readFileSync(file, "utf8")) as { fetchedAt: number; hours: { time: string; seaLevelM: number | null }[] };
    cached.hours = cached.hours.filter((hour) => hour.time !== "2026-09-27T22:00");
    fs.writeFileSync(file, JSON.stringify(cached));
    const fetchSpy = pastWindowFetch("2026-09-11T00:00", 19 * 24);
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const report = await addReport({ siteId: "kandooma-thila", time: "2026-09-27T20:00", direction: "incoming", strength: "strong" });
      expect(report.slopeWindowM?.some((slope) => slope == null)).toBe(true);
      expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("past_days=16"))).toBe(false);
      expect(report.predicted?.hindcast).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not try the long past window when the week's own fetch failed", async () => {
    // No cache for Banana Reef: the week's fetch fails, so the past window would only wait on the same outage.
    const fetchSpy = pastWindowFetch("2026-09-11T00:00", 19 * 24);
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const report = await addReport({ siteId: "banana-reef", time: "2026-09-27T08:00", direction: "outgoing", strength: "mild" });
      expect(report.slopeWindowM).toBeUndefined();
      expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("past_days=16"))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("still saves the report when there is no ocean data, just without a prediction", async () => {
    // Nothing seeds Banana Reef's cache in this file, and the test setup blocks the network.
    const report = await addReport({ siteId: "banana-reef", time: "2026-09-27T08:00", direction: "outgoing", strength: "mild" });
    expect(report.id).toBeTruthy();
    expect(report.predicted).toBeUndefined();
  });
});

describe("addReportAction", () => {
  it("returns an error state instead of throwing", async () => {
    const state = await addReportAction("", new FormData());
    expect(state).toEqual({ success: false, error: expect.any(String) });
    expect(state.error).toBeTruthy();
  });

  it("returns the points the report earned", async () => {
    const form = new FormData();
    form.set("time", "2026-09-27T08:00");
    form.set("direction", "incoming");
    form.set("strength", "mild");
    const state = await addReportAction("banana-reef", form);
    expect(state.success).toBe(true);
    // Filed long after the dive, at a site nobody had reported: no fresh bonus, a pathfinder one.
    expect(state.award).toMatchObject({ points: 20, reasons: ["report", "pathfinder"] });
  });
});

describe("signing in gates writes", () => {
  it("refuses reports, ratings and new sites from a signed-out visitor", async () => {
    jar.clear();
    const report = { siteId: "banana-reef", time: "2026-09-27T08:00", direction: "outgoing", strength: "mild" };
    await expect(addReport(report)).rejects.toThrow("Sign in first.");
    expect(await submitRating("banana-reef", 4)).toEqual({ ok: false, error: "Sign in first." });
    await expect(addSite({ name: "Test Reef", lat: 4.2342, lon: 73.534 })).rejects.toThrow("Sign in first.");
    const state = await addReportAction("banana-reef", new FormData());
    expect(state.error).toBe("Sign in first.");
  });

  it("refuses a cookie signed with another secret", async () => {
    jar.set(SESSION_COOKIE, await signSession({ userId: "x", nickname: "x", issuedAt: Date.now() }, "other-secret"));
    expect(await submitRating("banana-reef", 4)).toEqual({ ok: false, error: "Sign in first." });
  });

  it("stamps reports and added sites with the diver", async () => {
    const report = await addReport({ siteId: "banana-reef", time: "2026-09-27T08:00", direction: "outgoing", strength: "mild" });
    expect(report.userId).toBe("diver-1");
    const site = await addSite({ name: "Test Reef", lat: 4.2342, lon: 73.534 });
    expect(site.addedBy).toBe("diver-1");
  });

  it("keeps one rating per diver and averages them", async () => {
    expect(await submitRating("banana-reef", 4)).toMatchObject({ ok: true });
    expect(await submitRating("banana-reef", 2)).toMatchObject({ ok: true });
    await signInAs("diver-2");
    expect(await submitRating("banana-reef", 5)).toMatchObject({ ok: true, reviews: { summary: { average: 3.5, count: 2, mine: 5 } } });
    await signInAs("diver-1");
    expect((await getSiteReviews("banana-reef")).summary).toEqual({ average: 3.5, count: 2, mine: 2 });
    jar.clear();
    expect((await getSiteReviews("banana-reef")).summary).toEqual({ average: 3.5, count: 2, mine: null });
  });
});

describe("reviews on any site", () => {
  const siteId = "banana-reef";

  async function withDivers() {
    await mutateStore((store) => {
      for (const id of ["diver-1", "diver-2"]) {
        store.users = store.users.filter((user) => user.id !== id);
        store.users.push({ id, email: `${id}@example.com`, nickname: id.replace("diver-", "Diver "), createdAt: "2026-09-01T00:00:00Z", acceptedTermsAt: "2026-09-01T00:00:00Z" });
      }
    });
  }

  it("lets a diver rate, write, add photos to and remove a review of a catalog site", async () => {
    await withDivers();
    expect(await saveReview(siteId, "Lovely")).toEqual({ ok: false, error: "Rate the site first, then write your review." });
    expect(await addReviewPhoto(siteId, photoForm())).toEqual({ ok: false, error: "Rate the site first, then add your photos." });

    const rated = await submitRating(siteId, 4);
    if (!rated.ok) throw new Error(rated.error);
    expect(rated.reviews.mine).toMatchObject({ score: 4, review: null, photos: [] });

    const written = await saveReview(siteId, "  Sharks at the corner on incoming.\r\n\n\n\nGood vis.  ");
    if (!written.ok) throw new Error(written.error);
    expect(written.reviews.mine?.review).toBe("Sharks at the corner on incoming.\n\nGood vis.");

    const photo = await addReviewPhoto(siteId, photoForm());
    if (!photo.ok) throw new Error(photo.error);
    expect(await readPhotoBytes(siteId, photo.photo.id)).not.toBeNull();
    // Named by a key, a second send is the same photo; the key is not the photo's id, so it cannot reach another's.
    const keyed = photoForm();
    keyed.append("key", photo.photo.id);
    const again = [await addReviewPhoto(siteId, keyed), await addReviewPhoto(siteId, keyed)];
    if (!again[0].ok) throw new Error(again[0].error);
    expect(again[1]).toEqual(again[0]);
    expect(again[0].photo.id).not.toBe(photo.photo.id);
    await removeReviewPhoto(siteId, again[0].photo.id);

    // A new score keeps the text and photos.
    const changed = await submitRating(siteId, 5);
    if (!changed.ok) throw new Error(changed.error);
    expect(changed.reviews.mine).toMatchObject({ score: 5, review: "Sharks at the corner on incoming.\n\nGood vis." });
    expect(changed.reviews.mine?.photos.map((item) => item.id)).toEqual([photo.photo.id]);

    // Another diver sees it in the list, with the nickname, not the email.
    await signInAs("diver-2");
    const seen = await getSiteReviews(siteId);
    expect(seen.mine).toBeNull();
    expect(seen.reviews).toHaveLength(1);
    expect(seen.reviews[0]).toMatchObject({ nickname: "Diver 1", score: 5 });
    expect(JSON.stringify(seen)).not.toContain("example.com");
    // and cannot take its photo off.
    expect(await removeReviewPhoto(siteId, photo.photo.id)).toEqual({ ok: false, error: "That photo is not on your review." });

    await signInAs("diver-1");
    const removed = await removeMyRating(siteId);
    if (!removed.ok) throw new Error(removed.error);
    expect(removed.reviews.mine).toBeNull();
    expect(removed.reviews.summary).toEqual({ average: null, count: 0, mine: null });
    expect(await readPhotoBytes(siteId, photo.photo.id)).toBeNull();
    expect(await removeMyRating(siteId)).toEqual({ ok: false, error: "You have not rated this site." });
    expect((await getSiteReviews(siteId)).summary).toEqual({ average: null, count: 0, mine: null });
  });

  it("keeps the first rating's day through remove and re-rate, with no review carried back", async () => {
    await withDivers();
    await submitRating(siteId, 3);
    await saveReview(siteId, "Meh");
    const first = readStore().ratings.find((rating) => rating.userId === "diver-1")!.firstRatedAt;
    vi.setSystemTime(new Date("2026-10-05T00:00:00Z"));
    await removeMyRating(siteId);
    const again = await submitRating(siteId, 5);
    if (!again.ok) throw new Error(again.error);
    expect(again.reviews.mine).toMatchObject({ score: 5, review: null, photos: [] });
    const row = readStore().ratings.find((rating) => rating.userId === "diver-1")!;
    expect(row.firstRatedAt).toBe(first);
    expect(row.removedAt).toBeUndefined();
  });

  it("lets a diver delete one of their photos, and caps photos per review", async () => {
    await withDivers();
    await submitRating(siteId, 4);
    const ids: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const result = await addReviewPhoto(siteId, photoForm());
      if (!result.ok) throw new Error(result.error);
      ids.push(result.photo.id);
    }
    expect(await addReviewPhoto(siteId, photoForm())).toEqual({ ok: false, error: "A review can have at most 6 photos." });
    const dropped = await removeReviewPhoto(siteId, ids[0]);
    if (!dropped.ok) throw new Error(dropped.error);
    expect(dropped.reviews.mine?.photos.map((photo) => photo.id)).toEqual(ids.slice(1));
    expect(await readPhotoBytes(siteId, ids[0])).toBeNull();
    expect(await removeReviewPhoto(siteId, "../../etc")).toEqual({ ok: false, error: "Unknown photo." });
  });

  it("keeps the daily photo limit when photos or the rating are deleted", async () => {
    await withDivers();
    await submitRating(siteId, 4);
    for (let index = 0; index < 24; index += 1) {
      const result = await addReviewPhoto(siteId, photoForm());
      if (!result.ok) throw new Error(result.error);
      // Delete each straight away: the review never fills, only the day's uploads count.
      const removed = await removeReviewPhoto(siteId, result.photo.id);
      if (!removed.ok) throw new Error(removed.error);
    }
    await removeMyRating(siteId);
    await submitRating(siteId, 4);
    expect(await addReviewPhoto(siteId, photoForm())).toEqual({
      ok: false,
      error: "You can add up to 24 photos a day. Try again tomorrow.",
    });
    vi.setSystemTime(new Date("2026-09-29T00:00:01Z"));
    expect((await addReviewPhoto(siteId, photoForm())).ok).toBe(true);
  });

  it("does not move an older rating's points when its review is written", async () => {
    await withDivers();
    await mutateStore((store) => {
      store.ratings.push({ siteId, score: 4, userId: "diver-1", updatedAt: "2026-08-10T04:00:00Z" });
    });
    await saveReview(siteId, "Written later");
    const row = readStore().ratings.find((rating) => rating.userId === "diver-1")!;
    expect(row.firstRatedAt).toBe("2026-08-10T04:00:00Z");
  });

  it("refuses a signed-out visitor, a bad score, an unknown site and an overlong review", async () => {
    await withDivers();
    for (const score of [0, 3.5, 6]) expect(await submitRating(siteId, score)).toEqual({ ok: false, error: "Pick a rating from 1 to 5." });
    expect(await submitRating("no-such-site", 4)).toEqual({ ok: false, error: "Unknown site." });
    await submitRating(siteId, 4);
    expect(await saveReview(siteId, "x".repeat(1501))).toEqual({ ok: false, error: "A review must be at most 1500 characters." });
    jar.clear();
    expect(await submitRating(siteId, 4)).toEqual({ ok: false, error: "Sign in first." });
    expect(await removeMyRating(siteId)).toEqual({ ok: false, error: "Sign in first." });
    expect(await addReviewPhoto(siteId, photoForm())).toEqual({ ok: false, error: "Sign in first." });
  });
});

describe("addReport guards", () => {
  it("saves when the report was filed", async () => {
    const report = await addReport({ siteId: "banana-reef", time: "2026-09-27T08:00", direction: "outgoing", strength: "mild" });
    expect(Date.parse(report.filedAt ?? "")).toBeGreaterThan(Date.now() - 60_000);
  });

  it("refuses one diver's dive reported again at another dive site in the same reef opening", async () => {
    const dive = { siteId: "furana-thila", time: "2026-09-27T08:00", direction: "incoming", strength: "mild" };
    await addReport(dive);
    await expect(addReport({ ...dive, siteId: "furana-north", time: "2026-09-27T09:00" })).rejects.toThrow("You already reported this dive at Furana Thila.");
    await expect(addReport({ ...dive, siteId: "furana-south", time: "2026-09-27T09:00" })).resolves.toBeTruthy();
  });

  it("names the channel site a pin follows, and says nothing of the opening to the others in it", async () => {
    expect((await forecastSite("kondey-coral-garden")).siteNote).toContain("Kondey");
    expect((await forecastSite("hp-reef")).siteNote).toBeNull();
  });

  it("refuses the same report filed again, but not a different one", async () => {
    const report = { siteId: "banana-reef", time: "2026-09-27T08:00", direction: "outgoing", strength: "mild" };
    await addReport(report);
    await expect(addReport(report)).rejects.toThrow("already saved");
    await expect(addReport({ ...report, strength: "strong" })).resolves.toBeTruthy();
  });

  it("saves a report once when its retry comes in while the first send is still being worked out", async () => {
    const report = { siteId: "banana-reef", time: "2026-09-27T08:00", direction: "outgoing", strength: "mild" };
    const sends = await Promise.allSettled([addReport(report), addReport(report)]);
    expect(sends.map((send) => send.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(readStore().reports.filter((item) => item.siteId === "banana-reef")).toHaveLength(1);
  });

  it("tells the form a retried report is saved, not failed", async () => {
    const form = new FormData();
    for (const [name, value] of Object.entries({ time: "2026-09-27T08:00", direction: "outgoing", strength: "mild" })) form.append(name, value);
    expect((await addReportAction("banana-reef", form)).success).toBe(true);
    expect(await addReportAction("banana-reef", form)).toEqual({ success: true, error: null, already: true });
  });

  it("takes another diver's identical report of the same dive", async () => {
    const report = { siteId: "banana-reef", time: "2026-09-27T08:00", direction: "outgoing", strength: "mild" };
    await addReport(report);
    await signInAs("diver-2");
    await expect(addReport(report)).resolves.toBeTruthy();
    await expect(addReport(report)).rejects.toThrow("already saved");
  });

  it("refuses one diver's dive reported again at the pin that shares its channel's forecast, not another diver's", async () => {
    const dive = { siteId: "kondey-coral-garden", time: "2026-09-27T08:00", direction: "incoming", strength: "mild" };
    await addReport(dive);
    await expect(addReport({ ...dive, siteId: "kondey-kandu", time: "2026-09-27T09:00", strength: "strong" })).rejects.toThrow(
      "You already reported this dive at Coral Garden.",
    );
    // Two hours on is another dive; and another diver's report of the same dive is theirs to make.
    await expect(addReport({ ...dive, siteId: "kondey-kandu", time: "2026-09-27T10:00" })).resolves.toBeTruthy();
    await signInAs("diver-2");
    await expect(addReport({ ...dive, siteId: "kondey-kandu" })).resolves.toBeTruthy();
  });

  it("still refuses the dive at the other pin after a moderator hid the first report", async () => {
    const dive = { siteId: "kondey-coral-garden", time: "2026-09-27T08:00", direction: "incoming", strength: "mild" };
    await addReport(dive);
    await mutateStore((store) => {
      store.reports[0].hiddenAt = "2026-09-27T12:00:00Z";
    });
    await expect(addReport({ ...dive, siteId: "kondey-kandu" })).rejects.toThrow("You already reported this dive at Coral Garden.");
  });

  it("refuses a report a moderator hid when it is sent again", async () => {
    const report = { siteId: "banana-reef", time: "2026-09-27T08:00", direction: "outgoing", strength: "mild" };
    await addReport(report);
    await mutateStore((store) => {
      store.reports[0].hiddenAt = "2026-09-27T12:00:00Z";
    });
    await expect(addReport(report)).rejects.toThrow("already saved");
  });

  it("takes the same report sent again hours later as a retry of one already saved", async () => {
    const report = { siteId: "banana-reef", time: "2026-09-27T09:00", direction: "outgoing", strength: "mild" };
    await addReport(report);
    const file = path.join(DATA_DIR, testFile);
    const stored = JSON.parse(fs.readFileSync(file, "utf8")) as { reports: { filedAt?: string }[] };
    for (const item of stored.reports) item.filedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    fs.writeFileSync(file, JSON.stringify(stored));
    await expect(addReport(report)).rejects.toThrow("already saved");
    await expect(addReport({ ...report, strength: "strong" })).resolves.toBeTruthy();
  });

  it("refuses a dive older than the reporting window, and a time not written the normal way", async () => {
    const report = { siteId: "banana-reef", direction: "outgoing", strength: "mild" };
    await expect(addReport({ ...report, time: "2026-09-13T04:00" })).rejects.toThrow("last 14 days");
    await expect(addReport({ ...report, time: "2026-09-14T06:00" })).resolves.toBeTruthy();
    // Both roll over to real hours, but would be kept as typed, each with a day of its own.
    await expect(addReport({ ...report, time: "2026-09-26T32:00" })).rejects.toThrow("Bad time");
    await expect(addReport({ ...report, time: "2026-08-58T08:00" })).rejects.toThrow("Bad time");
    await expect(addReport({ ...report, time: 5 })).rejects.toThrow("Bad time");
  });

  it("refuses a dive time more than an hour ahead of the site's clock", async () => {
    // Two hours ahead of now in the Maldives: almost always a time entered in the diver's own zone.
    const ahead = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 16);
    await expect(
      addReport({ siteId: "banana-reef", time: ahead, direction: "outgoing", strength: "mild" }),
    ).rejects.toThrow("still ahead in the Maldives");
  });
});

describe("limits on public and gated actions", () => {
  it("lets a diver add up to 10 sites a day", async () => {
    for (let index = 0; index < 10; index += 1) {
      await addSite({ name: `Reef ${index}`, lat: 4.2342 + index / 1000, lon: 73.534 });
    }
    expect((await submitSite({ name: "Reef 11", lat: 4.25, lon: 73.534 })) as { error?: string }).toMatchObject({
      ok: false,
      error: expect.stringContaining("10 sites a day"),
    });
    vi.setSystemTime(new Date("2026-09-29T00:00:01Z"));
    await expect(addSite({ name: "Reef 11", lat: 4.25, lon: 73.534 })).resolves.toBeTruthy();
  });

  it("lets a diver file up to 40 reports a day, by when they were filed", async () => {
    const filedAt = new Date().toISOString();
    await mutateStore((store) => {
      for (let index = 0; index < 40; index += 1) {
        store.reports.push({ id: `r${index}`, siteId: "banana-reef", time: "2026-09-20T08:00", direction: "incoming", strength: "mild", userId: readStore().users[0].id, filedAt });
      }
    });
    const report = { siteId: "banana-reef", time: "2026-09-27T08:00", direction: "outgoing", strength: "mild" };
    await expect(addReport(report)).rejects.toThrow("40 reports a day");
    vi.setSystemTime(new Date("2026-09-29T00:00:01Z"));
    await expect(addReport(report)).resolves.toBeTruthy();
  });

  it("leaves a site the owner hid out of every list", async () => {
    const site = await addSite({ name: "Spam Reef", lat: 4.2342, lon: 73.534 });
    expect(findSite(site.id)).not.toBeNull();
    await mutateStore((store) => {
      store.sites.find((item) => item.id === site.id)!.hidden = true;
    });
    expect(findSite(site.id)).toBeNull();
  });

  it("plans boat routes only from and to the Maldives", async () => {
    await expect(getBoatRoute({ lat: 51.5, lon: -0.1 }, "banana-reef")).rejects.toThrow("Routes start in the Maldives");
    await expect(getBoatRoute({ lat: 4.2, lon: 73.5 }, "40.7,-74")).rejects.toThrow("Bad destination");
  });
});

describe("withdrawSiteEdit", () => {
  it("calls another diver's edit unknown and only the diver's own one a moderator looked at already looked at", async () => {
    const edit = (id: string, userId: string, status: "pending" | "rejected") => ({
      id, siteId: "maaya-thila", userId, createdAt: "2026-09-27T00:00:00Z", status, changes: { description: "New text." }, based: { description: "" },
    });
    await mutateStore((store) => {
      store.siteEdits.push(edit("theirs", "diver-2", "pending"), edit("looked", "diver-1", "rejected"), edit("mine", "diver-1", "pending"));
    });
    expect((await withdrawSiteEdit("theirs")).error).toBe("Unknown edit.");
    expect((await withdrawSiteEdit("nope")).error).toBe("Unknown edit.");
    expect((await withdrawSiteEdit("looked")).error).toBe(EDIT_ALREADY_LOOKED_AT);
    expect((await withdrawSiteEdit("mine")).ok).toBe(true);
    expect(readStore().siteEdits.map((item) => item.id).sort()).toEqual(["looked", "theirs"]);
  });
});
