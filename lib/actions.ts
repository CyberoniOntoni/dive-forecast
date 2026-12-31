"use server";

import { atollForPin } from "./bearing";
import type { BoatTrip } from "./boat-route-data";
import { boatRoute } from "./boat-route-data";
import { ROUTE_BAD_DESTINATION, ROUTE_BAD_POSITION, ROUTE_LIMITED, ROUTE_OUTSIDE } from "./boat-route-limits";
import { readPointDestination } from "./point-destination";
import { FORECAST_NOTICE, parseWall, toMaldivesWall } from "./forecast";
import { flowKey } from "./channels";
import { followNote, followTarget, siteNoteFor } from "./site-type";
import { forecastAtReport } from "./forecast-log";
import { alongHeadingFor, loadSite, pastWindowBetter, reportTideForSite, type ReportTide, type SiteLoad } from "./load-site";
import { loadOffshore, siteSeaState, type Offshore } from "./sea-state";
import { MARINE_CACHE_TTL_MS, type FetchOptions } from "./marine";
import { flowOutlineShapes, outlinesBeside, shelterPoint, shelterShapes, shelterView, type ShelterView } from "./shelter-grid";
import { ShelterLimited, WALL_HOUR } from "./shelter-limits";
import { withReportedPins } from "./flow-field";
import { flowHourInWindow, mapFlowField } from "./flow-field-cache";
import type { FlowFieldView } from "./flow-wire";
import { SEA_MARGIN_KM } from "./flow-raster";
import type { RimRing } from "./rim";
import { isReportRepeat, ReportRepeat } from "./report-repeat";
import { recentReportRows, type RecentReportRow } from "./recent-reports";
import { currentWallTime, timeZoneForSite, zoneLabel, type SiteTimeZone } from "./site-time";
import { blockedIds, requireTermsAccepted } from "./moderation";
import { ready, readyWith } from "./ready";
import { readLagoonReefs, readReefBanks, readRimReefs } from "./rim-reefs";
import { runInBackground, workerEnv } from "./cloudflare";
import { underLimit } from "./visitor-limit";
import { currentSession, requestIpGroup, requireSession } from "./auth";
import { requireReviewText, requireSiteDetails, type SiteDetailsInput } from "./site-details";
import {
  cleanJpeg,
  deletePhotoBytes,
  isPhotoKey,
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_SITE,
  photoUrl,
  isRetryKey,
  newPhotoId,
  savePhotoBytes,
} from "./site-photos";
import { unstable_rethrow as rethrowIfNextError } from "next/navigation";
import { turnedRound } from "./nowcast-glance";
import { oceanGridAt, refreshOceanGridBehind } from "./ocean-grid";
import { reportAwards } from "./points";
import { SAME_DIVE_HOURS, type ReportAward } from "./points-rules";
import {
  addReviewPhotoRecord,
  addSitePhotoRecord,
  addUserSite,
  findSite,
  listedSites,
  mutateStore,
  ratingsForSite,
  readCatalog,
  readStore,
  removeRating,
  removeReviewPhotoRecord,
  countedReports,
  visibleReportsForSite,
  forecastReportsForFlow,
  saveRating,
  saveReviewText,
  reportPlaceOf,
} from "./store";
import {
  STRENGTHS,
  UNSEEDED_ATOLL_ID,
  type Atoll,
  type Direction,
  type ForecastAtReport,
  type ForecastRoute,
  type Rating,
  type Report,
  type SeaStateHour,
  type Site,
  type SiteForecast,
  type SitePhoto,
  type Strength,
} from "./types";

const REPORT_HOUR_INDEX = 6;

export type ReportActionState = {
  success: boolean;
  error: string | null;
  /** What the saved report earned (lib/points.ts). */
  award?: ReportAward | null;
  /** The same report was saved before: a retry of one whose answer was lost on the way back. */
  already?: boolean;
};

/** Every site the signed-in diver sees on the map: all but the ones only the store-review account does (listedSites). */
export async function listSites(): Promise<Site[]> {
  await ready();
  return listedSites((await currentSession())?.userId ?? null);
}

export async function getSite(id: string): Promise<Site | null> {
  await ready();
  return findSite(id);
}

/** Sites one diver can add in 24 hours: every pin goes on everyone's map and is warmed every hour. */
const SITES_PER_DAY = 10;
/** Dive reports one diver can file in 24 hours: room for a whole trip filed at once in port. */
const DIVE_REPORTS_PER_DAY = 40;

export type AddSiteInput = SiteDetailsInput & { name: string; lat: number; lon: number; rating?: unknown };

export async function addSite(input: AddSiteInput): Promise<Site> {
  await ready();
  const session = await requireSession();
  requireTermsAccepted(readStore(), session.userId);
  const body = requireSiteInput(input);
  const name = requireSiteName(body.name);
  const lat = requireLatitude(body.lat);
  const lon = requireLongitude(body.lon);
  const details = requireSiteDetails(body);
  const rating = body.rating == null || body.rating === "" ? null : body.rating;
  if (rating != null) requireRatingScore(rating as number);
  const atolls = readCatalog().atolls;
  if (atolls.length === 0) throw new Error("No atolls");

  const atoll = atollForPin(lat, lon, atolls);
  const site = await addUserSite(
    {
      ...newUserSite(name, lat, lon, atoll?.id ?? UNSEEDED_ATOLL_ID),
      ...details,
      addedBy: session.userId,
      addedAt: new Date().toISOString(),
    },
    SITES_PER_DAY,
  );
  if (rating != null) {
    await saveRating({ siteId: site.id, score: rating as number, updatedAt: new Date().toISOString(), userId: session.userId });
  }
  return site;
}

export type SiteActionResult = { ok: true; site: Site } | { ok: false; error: string };

/**
 * addSite for the form: the reason comes back as a value, because a production build hides a thrown action's message.
 */
export async function submitSite(input: AddSiteInput): Promise<SiteActionResult> {
  try {
    return { ok: true, site: await addSite(input) };
  } catch (error) {
    rethrowIfNextError(error);
    return { ok: false, error: error instanceof Error && error.message ? error.message : "Could not add that site." };
  }
}

export type PhotoActionResult = { ok: true; photo: SitePhoto; url: string } | { ok: false; error: string };

/**
 * Adds one photo (form field "photo", a JPEG the browser already shrank) to a site the signed-in diver added. Only
 * the adder adds photos for now, up to MAX_PHOTOS_PER_SITE. Camera data (EXIF with GPS) is stripped before saving.
 */
export async function addSitePhoto(siteId: string, formData: FormData): Promise<PhotoActionResult> {
  await ready();
  try {
    const session = await requireSession();
    requireTermsAccepted(readStore(), session.userId);
    requireSiteId(siteId);
    const site = readStore().sites.find((item) => item.id === siteId && !item.hidden);
    if (!site) return { ok: false, error: "Photos can only be added to sites added in the app." };
    if (site.addedBy !== session.userId) return { ok: false, error: "Only the diver who added this site can add photos." };
    const id = await newPhotoId(siteId, session.userId, formData.get("key"));
    const sent = site.photos?.find((photo) => photo.id === id);
    if (sent) return { ok: true, photo: sent, url: photoUrl(siteId, id) };
    if ((site.photos?.length ?? 0) >= MAX_PHOTOS_PER_SITE) {
      return { ok: false, error: `A site can have at most ${MAX_PHOTOS_PER_SITE} photos.` };
    }
    const file = formData.get("photo");
    if (!(file instanceof Blob) || file.size === 0) return { ok: false, error: "Pick a photo." };
    if (file.size > MAX_PHOTO_BYTES) return { ok: false, error: "That photo is too large." };
    const clean = cleanJpeg(new Uint8Array(await file.arrayBuffer()));
    if (!clean) return { ok: false, error: "That photo is not a JPEG." };

    const photo: SitePhoto = { id, addedBy: session.userId, addedAt: new Date().toISOString() };
    await savePhotoBytes(siteId, photo.id, clean);
    let saved: boolean | "failed" = "failed";
    try {
      saved = await addSitePhotoRecord(siteId, photo, MAX_PHOTOS_PER_SITE);
    } finally {
      if (saved === false || (saved === "failed" && !isRetryKey(formData.get("key")))) {
        await dropUnlessKept(siteId, photo.id, () => readStore().sites.find((item) => item.id === siteId)?.photos);
      }
    }
    if (!saved) {
      // Refused either because the site filled up meanwhile or because it is no longer this diver's (account deleted).
      const now = readStore().sites.find((item) => item.id === siteId && !item.hidden);
      if (now?.addedBy !== session.userId) return { ok: false, error: "Only the diver who added this site can add photos." };
      return { ok: false, error: `A site can have at most ${MAX_PHOTOS_PER_SITE} photos.` };
    }
    return { ok: true, photo, url: photoUrl(siteId, photo.id) };
  } catch (error) {
    rethrowIfNextError(error);
    return { ok: false, error: error instanceof Error && error.message ? error.message : "Could not save the photo." };
  }
}

function sentReviewPhotos(siteId: string, userId: string): SitePhoto[] | undefined {
  return ratingsForSite(siteId, userId).find((rating) => rating.userId === userId)?.photos;
}

/**
 * Deletes a photo whose record was not saved, unless another send of the same photo saved it meanwhile (a retry while the
 * first was still under way). When that cannot be read the bytes stay: nothing links to them. Not called when saving a
 * photo sent with a retry key failed: a retry may have written the same file and be about to save its record.
 */
async function dropUnlessKept(siteId: string, photoId: string, recorded: () => readonly SitePhoto[] | undefined): Promise<void> {
  try {
    await ready();
    if (recorded()?.some((photo) => photo.id === photoId)) return;
  } catch {
    return;
  }
  await deletePhotoBytes(siteId, photoId);
}

/** The nickname of the diver who added a site, or null. */
export async function siteAdderNickname(siteId: string): Promise<string | null> {
  await ready();
  const addedBy = typeof siteId === "string" ? findSite(siteId)?.addedBy : undefined;
  if (!addedBy) return null;
  return readStore().users.find((user) => user.id === addedBy)?.nickname ?? null;
}

/** A site's ratings: the mean of every diver's, how many there are, and the signed-in diver's own. */
export type RatingSummary = { average: number | null; count: number; mine: number | null };

/** One diver's review of a site: their score, what they wrote and their photos. */
export type SiteReview = {
  userId: string;
  nickname: string;
  score: number;
  review: string | null;
  photos: { id: string; url: string }[];
  /** ISO UTC, when the score, text or photos last changed. */
  updatedAt: string;
};

/** Everything the site page's reviews card shows. */
export type SiteReviews = {
  summary: RatingSummary;
  /** Other divers' reviews that have text or photos, newest first; the signed-in diver's own is `mine`. */
  reviews: SiteReview[];
  mine: SiteReview | null;
};

export type ReviewActionResult = { ok: true; reviews: SiteReviews } | { ok: false; error: string };

/** Photos one diver can add to reviews in 24 hours, across every site. */
const REVIEW_PHOTOS_PER_DAY = 24;

/** The site's ratings and reviews, and the signed-in diver's own (the id comes from the session, never the page). */
/** With `signedOut`, the card as anyone sees it, whoever asks (the API's answer without a token, kept a minute). */
export async function getSiteReviews(siteId: string, options?: { signedOut?: boolean }): Promise<SiteReviews> {
  await ready();
  const session = options?.signedOut ? null : await currentSession();
  return siteReviews(siteId, session?.userId ?? null);
}

function siteReviews(siteId: string, userId: string | null): SiteReviews {
  const ratings = ratingsForSite(siteId, userId);
  const store = readStore();
  const nicknames = new Map(store.users.map((user) => [user.id, user.nickname]));
  // Divers this one blocked: their reviews and photos are not shown to them.
  const blocked = blockedIds(store, userId);
  const all = ratings
    .filter((rating): rating is Rating & { userId: string } => rating.userId != null && nicknames.has(rating.userId))
    .filter((rating) => !blocked.has(rating.userId))
    .map(
      (rating): SiteReview => ({
        userId: rating.userId,
        nickname: nicknames.get(rating.userId)!,
        score: rating.score,
        review: rating.review ?? null,
        photos: (rating.photos ?? []).map((photo) => ({ id: photo.id, url: photoUrl(siteId, photo.id) })),
        updatedAt: rating.updatedAt,
      }),
    );
  const reviews = all
    .filter((review) => review.userId !== userId && (review.review || review.photos.length))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    summary: ratingSummary(ratings, userId),
    reviews,
    mine: userId ? (all.find((review) => review.userId === userId) ?? null) : null,
  };
}

/** Runs a review change for the signed-in diver on a known site; the reason comes back as a value. */
async function reviewAction(
  siteId: string,
  change: (userId: string) => Promise<string | null>,
): Promise<ReviewActionResult> {
  await ready();
  try {
    const session = await requireSession();
    requireSiteId(siteId);
    if (!findSite(siteId)) return { ok: false, error: "Unknown site." };
    const problem = await change(session.userId);
    if (problem) return { ok: false, error: problem };
    return { ok: true, reviews: siteReviews(siteId, session.userId) };
  } catch (error) {
    rethrowIfNextError(error);
    return { ok: false, error: error instanceof Error && error.message ? error.message : "Could not save that." };
  }
}

/** Saves the signed-in diver's score for the reviews card: the whole card comes back, or the reason as a value. */
export async function submitRating(siteId: string, score: number): Promise<ReviewActionResult> {
  return reviewAction(siteId, async (userId) => {
    if (!Number.isInteger(score) || score < 1 || score > 5) return "Pick a rating from 1 to 5.";
    await saveRating({ siteId, score, updatedAt: new Date().toISOString(), userId });
    return null;
  });
}

/** Writes, changes or (with empty text) clears the signed-in diver's review. They rate the site first. */
export async function saveReview(siteId: string, text: string): Promise<ReviewActionResult> {
  return reviewAction(siteId, async (userId) => {
    const review = requireReviewText(text);
    if (review) requireTermsAccepted(readStore(), userId);
    const saved = await saveReviewText(siteId, userId, review, new Date().toISOString());
    return saved ? null : "Rate the site first, then write your review.";
  });
}

/**
 * Adds one photo (form field "photo", a JPEG the browser already shrank) to the signed-in diver's review of any site,
 * up to MAX_PHOTOS_PER_SITE per review and REVIEW_PHOTOS_PER_DAY a day. Camera data is stripped before saving.
 */
export async function addReviewPhoto(siteId: string, formData: FormData): Promise<PhotoActionResult> {
  await ready();
  try {
    const session = await requireSession();
    requireTermsAccepted(readStore(), session.userId);
    requireSiteId(siteId);
    if (!findSite(siteId)) return { ok: false, error: "Unknown site." };
    const id = await newPhotoId(siteId, session.userId, formData.get("key"), "review");
    const sent = sentReviewPhotos(siteId, session.userId)?.find((photo) => photo.id === id);
    if (sent) return { ok: true, photo: sent, url: photoUrl(siteId, id) };
    const file = formData.get("photo");
    if (!(file instanceof Blob) || file.size === 0) return { ok: false, error: "Pick a photo." };
    if (file.size > MAX_PHOTO_BYTES) return { ok: false, error: "That photo is too large." };
    const clean = cleanJpeg(new Uint8Array(await file.arrayBuffer()));
    if (!clean) return { ok: false, error: "That photo is not a JPEG." };

    const photo: SitePhoto = { id, addedBy: session.userId, addedAt: new Date().toISOString() };
    await savePhotoBytes(siteId, photo.id, clean);
    let problem: Awaited<ReturnType<typeof addReviewPhotoRecord>> | "failed" = "failed";
    try {
      problem = await addReviewPhotoRecord(siteId, session.userId, photo, MAX_PHOTOS_PER_SITE, REVIEW_PHOTOS_PER_DAY);
    } finally {
      if (problem && !(problem === "failed" && isRetryKey(formData.get("key")))) {
        await dropUnlessKept(siteId, photo.id, () => sentReviewPhotos(siteId, session.userId));
      }
    }
    if (problem === "not-rated") return { ok: false, error: "Rate the site first, then add your photos." };
    if (problem === "full") return { ok: false, error: `A review can have at most ${MAX_PHOTOS_PER_SITE} photos.` };
    if (problem === "daily-limit") {
      return { ok: false, error: `You can add up to ${REVIEW_PHOTOS_PER_DAY} photos a day. Try again tomorrow.` };
    }
    return { ok: true, photo, url: photoUrl(siteId, photo.id) };
  } catch (error) {
    rethrowIfNextError(error);
    return { ok: false, error: error instanceof Error && error.message ? error.message : "Could not save the photo." };
  }
}

/** Takes one of the signed-in diver's own photos off their review, and deletes it. */
export async function removeReviewPhoto(siteId: string, photoId: string): Promise<ReviewActionResult> {
  return reviewAction(siteId, async (userId) => {
    if (typeof photoId !== "string" || !isPhotoKey(siteId, photoId)) return "Unknown photo.";
    if (!(await removeReviewPhotoRecord(siteId, userId, photoId))) return "That photo is not on your review.";
    await deletePhotoBytes(siteId, photoId);
    return null;
  });
}

/**
 * Removes the signed-in diver's rating of a site, with their review and photos, and the points it earned. Rating the
 * site again earns them back on the day it was first rated, never anew.
 */
export async function removeMyRating(siteId: string): Promise<ReviewActionResult> {
  return reviewAction(siteId, async (userId) => {
    const photos = await removeRating(siteId, userId, new Date().toISOString());
    if (photos == null) return "You have not rated this site.";
    await Promise.all(photos.map((photo) => deletePhotoBytes(siteId, photo.id)));
    return null;
  });
}

function ratingSummary(ratings: readonly Rating[], userId: string | null): RatingSummary {
  const count = ratings.length;
  const average = count ? Math.round((ratings.reduce((sum, item) => sum + item.score, 0) / count) * 10) / 10 : null;
  const mine = userId ? (ratings.find((item) => item.userId === userId)?.score ?? null) : null;
  return { average, count, mine };
}

export async function addReport(input: unknown): Promise<Report> {
  await ready();
  const session = await requireSession();
  const body = requireReportInput(input);
  const site = findSite(body.siteId as string);
  if (!site) throw new Error("Unknown site");
  requireDirection(body.direction as Direction);
  requireStrength(body.strength as Strength);

  // A report's time is the dive site's own wall clock (lib/site-time.ts); today that is always the Maldives.
  const zone = timeZoneForSite(site);
  const time = requireReportTime(body.time);
  const filedAt = new Date();
  requireNotAhead(time, zone, filedAt.getTime());
  requireNotTooOld(time, zone, filedAt.getTime());
  // Without a forecast to work the heading out from, the one the form showed is what its words were for. A form that
  // says it showed none (null: "Incoming" and "Outgoing", the forecast was down) meant in and out, not today's heading.
  const along = body.heading === null ? null : ((await reportAlongHeading(site)) ?? headingShown(body.heading));
  const direction = directionAlong(body.direction as Direction, body.heading, along);
  const same: SentReport = {
    siteId: site.id,
    userId: session.userId,
    time,
    direction,
    strength: body.strength as Strength,
    along,
    // Sent without the heading it was for (an app version that knows none): its words may be the first send's, not today's.
    wordsOnly: headingShown(body.heading) == null,
  };
  requireNotDuplicate(readStore().reports, same);
  requireReportsLeft(readStore().reports, session.userId, filedAt.getTime());
  requireNotReportedAtFlowMate(readStore().reports, session.userId, site, time);
  const deadline = pastWindowDeadline();
  const { tide, past } = await reportTideAnyAge(site, time, deadline);
  const predicted = past
    ? await deadline.within(predictionAtReport(site, time, true), null)
    : await predictionAtReport(site, time);
  deadline.clear();
  const report: Report = {
    id: crypto.randomUUID(),
    siteId: body.siteId as string,
    time,
    direction,
    strength: body.strength as Strength,
    slopeM: tide ? tide.slopeWindowM[REPORT_HOUR_INDEX] : null,
    filedAt: filedAt.toISOString(),
    userId: session.userId,
  };
  if (tide) {
    report.slopeWindowM = tide.slopeWindowM;
    if (tide.rangeM != null) report.rangeM = tide.rangeM;
    if (tide.throughflowM != null) report.throughflowM = tide.throughflowM;
    if (tide.headWindowM != null) report.headWindowM = tide.headWindowM;
    if (tide.solvedFlow) report.solvedFlow = true;
  }
  if (along != null) report.alongHeadingDeg = Math.round(along);
  if (predicted) report.predicted = predicted;
  return mutateStore((store) => {
    // Again: a retry can come in while the first send is still reading the tide above.
    requireNotDuplicate(store.reports, same);
    requireReportsLeft(store.reports, session.userId, filedAt.getTime());
    requireNotReportedAtFlowMate(store.reports, session.userId, site, time);
    store.reports.push(report);
    return report;
  });
}

export async function addReportAction(siteId: string, formData: FormData): Promise<ReportActionState> {
  await ready();
  try {
    const time = String(formData.get("time") ?? "").trim();
    const direction = String(formData.get("direction") ?? "");
    const strength = String(formData.get("strength") ?? "");
    // The heading the form's compass words were for; empty when it said "Incoming" and "Outgoing".
    const heading = formData.get("heading");
    const report = await addReport({
      siteId,
      time,
      ...(typeof heading === "string" ? { heading: heading.trim() ? Number(heading) : null } : {}),
      direction: direction as Direction,
      strength: strength as Strength,
    });
    return { success: true, error: null, award: reportAwards(countedReports(readStore()), reportPlaceOf()).get(report.id) ?? null };
  } catch (caught) {
    const error = caught instanceof Error ? caught.message : "Could not add that report.";
    if (isReportRepeat(caught)) return { success: true, error: null, already: true };
    return { success: false, error };
  }
}

/**
 * The forecast for the report hour as the site page shows it, plus the model alone. Never blocks a report.
 * Only reports from before this dive count, as in the replay, so a back-dated report is not scored on later dives.
 */
async function predictionAtReport(site: Site, time: string, past = false): Promise<ForecastAtReport | null> {
  try {
    const catalog = readCatalog();
    const atoll = catalog.atolls.find((item) => item.id === site.atollId);
    const diveMs = parseWall(time);
    const earlier = forecastReportsForFlow(site, catalog.sites).filter((report) => parseWall(report.time) < diveMs);
    const options = past ? PAST_WINDOW : {};
    const shown = await loadSite(site, catalog.sites, atoll, earlier, options);
    const modelOnly = await loadSite(site, catalog.sites, atoll, [], options);
    return forecastAtReport(shown, modelOnly, time, past);
  } catch {
    return null;
  }
}

/**
 * The compass heading "incoming" meant for this site when the report was filed. A wall's or strait's comes from its
 * bearing; a lagoon site's is the main axis of its lagoon flow, so it comes from the forecast. Never blocks a report.
 */
async function reportAlongHeading(site: Site): Promise<number | null> {
  try {
    const catalog = readCatalog();
    const atoll = catalog.atolls.find((item) => item.id === site.atollId);
    if (site.siteType === "lagoon") return (await loadSite(site, catalog.sites, atoll, [])).alongHeadingDeg;
    return alongHeadingFor(site, catalog.sites, atoll);
  } catch {
    return null;
  }
}

function headingShown(heading: unknown): number | null {
  return typeof heading === "number" && Number.isFinite(heading) ? ((heading % 360) + 360) % 360 : null;
}

/**
 * The direction as the site's heading has it now. The form shows compass words ("Running N") for `shown`, the heading it
 * had when the page loaded; a lagoon's main axis can have turned right round since, and "incoming" with it. Without a
 * heading (a channel's in and out, or an app that sends none) the direction stands as sent.
 */
function directionAlong(sent: Direction, shown: unknown, now: number | null): Direction {
  if (now == null || typeof shown !== "number" || !Number.isFinite(shown)) return sent;
  if (!turnedRound(shown, now)) return sent;
  return sent === "incoming" ? "outgoing" : "incoming";
}

async function reportTide(site: Site, time: string, options: FetchOptions = {}): Promise<ReportTide | null> {
  try {
    const catalog = readCatalog();
    const atoll = catalog.atolls.find((item) => item.id === site.atollId);
    return await reportTideForSite(site, catalog.sites, atoll, time, options);
  } catch {
    return null;
  }
}

/**
 * The long past window, refreshed first when its copy is due (a newer SMOC run or a new Maldives day, or past the TTL
 * while the run is unknown). Nothing warms it, so a cached copy can be days
 * old and end before the dive; served as it is (refreshed only behind the response), the late report would save no
 * tide, the case this window is for.
 */
const PAST_WINDOW: FetchOptions = { past: true, refreshOlderThanMs: MARINE_CACHE_TTL_MS };

/**
 * The most one report waits on the long past window, its tide and its prediction together: under the app's 30 s
 * read timeout with the week's fetch before it. Its points are often cold (a lagoon site's take in every channel round
 * its outline, a partner atoll's too at Ari and Huvadhoo: about 30 pins there, fetched 4 at a time; South Ari's
 * whole lagoon took 3.4 s cold on 8 Dec), and in an outage each waits on its timeouts. Past this the report is
 * saved with whatever arrived in time, its prediction left out if that had not (verify skips it), and the fetches
 * carry on in the background into the cache.
 */
const PAST_WINDOW_BUDGET_MS = 15_000;

/** A deadline shared by a report's past-window waits; `within` gives `otherwise` once it has passed. */
function pastWindowDeadline() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let passed = false;
  const expired = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      passed = true;
      resolve();
    }, PAST_WINDOW_BUDGET_MS);
  });
  return {
    async within<T>(work: Promise<T>, otherwise: T): Promise<T> {
      if (passed) return otherwise;
      runInBackground(work);
      return Promise.race([work, expired.then(() => otherwise)]);
    },
    clear: () => clearTimeout(timer),
  };
}

/**
 * The tide to save with a report. The week's series holds one past day. Its harmonic tide covers every hour, but the
 * head across the atoll reads the feed's own tide, which starts 12 hours in, so for a dive from before about 6 PM
 * yesterday (the window reaches 6 hours back) the week's series has no head there, and earlier still no tide either:
 * such a report would teach the forecast a head of 0, or nothing at all. Then the same is read from the long past
 * window (REPORT_PAST_DAYS) instead, when that knows at least as much and its own feed reaches the window, or simply
 * knows more, and has a head where the week's has (pastWindowBetter); `past` says it did, and the prediction is then worked out from that window too.
 */
async function reportTideAnyAge(
  site: Site,
  time: string,
  deadline: ReturnType<typeof pastWindowDeadline>,
): Promise<{ tide: ReportTide | null; past: boolean }> {
  const tide = await reportTide(site, time);
  // No tide at all means the week's fetch failed (an old dive still gets a window, of nulls): Open-Meteo is down or
  // the site has never loaded, and a second round of cold fetches for the past window would only wait on it again.
  // Age empties the feed's window from its start (6 hours before the dive); a hole elsewhere is a gap in the series,
  // which the past window would not fill, and the dive is still the week's to forecast.
  if (!tide || tide.windowKnown) return { tide, past: false };
  const older = await deadline.within(reportTide(site, time, PAST_WINDOW), null);
  return older != null && pastWindowBetter(tide, older) ? { tide: older, past: true } : { tide, past: false };
}

export async function forecastSite(siteId: string): Promise<SiteForecast> {
  await ready();
  const site = findSite(siteId);
  if (!site) return unavailableForecast();

  const catalog = readCatalog();
  const atoll = catalog.atolls.find((item) => item.id === site.atollId);
  // The offshore waves do not depend on the current, so they load alongside it rather than after it.
  const [loaded, offshore] = await Promise.all([
    loadSite(site, catalog.sites, atoll, forecastReportsForFlow(site, catalog.sites)),
    loadOffshore(atoll).catch(() => undefined),
  ]);
  const sea = seaStateFor(site, catalog.sites, atoll, loaded, offshore);
  const followed = followTarget(site, catalog.sites);
  return {
    seaState: sea.hours,
    seaStale: sea.stale,
    hours: loaded.hours,
    unavailable: loaded.unavailable,
    stale: loaded.stale,
    notice: FORECAST_NOTICE,
    inwardBearingDeg: loaded.bearing,
    bearingSource: loaded.bearingSource,
    outgoingBearingDeg: loaded.outgoingBearingDeg ?? null,
    siteType: loaded.siteType,
    forecastRoute: loaded.forecastRoute,
    alongHeadingDeg: loaded.alongHeadingDeg,
    siteNote: followed ? followNote(followed.name) : siteNoteFor(loaded.siteType, loaded.forecastRoute),
    fetchedAt: loaded.fetchedAt,
  };
}

/**
 * The site's newest reports, as the site page lists them. On any route but "channel" the site's forecast reads as a
 * compass direction, so older in/out reports there are marked. The store-review account's show only to itself; with
 * `signedOut` (the API's shared, cached answer) to nobody.
 */
export async function getRecentReports(siteId: string, route: ForecastRoute, options?: { signedOut?: boolean }): Promise<RecentReportRow[]> {
  await ready();
  requireSiteId(siteId);
  const session = options?.signedOut ? null : await currentSession();
  return recentReportRows(visibleReportsForSite(siteId, session?.userId ?? null), {
    nowWall: toMaldivesWall(new Date().toISOString()),
    route,
    nicknames: new Map(readStore().users.map((user) => [user.id, user.nickname])),
  });
}

function unavailableForecast(): SiteForecast {
  return {
    hours: [],
    unavailable: true,
    stale: false,
    notice: FORECAST_NOTICE,
    inwardBearingDeg: null,
    bearingSource: null,
    siteType: null,
    forecastRoute: "channel",
    alongHeadingDeg: null,
    siteNote: null,
    fetchedAt: null,
    seaState: null,
    seaStale: false,
  };
}

/**
 * The site's sea state for its forecast hours: null hours when the site has no atoll outline or no forecast, empty
 * when the waves failed to load. Never fails the forecast.
 */
function seaStateFor(
  site: Site,
  mates: readonly Site[],
  atoll: Atoll | undefined,
  loaded: SiteLoad,
  offshore: Offshore | null | undefined,
): { hours: SeaStateHour[] | null; stale: boolean } {
  if (loaded.unavailable || offshore === null) return { hours: null, stale: false };
  if (offshore === undefined) return { hours: [], stale: false };
  try {
    const sea = siteSeaState(site, mates, atoll, offshore, {
      hours: loaded.hours,
      forecastRoute: loaded.forecastRoute,
      inwardBearingDeg: loaded.bearing,
    });
    return { hours: sea.hours, stale: sea.stale };
  } catch {
    return { hours: [], stale: false };
  }
}

function newUserSite(name: string, lat: number, lon: number, atollId: string): Site {
  return {
    id: uniqueSiteId(name),
    name,
    atollId,
    lat,
    lon,
    sourceUrl: "user",
  };
}

function requireSiteInput(input: unknown): SiteDetailsInput & { name: unknown; lat: unknown; lon: unknown; rating?: unknown } {
  if (input === null || typeof input !== "object") throw new Error("Site is required");
  return input as SiteDetailsInput & { name: unknown; lat: unknown; lon: unknown; rating?: unknown };
}

function requireReportInput(input: unknown): {
  siteId: unknown;
  time: unknown;
  direction: unknown;
  strength: unknown;
  heading?: unknown;
} {
  if (input === null || typeof input !== "object") throw new Error("Report is required");
  return input as ReturnType<typeof requireReportInput>;
}

/** Control characters, and the bidi embeddings and overrides that make a name read backwards or hide a part of it. */
const NAME_UNWANTED = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/**
 * A site name on one line: control characters (a newline would also reach the moderators' email subject) and bidi
 * overrides become spaces, runs of spaces one.
 */
function requireSiteName(name: unknown): string {
  if (typeof name !== "string") throw new Error("Site name is required");
  const trimmed = name.replace(NAME_UNWANTED, " ").replace(/\s+/g, " ").trim();
  if (!trimmed) throw new Error("Site name is required");
  if (trimmed.length > 80) throw new Error("Site name must be 1 to 80 characters");
  return trimmed;
}

function requireLatitude(lat: unknown): number {
  if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -2 || lat > 9) {
    throw new Error("Latitude is outside Maldives bounds [-2, 9]");
  }
  return lat;
}

function requireLongitude(lon: unknown): number {
  if (typeof lon !== "number" || !Number.isFinite(lon) || lon < 71 || lon > 76) {
    throw new Error("Longitude is outside Maldives bounds [71, 76]");
  }
  return lon;
}

/** A dive more than an hour ahead of the site's clock is almost always a time entered in the diver's own zone. */
const AHEAD_LIMIT_MS = 60 * 60 * 1000;
/** An identical report filed again within this window is a double submission, not a second diver. */

/** How long after a dive it can still be reported. Older ones would only train the forecast on a memory. */
const REPORT_MAX_AGE_DAYS = 14;

/**
 * The dive time as a wall time ("YYYY-MM-DDTHH:MM"), in its one normal spelling: "2026-11-07T47:00" or month 13 would
 * roll over to a real time but be kept as typed, with a day of its own.
 */
function requireReportTime(input: unknown): string {
  if (typeof input !== "string") throw new Error("Bad time");
  const time = toMaldivesWall(input);
  const ms = parseWall(time);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 16) !== time) throw new Error("Bad time");
  return time;
}

function requireNotTooOld(time: string, zone: SiteTimeZone, nowMs: number): void {
  const siteNowMs = parseWall(currentWallTime(zone, nowMs));
  if (siteNowMs - parseWall(time) > REPORT_MAX_AGE_DAYS * 24 * 60 * 60 * 1000) {
    throw new Error(`Report dives from the last ${REPORT_MAX_AGE_DAYS} days.`);
  }
}

function requireNotAhead(time: string, zone: SiteTimeZone, nowMs: number): void {
  const siteNowMs = parseWall(currentWallTime(zone, nowMs));
  if (parseWall(time) - siteNowMs > AHEAD_LIMIT_MS) {
    throw new Error(`That time is still ahead in the ${zone.place}. Enter the dive in ${zoneLabel(zone)}.`);
  }
}


type SentReport = Pick<Report, "siteId" | "time" | "direction" | "strength"> & { userId: string; along: number | null; wordsOnly: boolean };

/**
 * The same diver sending the same report again: a double tap, or a retry, hours later in port, of one whose answer was
 * lost on the way back. Another diver's identical report is a second diver on the same dive, which is what the forecast
 * most wants to hear.
 */
function requireNotDuplicate(reports: readonly Report[], sent: SentReport): void {
  // One a moderator hid counts too: sent again, it would be back in the forecast.
  const repeat = reports.find(
    (report) =>
      report.siteId === sent.siteId &&
      report.userId === sent.userId &&
      report.time === sent.time &&
      // The way it ran, as `along` has it: the first send may have been saved under the heading before it turned round.
      (directionAlong(report.direction, report.alongHeadingDeg, sent.along) === sent.direction ||
        (sent.wordsOnly && report.direction === sent.direction)) &&
      report.strength === sent.strength,
  );
  if (repeat) throw new ReportRepeat(repeat);
}

function requireReportsLeft(reports: readonly Report[], userId: string, nowMs: number): void {
  const since = nowMs - 24 * 60 * 60 * 1000;
  const recent = reports.filter((report) => report.userId === userId && Date.parse(report.filedAt ?? "") > since);
  if (recent.length >= DIVE_REPORTS_PER_DAY) throw new Error(`You can file up to ${DIVE_REPORTS_PER_DAY} reports a day. Try again tomorrow.`);
}

/**
 * Pins that show one channel's forecast (forecastReportsForFlow) are one place for a dive: a
 * diver who reported this dive at one of them cannot report it again at the other, where it would teach the same
 * forecast twice and earn twice. Any of the diver's own reports counts, a hidden one too, so hiding a report does not
 * open the other pin to the same dive. Checked before the tide fetch and again in the write, so two sends at once
 * cannot both pass.
 */
function requireNotReportedAtFlowMate(reports: readonly Report[], userId: string, site: Site, time: string): void {
  const sites = readCatalog().sites;
  const flow = flowKey(site, sites);
  const sharesForecast = (siteId: string) => {
    const mate = findSite(siteId);
    return mate != null && flowKey(mate, sites) === flow;
  };
  const diveMs = parseWall(time);
  const other = reports.find(
    (report) =>
      report.userId === userId &&
      report.siteId !== site.id &&
      Math.abs(parseWall(report.time) - diveMs) < SAME_DIVE_HOURS * 3_600_000 &&
      sharesForecast(report.siteId),
  );
  if (!other) return;
  const name = findSite(other.siteId)?.name ?? "the channel it shares a forecast with";
  throw new Error(`You already reported this dive at ${name}.`);
}

function requireSiteId(siteId: unknown): asserts siteId is string {
  if (typeof siteId !== "string" || !siteId.trim()) throw new Error("Site id is required");
}

function requireRatingScore(score: number): void {
  if (!Number.isInteger(score) || score < 1 || score > 5) {
    throw new Error("Rating must be an integer from 1 to 5");
  }
}

function requireDirection(direction: Direction): void {
  if (direction !== "incoming" && direction !== "outgoing") throw new Error("Bad direction");
}

function requireStrength(strength: Strength): void {
  if (!STRENGTHS.includes(strength)) throw new Error("Bad strength");
}

function uniqueSiteId(name: string): string {
  const suffix = crypto.randomUUID().slice(0, 8);
  return `${slugFromName(name)}-${suffix}`;
}

function slugFromName(name: string): string {
  const letters = name.toLowerCase().normalize("NFKD");
  const dashed = letters.replace(/[^a-z0-9]+/g, "-");
  const trimmed = dashed.replace(/^-|-$/g, "");
  return trimmed || "site";
}

export type { ShelterAtoll, ShelterView } from "./shelter-grid";

/** The sheltered-water layer's felt height for the view, at `time` (a Maldives wall hour) or now. */
export async function getShelter(
  view: { south: number; west: number; north: number; east: number },
  time?: string,
): Promise<ShelterView> {
  await readyWith("shelter-grid.json");
  const { south, west, north, east } = view ?? {};
  if (![south, west, north, east].every((value) => typeof value === "number" && Number.isFinite(value))) {
    throw new Error("Bad view");
  }
  // A server action can be called with anything. No size cap here, unlike the API route: a 4K screen at the map's
  // zoom 8 shows about 21 degrees, and the work is bounded by the atolls anyway (every one fits in 10 degrees).
  if (south >= north || west >= east) {
    throw new Error("Bad view");
  }
  if (time !== undefined && !WALL_HOUR.test(time)) throw new Error("Bad time");
  await requireShelterTurn("view");
  return shelterView({ south, west, north, east }, time);
}

/** An atoll's outline and the islands in and round it, for the map to cut the shading to water. */
export async function getShelterShapes(wayId: string): Promise<{ outline: RimRing; islands: RimRing[] } | null> {
  await ready();
  if (typeof wayId !== "string" || !/^\d+$/.test(wayId)) throw new Error("Bad outline");
  return shelterShapes(wayId);
}

/**
 * An atoll's outline, the islands in and round it, and the reef tops along its rim (encoded rings, lib/rim-reefs.ts),
 * for the current-flow layer: water crosses the rim wherever neither stops it. An outline with no reef tops on file
 * gets none (`reefs` left out), so the layer walls its whole outline but for the gaps, as before there were any.
 * The reefs in its lagoon go with the islands: solid, and the water goes round them (readLagoonReefs), but for
 * those just behind the rim, which go with the reef tops so that a gap's passage can cut them (readReefBanks).
 * An outline another atoll reaches beside (`neighbours`) comes with that atoll's outline, so a strait has both sides.
 */
export async function getFlowShapes(
  wayId: string,
): Promise<{ outline: RimRing; islands: RimRing[]; reefs?: number[][][]; neighbours?: { wayId: string; outline: RimRing }[] } | null> {
  await readyWith("rim-reefs.json");
  if (typeof wayId !== "string" || !/^\d+$/.test(wayId)) throw new Error("Bad outline");
  // Islands over the flow raster's whole sea margin (and a little more, for the box's longitude scale).
  const shapes = flowOutlineShapes(wayId, SEA_MARGIN_KM + 1);
  if (!shapes) return null;
  const neighbours = outlinesBeside(wayId, SEA_MARGIN_KM + 1);
  const walls = { ...shapes, ...(neighbours.length > 0 ? { neighbours } : {}), islands: [...shapes.islands, ...readLagoonReefs(wayId)] };
  const reefs = readRimReefs().get(wayId);
  return reefs && reefs.length > 0 ? { ...walls, reefs: [...reefs, ...readReefBanks(wayId)] } : walls;
}

/** The sea state at one tapped spot of the layer. */
export async function getShelterPoint(lat: number, lon: number, time: string): Promise<SeaStateHour | "unknown" | null> {
  await readyWith("shelter-grid.json");
  if (![lat, lon].every((value) => typeof value === "number" && Number.isFinite(value))) throw new Error("Bad point");
  if (typeof time !== "string" || !WALL_HOUR.test(time)) throw new Error("Bad time");
  await requireShelterTurn("point");
  return shelterPoint(lat, lon, time);
}

/** Counts one view or tap of the sheltered-water layer for this visitor: each is worked out on the server. */
async function requireShelterTurn(kind: "view" | "point"): Promise<void> {
  if (!(await underLimit(workerEnv()?.SHELTER_VIEWS, await requestIpGroup(), kind))) throw new ShelterLimited();
}

/**
 * The map's current-flow animation for one wall hour: each atoll's lagoon flow on a grid, the ocean current round it,
 * and which sites are channels and walls (lib/flow-field.ts). Atolls whose series are not cached yet are left out.
 */
export async function getFlowField(time: string): Promise<FlowFieldView> {
  await ready();
  if (typeof time !== "string" || !WALL_HOUR.test(time) || !flowHourInWindow(time)) throw new Error("Bad time");
  const [field, sea] = await Promise.all([mapFlowField(time, requestIpGroup), oceanGridAt(time)]);
  refreshOceanGridBehind();
  // Joined as it is served: the grid has its own refresh, and an hour's saved field need not be made again for it.
  return { ...withReportedPins(field), ...(sea ? { sea } : {}) };
}

export type { BoatTrip } from "./boat-route-data";

/**
 * Where a boat route can start or end: the Maldives with a margin round the outer atolls. A route from far away would
 * search a huge grid and ask Open-Meteo for the current at up to 200 new ocean points. The Android app keeps a copy
 * (PointDestination.inRouteArea) so a long press far away offers no route.
 */
const ROUTE_BOX = { south: -3, north: 10, west: 70, east: 77 };

function inRouteBox(point: { lat: number; lon: number }): boolean {
  return point.lat >= ROUTE_BOX.south && point.lat <= ROUTE_BOX.north && point.lon >= ROUTE_BOX.west && point.lon <= ROUTE_BOX.east;
}

/**
 * A boat route from a GPS position to a site or a point picked on the map ("lat,lon"), round the islands and reef the
 * app knows of. Null for an unknown site.
 */
export async function getBoatRoute(from: { lat: number; lon: number }, destinationId: string): Promise<BoatTrip | null> {
  await readyWith("rim-reefs.json");
  const { lat, lon } = from ?? {};
  if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error(ROUTE_BAD_POSITION);
  }
  if (!inRouteBox({ lat, lon })) throw new Error(ROUTE_OUTSIDE);
  if (typeof destinationId !== "string" || destinationId.length === 0) throw new Error(ROUTE_BAD_DESTINATION);
  const point = readPointDestination(destinationId);
  if (point && !inRouteBox(point)) throw new Error(ROUTE_BAD_DESTINATION);
  if (!(await underLimit(workerEnv()?.BOAT_ROUTES, await requestIpGroup()))) throw new Error(ROUTE_LIMITED);
  return boatRoute({ lat, lon }, destinationId, (await currentSession())?.userId ?? null);
}
