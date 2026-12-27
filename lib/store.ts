import { distanceKm } from "./geometry";
import fs from "fs";
import path from "path";
import { atollForPin } from "./bearing";
import { flowKey } from "./channels";
import { readOpenings } from "./openings";
import { rimForAtoll, rimWayId } from "./rim";
import { deriveSiteType, followTarget, onRimBand } from "./site-type";
import { perRequest, workerEnv, type WorkerEnv } from "./cloudflare";
import { readDataFile } from "./data-files";
import { countedReports, storeReviewIds } from "./accounts";
import { editedSiteIds, withWikiTexts } from "./site-wiki";

export { countedReports };
import {
  emptyStore,
  GUARD_FAILED,
  loadD1Rows,
  normalizeStore,
  prepareD1,
  readStoreVersion,
  storeChanges,
} from "./store-d1";
import {
  UNSEEDED_ATOLL_ID,
  type Catalog,
  type DivePlan,
  type Rating,
  type Report,
  type Site,
  type SitePhoto,
  type StoreData,
  type LatLon,
  type PinMove,
} from "./types";

const DEFAULT_STORE_FILE = "store.json";
let storeFile = DEFAULT_STORE_FILE;

export function setStorePath(filePath: string) {
  const base = path.basename(filePath);
  if (!base || base === "." || base === "..") {
    throw new Error("Store file must be a name under data/");
  }
  storeFile = base;
}

let storeDir: string | null = null;

/** Tests only: keep the store file in this folder (a temp dir) instead of data/. Null goes back to data/. */
export function setStoreDir(dir: string | null) {
  storeDir = dir;
}

function storeFilePath(): string {
  return path.join(storeDir ?? path.join(process.cwd(), "data"), storeFile);
}

/**
 * The catalog, parsed once per version of the file: a flow or map build asks for it once or more per site, and parsing
 * it each time was the largest part of the build's CPU. Shared by every caller, so nothing may change it in place.
 */
export function readCatalog(): Catalog {
  const raw = readDataFile("sites.json");
  if (parsedCatalog?.raw !== raw) parsedCatalog = { raw, catalog: JSON.parse(raw) as Catalog };
  return parsedCatalog.catalog;
}

let parsedCatalog: { raw: string; catalog: Catalog } | null = null;

/**
 * On a worker: this request's store, as read from D1 by refreshStore (run by every server action) or as this request
 * last wrote it. Per request, so another request's refresh never swaps it mid-render. There is no data/ folder there;
 * the store lives in D1 (lib/store-d1.ts).
 */
const workerSnapshot = perRequest(() => ({ store: null as StoreData | null }));

/**
 * The isolate's last full read of the store, by the store version it was read at. A request first reads the version
 * (one row) and reuses this copy while it matches, so a page view does not read every row of every table. Plain data,
 * never a promise, so sharing it across requests is safe; nothing changes it in place (mutateStore reads afresh).
 * Kept at most ISOLATE_STORE_MAX_MS, in case the database was edited by hand without changing the version.
 */
let isolateStore: { version: string; store: StoreData; readAt: number } | null = null;
const ISOLATE_STORE_MAX_MS = 10 * 60 * 1000;

/** Reads the store from D1 so this request's readStore sees other isolates' writes. Does nothing on Node. */
export async function refreshStore(): Promise<void> {
  const env = workerEnv();
  if (!env) return;
  await prepareD1(env.DB, env.DATA);
  const now = Date.now();
  if (isolateStore && now - isolateStore.readAt < ISOLATE_STORE_MAX_MS) {
    const version = await readStoreVersion(env.DB);
    if (version === isolateStore.version) {
      workerSnapshot().store = isolateStore.store;
      return;
    }
  }
  const { store, version } = await readWorkerRows(env);
  isolateStore = { version, store, readAt: now };
  workerSnapshot().store = store;
}

export function readStore(): StoreData {
  if (workerEnv()) {
    const { store } = workerSnapshot();
    if (!store) throw new Error("readStore() before refreshStore()");
    return store;
  }
  const file = storeFilePath();
  try {
    const raw = fs.readFileSync(file, "utf8");
    return normalizeStore(JSON.parse(raw));
  } catch (error) {
    if (isMissingFile(error)) return emptyStore();
    if (error instanceof SyntaxError) {
      try {
        fs.renameSync(file, `${file}.corrupt.${Date.now()}`);
      } catch (renameError) {
        console.error("Failed to quarantine corrupt store file", renameError);
      }
      return emptyStore();
    }
    throw error;
  }
}

/** The store when this request can read it without waiting: always on Node, after refreshStore on a worker. */
export function peekStore(): StoreData | null {
  if (workerEnv() && !workerSnapshot().store) return null;
  return readStore();
}

async function readWorkerRows(env: WorkerEnv) {
  await prepareD1(env.DB, env.DATA);
  return loadD1Rows(env.DB);
}

function isMissingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/**
 * The catalog's sites and the pins added in the app (not hidden), each with the texts divers wrote and a moderator
 * approved (lib/site-wiki.ts) in place of its own.
 */
export function listMergedSites(): Site[] {
  const catalog = readCatalog();
  const published = catalog.sites;
  const store = readStore();
  const publishedIds = new Set(published.map((site) => site.id));
  const onlyAdded = store.sites
    .filter((site) => !publishedIds.has(site.id) && !site.hidden)
    .map((site) => withCurrentPlace(site, catalog));
  const edited = editedSiteIds(store.siteEdits);
  const all = [...published, ...onlyAdded];
  return edited.size === 0 ? all : all.map((site) => (edited.has(site.id) ? withWikiTexts(site, store.siteEdits) : site));
}

/**
 * The sites as `viewerId` sees them listed (the map, the app's lists, the plan editor's picker): listMergedSites without
 * the ones the store-review account added, which only it sees. A page or a forecast asked for by the site's own id still
 * opens (findSite): the app reads one without saying who is asking.
 */
export function listedSites(viewerId: string | null): Site[] {
  const reviewers = storeReviewIds(readStore().users);
  const sites = listMergedSites();
  return reviewers.size === 0 ? sites : sites.filter((site) => !hiddenReviewerContent(site.addedBy, reviewers, viewerId));
}

/** The sites a diver can plan a dive at: the ones they see listed and, on a plan they already have, any it holds that still exist. */
export function plannableSites(viewerId: string, plan: DivePlan | null): Site[] {
  const listed = listedSites(viewerId);
  if (!plan) return listed;
  const has = new Set(listed.map((site) => site.id));
  const planned = new Set(plan.days.flatMap((day) => day.stops.map((stop) => stop.siteId)));
  return [...listed, ...listMergedSites().filter((site) => planned.has(site.id) && !has.has(site.id))];
}

/** Whether any of these sites was added by the store-review account: a list holding one is that account's own, not to be cached. */
export function holdsReviewerSites(sites: readonly Pick<Site, "addedBy">[]): boolean {
  const reviewers = storeReviewIds(readStore().users);
  return reviewers.size > 0 && sites.some((site) => site.addedBy != null && reviewers.has(site.addedBy));
}

/** A site's record as stored, before any diver's approved edit is laid over it: an added pin's, or the catalog's. */
export function siteRecord(store: StoreData, siteId: string): Site | null {
  // The catalog first, as listMergedSites: a published site wins over a store copy with the same id.
  return catalogById().get(siteId) ?? store.sites.find((site) => site.id === siteId) ?? null;
}

/** The catalog's own record of a site (data/sites.json), or null for a pin added in the app. */
export function catalogSite(siteId: string): Site | null {
  return catalogById().get(siteId) ?? null;
}

/**
 * The store's record of a pin added in the app, which a move changes in place; null for a catalog site (a published
 * site wins over a store copy with the same id, as in siteRecord) or an unknown one.
 */
export function addedPinRecord(store: StoreData, siteId: string): Site | null {
  if (catalogById().has(siteId)) return null;
  return store.sites.find((site) => site.id === siteId && site.sourceUrl === "user") ?? null;
}

let catalogIndex: { raw: string; byId: Map<string, Site> } | null = null;

/** The catalog's sites by id, parsed once while data/sites.json is unchanged (siteRecord runs once per edited site). */
function catalogById(): Map<string, Site> {
  const raw = readDataFile("sites.json");
  if (catalogIndex?.raw !== raw) {
    catalogIndex = { raw, byId: new Map((JSON.parse(raw) as Catalog).sites.map((site) => [site.id, site])) };
  }
  return catalogIndex.byId;
}

/**
 * An app-added pin's atoll and site type are worked out from where it sits now, not stored when it was added, so a
 * better outline, a new pass or a new reef gap reaches old pins too. The pin's position decides (deriveSiteType, with
 * the catalog's passes and the atoll's open reef gaps): well inside the outline is lagoon, outside it the ocean wall,
 * and on the rim a pin in a gap is a pass. On the rim band, where that cannot be sure, the adder's pick
 * (diverSiteType) wins. No type in an unseeded atoll. Catalog sites never see these pins as mates, so a pick or a
 * position changes only the pin's own forecast.
 */
export function withCurrentPlace(site: Site, catalog: Pick<Catalog, "atolls" | "sites">): Site {
  if (site.sourceUrl !== "user") return site;
  const atoll = atollForPin(site.lat, site.lon, catalog.atolls);
  const atollId = atoll?.id ?? UNSEEDED_ATOLL_ID;
  const placed: Site = { ...site, atollId };
  delete placed.siteType;
  delete placed.siteTypeSource;
  if (!atoll) return placed;
  const ring = rimForAtoll(atoll);
  if (site.diverSiteType && (!ring || onRimBand(site, ring))) {
    placed.siteType = site.diverSiteType;
    placed.siteTypeSource = "diver";
    return placed;
  }
  // A pin that shows another pass's forecast (flowFromSiteId) is in that pass: it does not count as one more.
  const passes = catalog.sites.filter(
    (mate) => mate.atollId === atollId && mate.siteType === "pass" && !followTarget(mate, catalog.sites),
  );
  const wayId = rimWayId(atoll);
  // A gap a reef flat bridges is a shallow sill, not a channel divers drop into.
  const channels = readOpenings().filter((gap) => gap.wayId === wayId && !gap.reefFlatBridges);
  const derived = deriveSiteType(site, ring, passes, channels);
  if (derived) {
    placed.siteType = derived;
    placed.siteTypeSource = "derived";
  }
  return placed;
}

export function findSite(id: string): Site | null {
  return listMergedSites().find((site) => site.id === id) ?? null;
}

/**
 * The site's reports that teach the forecast (countedReports): all of them but the store-review account's
 * (lib/review-account.ts), whose reports are app reviewers trying the form, not dives, and those a moderator hid
 * (`hiddenAt`). Listed only to the reviewer (visibleReportsForSite).
 */
export function forecastReportsForSite(siteId: string): Report[] {
  return countedReports(readStore()).filter((report) => report.siteId === siteId);
}

/**
 * The reports that teach a site's forecast: its own, and where one channel's forecast is shown at more than one pin
 * (the dive sites in one reef opening, or a pin with flowFromSiteId and the channel it follows), every report at any of
 * them, so all show the same forecast.
 */
export function forecastReportsForFlow(site: Site, sites: readonly Site[]): Report[] {
  return forecastReportsForFlows([site], sites)[0];
}

/**
 * The place each site's reports are for, as points count it: sites that show one forecast (flowKey) are one place, as
 * they are to forecastReportsForFlow. Each site is keyed once, when first asked.
 */
export function reportPlaceOf(): (siteId: string) => string {
  const sites = readCatalog().sites;
  const byId = new Map(listMergedSites().map((site) => [site.id, site]));
  const places = new Map<string, string>();
  return (siteId) => {
    let place = places.get(siteId);
    if (place === undefined) {
      const site = byId.get(siteId);
      places.set(siteId, (place = site ? flowKey(site, sites) : siteId));
    }
    return place;
  };
}

/**
 * forecastReportsForFlow for a whole list of sites, in its order: only the sites with a counted report are keyed
 * beside the list's own, once each, so the map can ask for every site's on each load. A report filed before its pin was
 * moved to another forecast (movedSince) teaches neither: the tide and drift saved with it are the old spot's, and the
 * diver says the dive was not there.
 */
export function forecastReportsForFlows(list: readonly Site[], sites: readonly Site[]): Report[][] {
  const store = readStore();
  const counted = countedReports(store);
  if (counted.length === 0) return list.map(() => []);
  // Pins added in the app too: a report at one in a channel is of that channel, though the pin itself adds none.
  const byId = new Map([...listMergedSites(), ...sites, ...list].map((site) => [site.id, site]));
  const keys = new Map<string, string>();
  const keyOf = (siteId: string, site: Site | undefined): string => {
    let key = keys.get(siteId);
    if (key === undefined) keys.set(siteId, (key = site ? flowKey(site, sites) : siteId));
    return key;
  };
  const byFlow = new Map<string, Report[]>();
  for (const report of counted) {
    const site = byId.get(report.siteId);
    const key = keyOf(report.siteId, site);
    const from = site && movedSince(store.pinMoves, report);
    if (from) {
      const before = withCurrentPlace({ ...site, lat: from.lat, lon: from.lon }, readCatalog());
      if (keyOf(`${site.id}@${from.lat},${from.lon}`, before) !== key) continue;
    }
    const same = byFlow.get(key);
    if (same) same.push(report);
    else byFlow.set(key, [report]);
  }
  return list.map((site) => byFlow.get(keyOf(site.id, site)) ?? []);
}

/** Where the report's pin stood when it was filed, if the pin was moved since ("Wrong pin?", lib/pin-moves.ts), else null. */
function movedSince(moves: readonly PinMove[], report: Report): LatLon | null {
  // A report from before filedAt was kept (1 Oct 2026) is older than any move.
  const filed = report.filedAt ? Date.parse(report.filedAt) : Number.NEGATIVE_INFINITY;
  let first: { at: number; from: LatLon } | null = null;
  for (const move of moves) {
    if (move.siteId !== report.siteId || move.status !== "approved" || !move.reviewedAt) continue;
    const at = Date.parse(move.reviewedAt);
    if (at > filed && (first == null || at < first.at)) first = { at, from: move.from };
  }
  return first?.from ?? null;
}

/**
 * The site's reports as `viewerId` sees them listed: the store-review account's only to itself, so a reviewer's
 * made-up current never shows to divers checking the site, and none a moderator hid (`hiddenAt`).
 */
export function visibleReportsForSite(siteId: string, viewerId: string | null): Report[] {
  const store = readStore();
  const reviewers = storeReviewIds(store.users);
  return store.reports.filter(
    (report) => report.siteId === siteId && !report.hiddenAt && !hiddenReviewerContent(report.userId, reviewers, viewerId),
  );
}

/**
 * The site's ratings that count: a rating its diver removed is left out, and the store-review account's is seen only
 * by itself (it moves no average anyone else sees).
 */
export function ratingsForSite(siteId: string, viewerId: string | null = null): Rating[] {
  const store = readStore();
  const reviewers = storeReviewIds(store.users);
  return store.ratings.filter(
    (rating) => rating.siteId === siteId && !rating.removedAt && !hiddenReviewerContent(rating.userId, reviewers, viewerId),
  );
}

function hiddenReviewerContent(authorId: string | undefined, reviewers: Set<string>, viewerId: string | null): boolean {
  return authorId != null && reviewers.has(authorId) && authorId !== viewerId;
}

/** Two pins of one diver with one name, this near each other, are one site sent twice, km. */
const SAME_PIN_KM = 0.02;
/** What a diver says about a site when adding it. */
const ADDED_DETAILS = ["diverSiteType", "diveTopM", "diveMaxM", "howToDive"] as const;

/**
 * Adds an app-added pin. With `perDay`, throws when its adder already added that many in the last 24 hours. The same
 * diver's site of the same name at the same spot is the first send of this one, whose answer was lost: it is given back
 * and nothing is added, or, with other details on it, the diver is told it is there.
 */
export async function addUserSite(site: Site, perDay?: number): Promise<Site> {
  return mutateStore((store) => {
    if (store.sites.some((existing) => existing.id === site.id)) return site;
    const sent = store.sites.find(
      (existing) =>
        site.addedBy != null &&
        existing.addedBy === site.addedBy &&
        !existing.hidden &&
        existing.name.toLowerCase() === site.name.toLowerCase() &&
        distanceKm(existing, site) <= SAME_PIN_KM,
    );
    if (sent) {
      if (ADDED_DETAILS.every((field) => (sent[field] ?? null) === (site[field] ?? null))) return sent;
      throw new Error(`You already added ${sent.name} here. Open its page to change it.`);
    }
    if (perDay != null && site.addedBy) {
      const since = Date.parse(site.addedAt ?? new Date().toISOString()) - 24 * 60 * 60 * 1000;
      const recent = store.sites.filter(
        (existing) => existing.addedBy === site.addedBy && existing.addedAt && Date.parse(existing.addedAt) > since,
      );
      if (recent.length >= perDay) throw new Error(`You can add up to ${perDay} sites a day. Try again tomorrow.`);
    }
    store.sites.push(site);
    return site;
  });
}

/**
 * Adds a photo record to an app-added site, if the site still has room. Returns false (nothing changed) when the
 * site is not an app-added pin or already has `max` photos.
 */
export async function addSitePhotoRecord(siteId: string, photo: SitePhoto, max: number): Promise<boolean> {
  return mutateStore((store) => {
    const site = store.sites.find((item) => item.id === siteId);
    if (!site) return false;
    // Checked again here: the adder may have deleted their account since the action read the store.
    if (site.addedBy !== photo.addedBy) return false;
    const photos = site.photos ?? [];
    if (photos.some((item) => item.id === photo.id)) return true;
    if (photos.length >= max) return false;
    site.photos = [...photos, photo];
    return true;
  });
}

export async function addReport(report: Report): Promise<Report> {
  return mutateStore((store) => {
    store.reports.push(report);
    return report;
  });
}

/**
 * One rating per diver per site; a rating with no userId is the site's one anonymous rating from before sign-in. A new
 * score keeps the diver's review and photos, and the day they first rated the site (also after they removed it), so
 * changing, removing and giving a rating again never earns points twice or moves them to a later day.
 */
export async function saveRating(rating: Pick<Rating, "siteId" | "score" | "updatedAt" | "userId">): Promise<Rating> {
  return mutateStore((store) => {
    const index = store.ratings.findIndex((item) => item.siteId === rating.siteId && item.userId === rating.userId);
    const before = index >= 0 ? store.ratings[index] : null;
    const saved: Rating = {
      siteId: rating.siteId,
      score: rating.score,
      updatedAt: rating.updatedAt,
      ...(rating.userId ? { userId: rating.userId } : {}),
      firstRatedAt: before ? (before.firstRatedAt ?? before.updatedAt) : rating.updatedAt,
      ...(before && !before.removedAt && before.review ? { review: before.review } : {}),
      ...(before && !before.removedAt && before.photos?.length ? { photos: before.photos } : {}),
    };
    if (index >= 0) store.ratings[index] = saved;
    else store.ratings.push(saved);
    return saved;
  });
}

/** The diver's live rating of the site, inside a mutation, or null. */
function liveRating(store: StoreData, siteId: string, userId: string): Rating | null {
  return store.ratings.find((item) => item.siteId === siteId && item.userId === userId && !item.removedAt) ?? null;
}

/** Sets or clears the written review on the diver's rating. False when they have not rated the site. */
export async function saveReviewText(siteId: string, userId: string, review: string | null, at: string): Promise<boolean> {
  return mutateStore((store) => {
    const rating = liveRating(store, siteId, userId);
    if (!rating) return false;
    // Ratings saved before firstRatedAt was kept count their points on updatedAt; pin it before moving updatedAt.
    rating.firstRatedAt ??= rating.updatedAt;
    if (review) rating.review = review;
    else delete rating.review;
    rating.updatedAt = at;
    return true;
  });
}

/**
 * Adds a photo to the diver's rating of a site, if it has room for `max` and the diver added fewer than `perDay`
 * photos to reviews in the last 24 hours. Returns why not, or null when it was added.
 */
export async function addReviewPhotoRecord(
  siteId: string,
  userId: string,
  photo: SitePhoto,
  max: number,
  perDay: number,
): Promise<"not-rated" | "full" | "daily-limit" | null> {
  return mutateStore((store) => {
    const rating = liveRating(store, siteId, userId);
    if (!rating) return "not-rated";
    const photos = rating.photos ?? [];
    if (photos.some((item) => item.id === photo.id)) return null;
    if (photos.length >= max) return "full";
    // Counted from the diver's upload log, not the photos still kept, so deleting a photo or the whole rating and
    // adding again never lifts the limit.
    const since = Date.parse(photo.addedAt) - 24 * 60 * 60 * 1000;
    const user = store.users.find((item) => item.id === userId);
    const recent = (user?.reviewPhotoUploads ?? []).filter((at) => Date.parse(at) > since);
    if (recent.length >= perDay) return "daily-limit";
    if (user) user.reviewPhotoUploads = [...recent, photo.addedAt];
    rating.photos = [...photos, photo];
    return null;
  });
}

/** Takes one photo off the diver's rating. Returns whether it was there (the caller then deletes the JPEG). */
export async function removeReviewPhotoRecord(siteId: string, userId: string, photoId: string): Promise<boolean> {
  return mutateStore((store) => {
    const rating = liveRating(store, siteId, userId);
    const photos = rating?.photos ?? [];
    if (!rating || !photos.some((photo) => photo.id === photoId)) return false;
    const kept = photos.filter((photo) => photo.id !== photoId);
    if (kept.length) rating.photos = kept;
    else delete rating.photos;
    return true;
  });
}

/**
 * Removes the diver's rating of a site with its review and photos. The row stays, with no review or photos, only to
 * remember when they first rated it. Returns the photos it had (the caller deletes the JPEGs), or null when there was
 * no rating to remove.
 */
export async function removeRating(siteId: string, userId: string, at: string): Promise<SitePhoto[] | null> {
  return mutateStore((store) => {
    const rating = liveRating(store, siteId, userId);
    if (!rating) return null;
    const photos = rating.photos ?? [];
    rating.firstRatedAt ??= rating.updatedAt;
    rating.removedAt = at;
    rating.updatedAt = at;
    delete rating.review;
    delete rating.photos;
    return photos;
  });
}

export function findPlan(id: string): DivePlan | null {
  return readStore().plans.find((plan) => plan.id === id) ?? null;
}

/** The diver's own plans, the most recently changed first. */
export function plansForOwner(ownerId: string): DivePlan[] {
  return readStore()
    .plans.filter((plan) => plan.ownerId === ownerId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Adds a new plan (its id made by newPlanId on the server), unless its owner already keeps `max`, and says its id. A new
 * plan whose id is already taken is refused rather than replacing anything. The same diver's plan made with the same `sentKey` (one editor's, sent again after its
 * answer was lost) is changed instead; without a key (an older app), one that holds exactly the same is the first send.
 */
export async function addPlanRecord(plan: DivePlan, max: number): Promise<{ id: string } | "full" | "taken"> {
  return mutateStore((store) => {
    const own = store.plans.filter((item) => item.ownerId === plan.ownerId);
    const sent = own.find((item) => (plan.sentKey ? item.sentKey === plan.sentKey : planContent(item) === planContent(plan)));
    if (sent) {
      if (planContent(sent) !== planContent(plan)) store.plans[store.plans.indexOf(sent)] = { ...plan, id: sent.id, createdAt: sent.createdAt };
      return { id: sent.id };
    }
    if (store.plans.some((item) => item.id === plan.id)) return "taken";
    if (own.length >= max) return "full";
    store.plans.push(plan);
    return { id: plan.id };
  });
}

/** What the diver wrote in a plan, to tell one plan sent twice from two. */
function planContent({ title, notes, boatSpeedKn, days }: DivePlan): string {
  const stops = (day: DivePlan["days"][number]) => day.stops.map(({ siteId, time, note, want }) => [siteId, time, note ?? null, want ?? null]);
  return JSON.stringify([title, notes ?? null, boatSpeedKn, days.map((day) => [day.date, stops(day)])]);
}

/** Replaces the owner's existing plan with the same id. Never creates one: a plan is only made by addPlanRecord. */
export async function updatePlanRecord(plan: DivePlan): Promise<"saved" | "missing" | "not-yours"> {
  return mutateStore((store) => {
    const index = store.plans.findIndex((item) => item.id === plan.id);
    if (index < 0) return "missing";
    if (store.plans[index].ownerId !== plan.ownerId) return "not-yours";
    const { createdAt, sentKey } = store.plans[index];
    store.plans[index] = { ...plan, createdAt, ...(sentKey ? { sentKey } : {}) };
    return "saved";
  });
}

/** Deletes the owner's plan. False when there was no such plan of theirs. */
export async function deletePlanRecord(id: string, ownerId: string): Promise<boolean> {
  return mutateStore((store) => {
    const index = store.plans.findIndex((item) => item.id === id && item.ownerId === ownerId);
    if (index < 0) return false;
    store.plans.splice(index, 1);
    return true;
  });
}

/** Per process on Node, per request on a worker (perRequest). */
const mutations = perRequest(() => ({ chain: Promise.resolve() as Promise<unknown> }));

/**
 * Changes the store in one read-change-write. `mutate` must only change the store it is given. Process-local on Node:
 * this queue does not coordinate other Node processes. On a worker the store is read fresh from D1 and only the
 * records `mutate` changed are written, in one transaction, so isolates writing at the same time do not lose each
 * other's records.
 */
export function mutateStore<T>(mutate: (store: StoreData) => T): Promise<T> {
  const queue = mutations();
  const run = queue.chain.then(() => {
    const env = workerEnv();
    if (env) return mutateWorkerStore(env, mutate);
    const store = readStore();
    const result = mutate(store);
    writeStore(store);
    return result;
  });
  queue.chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Times a change is read and tried again after another request changed the same records first. */
const MUTATE_TRIES = 8;

/**
 * One change on D1: read, change, write the touched records with guards (lib/store-d1.ts storeChanges). When
 * another request changed one of those records (or a watched list) in between, the batch writes nothing and the
 * change runs again on a fresh read, so counters such as a sign-in code's wrong tries never lose a count.
 */
async function mutateWorkerStore<T>(env: WorkerEnv, mutate: (store: StoreData) => T): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const { store, raw } = await readWorkerRows(env);
    const before = structuredClone(store);
    const result = mutate(store);
    const changes = storeChanges(env.DB, before, store, raw);
    if (changes.length > 0) {
      try {
        await env.DB.batch(changes);
      } catch (error) {
        const message = String((error as Error)?.message);
        if (GUARD_FAILED.test(message)) {
          if (attempt >= MUTATE_TRIES) throw new Error("The app is busy. Try again in a moment.");
          await new Promise((resolve) => setTimeout(resolve, Math.random() * 20 * attempt));
          continue;
        }
        // Two first sign-ins for one address at once: the database keeps one account; the other is asked to retry.
        if (/UNIQUE constraint failed: users\.email/.test(message)) {
          throw new Error("That account was just created. Try again.");
        }
        if (/UNIQUE constraint failed: users\.nickname_key/.test(message)) throw new Error("That nickname is taken.");
        throw error;
      }
      isolateStore = null;
    }
    workerSnapshot().store = store;
    return result;
  }
}

function serializeStore(store: StoreData): string {
  return `${JSON.stringify(store, null, 2)}\n`;
}

function writeStore(store: StoreData) {
  const file = storeFilePath();
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.store.${process.pid}.${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmpPath, serializeStore(store));
    fs.renameSync(tmpPath, file);
  } catch (error) {
    fs.rmSync(tmpPath, { force: true });
    throw error;
  }
}
