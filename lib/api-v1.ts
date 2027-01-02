import type { PinMoveResult, PinMoveView } from "./pin-move-actions";
import { MOVE_ALREADY_LOOKED_AT, PIN_MOVE_MAX_KM, PIN_MOVE_MIN_M, PIN_NOTE_MAX } from "./pin-move-limits";
import { ready } from "./ready";
import { bearerToken, currentSession } from "./auth";
import type { Session } from "./session-token";
import {
  BOAT_SPEED_MAX_KN,
  BOAT_SPEED_MIN_KN,
  DEFAULT_BOAT_SPEED_KN,
  PLAN_DAYS_MAX,
  PLAN_GONE,
  PLAN_NOT_YOURS,
  PLAN_NOT_YOURS_OR_GONE,
  PLAN_UNKNOWN,
  PLAN_NOTES_MAX,
  PLAN_STOPS_PER_DAY_MAX,
  PLAN_TITLE_MAX,
  PLAN_YEAR_MAX,
  PLAN_YEAR_MIN,
  PLANS_PER_DIVER_MAX,
  type PickerSite,
  planSize,
  STOP_NOTE_MAX,
  warnedCount,
} from "./dive-plan";
import { FORECAST_MODEL_VERSION } from "./forecast";
import type { SiteNowcast } from "./nowcast";
import { weekHour, type WeekSite } from "./nowcast-week";
import {
  compassWord,
  glanceRank,
  hourGlance,
  onCompass,
  routeDirectionLegend,
  type GlanceBearings,
  type GlanceTone,
} from "./nowcast-glance";
import type { BoatTrip } from "./boat-route-data";
import type { PhotoActionResult, ReviewActionResult, SiteReview, SiteReviews } from "./actions";
import { REVIEW_MAX } from "./site-details";
import { siteFactsLine } from "./site-facts";
import { editedSiteIds, liveTexts, originalTexts, siteContributors } from "./site-wiki";
import { EDIT_ALREADY_LOOKED_AT, EDIT_NOTE_MAX, WIKI_LABELS, WIKI_MAX, writtenByLine } from "./site-wiki-limits";
import type { SiteHistory, SiteWiki, WikiResult } from "./wiki-actions";
import { reviewDate, reviewSummaryLine } from "./review-words";
import { ringBox, type RimRing } from "./rim";
import type { FlowAtoll, FlowFieldView, FlowGap, FlowReef, FlowRim, FlowSea } from "./flow-wire";
import type { ShelterAtoll, ShelterView } from "./shelter-grid";
import { SCALE_MAX_M, SCALE_STOPS, SCALE_TICKS, SHELTER_OPACITY, shelterReadout } from "./shelter-layer";
import type { PlanLeg, PlanSummary, SavePlanResult } from "./plan-actions";
import { dayTotalLine } from "./plan-legs";
import type { PlanStopView, PlanView } from "./plan-view";
import {
  betterText,
  CONFIDENCE_WORDS,
  confidenceLabel,
  legWords,
  outlookMessage,
  seaWords,
  stopTone,
  strengthWords,
  wantWords,
  warningText,
  type LegWords,
  type StopTone,
} from "./plan-words";
import { awardLine, POINTS, ratingWorth, REVIEW_MIN_CHARS, type ReportAward } from "./points-rules";
import type { RecentReportRow } from "./recent-reports";
import { SIGN_IN_FIRST } from "./sign-in";
import { ROUTE_LIMITED_RETRY_S } from "./boat-route-limits";
import { MAX_PHOTOS_PER_SITE, photoUrl } from "./site-photos-limits";
import { SITE_TYPE_LABEL } from "./site-type";
import type {
  Atoll,
  DivePlan,
  BearingSource,
  Direction,
  ForecastRoute,
  HourForecast,
  Report,
  SeaStateHour,
  Site,
  SiteForecast,
  SiteType,
  StoreData,
  Strength,
  WikiField,
} from "./types";
import { holdsReviewerSites } from "./store";
import { WIKI_FIELDS } from "./types";

/**
 * The JSON API for the Android app (app/api/v1/*, contract in API.md). These functions only shape what the server
 * actions already return, so a response field never changes because the UI changed. Bump API_VERSION, and add a /v2
 * route, only for a change that breaks an old app: adding a field is not one.
 */
export const API_VERSION = 1;

/** A site as the app sees it: display fields only, no calibration data and no diver ids. */
export type ApiSite = {
  id: string;
  name: string;
  atollId: string;
  lat: number;
  lon: number;
  siteType: SiteType | null;
  /** The kind of site in words ("Rim pass"), as the site page says it. Null when not classified. */
  siteTypeLabel: string | null;
  /** The atoll's name, so one site's body needs no list of atolls. */
  atollName: string | null;
  /** True for a pin a diver added in the app. */
  userAdded: boolean;
  /** The web page the site's catalog entry came from; null for a pin added in the app or a catalog site with no page. */
  sourceUrl: string | null;
  diveTopM: number | null;
  diveMaxM: number | null;
  /**
   * The published dive depths and channel size in one line, as the site page says it ("5–30 m, channel 80 m wide,
   * 25 m deep"); null with none (lib/site-facts.ts siteFactsLine).
   */
  factsLine: string | null;
  /** Where `factsLine`'s figures come from: one "Source", or "Depth" and "Channel" when they are two pages. */
  factsSources: { label: string; url: string }[];
  /** True when `factsLine` gives the channel's width or depth, not only the dive depths. */
  factsChannel: boolean;
  /** True when the pin was placed from imagery, so its position is approximate. */
  approximatePin: boolean;
  pinNote: string | null;
  /** What the site is, written by divers and approved by a moderator (lib/site-wiki.ts); null when nobody has yet. */
  description: string | null;
  howToDive: string | null;
  /**
   * True when `howToDive` is still the adder's own text on a pin added in the app, false once a diver's approved edit
   * replaced it (or on a catalog site). A client hides it from a diver who blocked the adder only while this is true.
   */
  howToDiveByAdder: boolean;
  /** Nicknames of the divers whose approved edits wrote `description` and `howToDive`, in the order they first did. */
  writtenBy: string[];
  /** The credit as the web says it, "Written by Ann and Bob.", or null with nobody to credit. */
  writtenByLine: string | null;
  /** The texts ("description", "howToDive") that show a diver's approved edit: each can be reported (POST flags, kind "text"). */
  editedFields: WikiField[];
  /** Who wrote what each of `editedFields` shows (null: a former diver), so the app hides Report on a diver's own. */
  editedBy: Partial<Record<WikiField, string | null>>;
  /**
   * True when the site has an approved edit still standing, so `GET /api/v1/sites/{id}/history` has something to show
   * (the web's "History of this text" link).
   */
  textHistory: boolean;
  /** Paths on this server, oldest first. */
  photoUrls: string[];
  /**
   * The nickname of the diver who added the pin; null on a catalog site or once they deleted their account. A client
   * hides `photoUrls`, and `howToDive` while `howToDiveByAdder`, from a diver who blocked them, as the web does.
   */
  adderNickname: string | null;
};

/** The box round an atoll's outline, degrees. */
export type ApiBounds = { south: number; west: number; north: number; east: number };

/**
 * An atoll. `bounds` is the box round its outline (data/rims.json), for the app to save the atoll for offline use;
 * null when no outline is stored.
 */
export type ApiAtoll = { id: string; name: string; bounds: ApiBounds | null };

export type ApiSites = { apiVersion: number; atolls: ApiAtoll[]; sites: ApiSite[] };

/**
 * How one site-hour reads on screen, made by lib/nowcast-glance.ts as the web map and site page make it (the web map
 * fades its arrows more gently than `opacity`, webPinOpacity), so the app draws what it is given and a wording change ships with the server. Null wherever there is no arrow to draw.
 */
export type ApiGlance = {
  /** Degrees clockwise from north. */
  arrowBearing: number;
  /** "incoming", "outgoing", or "running NE" on a compass route. */
  way: string;
  /** The way in a sentence: adds "along the reef" at a wall. */
  spokenWay: string;
  /** The way with where a channel's water heads: "incoming, toward NE". Same as spokenWay off a channel. */
  wayToward: string;
  /** Strength in words: "slack", "mild", "strong", "very strong". */
  label: string;
  /** Which colour to draw it in: very strong is "stop"; along a reef or in a lagoon there is no in/out colour. */
  tone: GlanceTone;
  /** 0-1: lower confidence draws quieter. */
  opacity: number;
  /** Sort order for a list, strongest first: 0 very strong to 3 slack. */
  rank: number;
  /** True when the heading comes from the fallback heuristic, not a measurement or the atoll rim. */
  estimatedHeading: boolean;
};

export type ApiHour = HourForecast & { glance: ApiGlance | null };

/** One site's current hour, listed field by field like the forecast. */
export type ApiSiteNowcast = {
  siteId: string;
  atollId: string;
  inwardBearingDeg: number | null;
  outgoingBearingDeg: number | null;
  bearingSource: BearingSource | null;
  forecastRoute: ForecastRoute;
  alongHeadingDeg: number | null;
  hour: ApiHour | null;
  unavailable: boolean;
  stale: boolean;
  fetchedAt: number | null;
};

export type ApiNowcast = {
  apiVersion: number;
  modelVersion: string;
  /** The Maldives wall time the hours were picked for. */
  maldivesWall: string;
  nowcasts: ApiSiteNowcast[];
};

/** One way an hour can read at a site: what the app draws for it. */
export type ApiWeekLook = Pick<HourForecast, "direction" | "strength" | "confidence"> & { glance: ApiGlance };

/**
 * One site's hours for the app's time picker. An hour is a place in `looks`, since a site's week repeats a few of
 * them, so every site's week is one small body and the app still draws the server's own words and colours.
 */
export type ApiSiteWeek = {
  siteId: string;
  stale: boolean;
  fetchedAt: number | null;
  /** The first hour's Maldives wall time, "YYYY-MM-DDTHH:00". Null when the site has no hours. */
  from: string | null;
  looks: ApiWeekLook[];
  /** A place in `looks` for each hour from `from` on; -1 where that hour has no arrow to draw. */
  hours: number[];
};

export type ApiNowcastWeek = { apiVersion: number; modelVersion: string; sites: ApiSiteWeek[] };

/** The forecast as the app sees it: an allow-list, so a field added to SiteForecast is not public until listed here. */
export type ApiForecast = {
  apiVersion: number;
  modelVersion: string;
  siteId: string;
  hours: ApiHour[];
  unavailable: boolean;
  stale: boolean;
  notice: string;
  inwardBearingDeg: number | null;
  /** The outgoing heading at a curved channel; null when outgoing is opposite incoming. */
  outgoingBearingDeg: number | null;
  bearingSource: BearingSource | null;
  siteType: SiteType | null;
  forecastRoute: ForecastRoute;
  alongHeadingDeg: number | null;
  siteNote: string | null;
  fetchedAt: number | null;
  seaState: SeaStateHour[] | null;
  /** True when the sea state comes from an old cached wave or wind series. */
  seaStale: boolean;
  /** The report form's words for this site, as the web form shows them. */
  reportWays: ApiReportWays;
};

/**
 * What the two report choices say: "Incoming" / "Outgoing" at a channel, the compass points the axis runs to elsewhere
 * ("Running NE" / "Running SW"), with the question above them. A report still sends `incoming` or `outgoing`.
 */
export type ApiReportWays = {
  legend: string;
  incoming: string;
  outgoing: string;
  /** The heading "incoming" runs toward, for the app to send back with the report; null at a channel. */
  headingDeg: number | null;
};

export function apiReportWays(route: ForecastRoute, alongHeadingDeg: number | null): ApiReportWays {
  const legend = routeDirectionLegend(route, alongHeadingDeg);
  if (!onCompass(route, alongHeadingDeg)) return { legend, incoming: "Incoming", outgoing: "Outgoing", headingDeg: null };
  return { legend, incoming: `Running ${compassWord(alongHeadingDeg)}`, outgoing: `Running ${compassWord(alongHeadingDeg + 180)}`, headingDeg: alongHeadingDeg };
}

export type ApiErrorCode =
  | "not_found"
  | "bad_request"
  | "server_error"
  | "unauthorized"
  | "forbidden"
  | "needs_nickname"
  | "needs_terms"
  | "too_many";

/** Who wrote a site's texts, for apiSite: by default nobody, with how to dive it the adder's own. */
export type ApiSiteWiki = {
  writtenBy: string[];
  howToDiveEdited: boolean;
  editedFields: WikiField[];
  editedBy: Partial<Record<WikiField, string | null>>;
  textHistory: boolean;
};

export function apiSite(site: Site, atollName?: string | null, adderNickname?: string | null, wiki?: ApiSiteWiki): ApiSite {
  const userAdded = site.sourceUrl === "user";
  const facts = siteFactsLine(site);
  return {
    id: site.id,
    name: site.name,
    atollId: site.atollId,
    lat: site.lat,
    lon: site.lon,
    siteType: site.siteType ?? null,
    siteTypeLabel: site.siteType ? SITE_TYPE_LABEL[site.siteType] : null,
    atollName: atollName ?? null,
    userAdded,
    sourceUrl: userAdded || !/^https?:\/\//i.test(site.sourceUrl) ? null : site.sourceUrl,
    diveTopM: site.diveTopM ?? null,
    diveMaxM: site.diveMaxM ?? null,
    factsLine: facts?.text ?? null,
    factsSources: (facts?.sources ?? []).map((source) => ({ label: source.label, url: source.href })),
    factsChannel: facts?.hasChannel ?? false,
    approximatePin: site.pinPlacement === "imagery",
    pinNote: site.pinNote ?? null,
    description: site.description ?? null,
    howToDive: site.howToDive ?? null,
    howToDiveByAdder: userAdded && Boolean(site.howToDive) && !wiki?.howToDiveEdited,
    writtenBy: wiki?.writtenBy ?? [],
    writtenByLine: writtenByLine(wiki?.writtenBy ?? []),
    editedFields: wiki?.editedFields ?? [],
    editedBy: wiki?.editedBy ?? {},
    textHistory: wiki?.textHistory ?? false,
    photoUrls: (site.photos ?? []).map((photo) => photoUrl(site.id, photo.id)),
    adderNickname: userAdded ? (adderNickname ?? null) : null,
  };
}

/**
 * Who wrote each site's texts (lib/site-wiki.ts), for apiSite. `record` finds a site's stored record, before any edit
 * is laid over it (lib/store.ts siteRecord).
 */
export function wikiOf(store: Pick<StoreData, "users" | "siteEdits">, record: (siteId: string) => Site | null): (site: Site) => ApiSiteWiki {
  const edited = editedSiteIds(store.siteEdits);
  return (site) => {
    if (!edited.has(site.id)) return { writtenBy: [], howToDiveEdited: false, editedFields: [], editedBy: {}, textHistory: false };
    const { texts, source } = liveTexts(originalTexts(record(site.id)), store.siteEdits, site.id);
    const editedFields = WIKI_FIELDS.filter((field) => source[field] != null && texts[field] !== "");
    const nickname = (userId: string) => {
      const user = store.users.find((item) => item.id === userId);
      return user && !user.storeReview && !user.bannedAt ? user.nickname : null;
    };
    return {
      writtenBy: siteContributors(store, site.id).map((diver) => diver.nickname),
      howToDiveEdited: source.howToDive != null,
      editedFields,
      editedBy: Object.fromEntries(editedFields.map((field) => [field, nickname(source[field]!.userId)])),
      textHistory: true,
    };
  };
}

/** The nickname of whoever added each app-added pin, by user id. */
export function adderNicknames(store: Pick<StoreData, "users">): (site: Site) => string | null {
  const byId = new Map(store.users.map((user) => [user.id, user.nickname]));
  return (site) => (site.addedBy ? (byId.get(site.addedBy) ?? null) : null);
}

export function atollNameOf(atolls: readonly Atoll[], atollId: string): string | null {
  return atolls.find((atoll) => atoll.id === atollId)?.name ?? null;
}

/** Four decimals (about 11 m): a box to save, not a survey. */
function boundsOf(ring: RimRing | null): ApiBounds | null {
  if (!ring || ring.length === 0) return null;
  const box = ringBox(ring);
  const round = (value: number) => Math.round(value * 1e4) / 1e4;
  return { south: round(box.south), west: round(box.west), north: round(box.north), east: round(box.east) };
}

/** `outline` finds an atoll's outline (the route passes rimForAtoll), so no caller can leave `bounds` out by mistake. */
export function apiSites(
  sites: readonly Site[],
  atolls: readonly Atoll[],
  outline: (atoll: Atoll) => RimRing | null,
  adder: (site: Site) => string | null = () => null,
  wiki?: (site: Site) => ApiSiteWiki,
): ApiSites {
  return {
    apiVersion: API_VERSION,
    // Flow-only outlines (the map's current-flow layer) never hold a site, so the app never lists them.
    atolls: atolls.filter((atoll) => !atoll.flowOnly).map((atoll) => ({ id: atoll.id, name: atoll.name, bounds: boundsOf(outline(atoll)) })),
    sites: sites.filter((site) => !site.hidden).map((site) => apiSite(site, atollNameOf(atolls, site.atollId), adder(site), wiki?.(site))),
  };
}

/** The glance for one hour, or null when there is no hour or no bearing to point the arrow. A pick of hourGlance. */
export function apiGlance(hour: Pick<HourForecast, "direction" | "strength" | "confidence"> | null, bearings: GlanceBearings): ApiGlance | null {
  if (!hour) return null;
  const g = hourGlance("", hour, bearings, true);
  if (
    g.arrowBearing == null ||
    g.way == null ||
    g.spokenWay == null ||
    g.wayToward == null ||
    g.label == null ||
    g.tone == null ||
    g.opacity == null
  ) {
    return null;
  }
  return {
    arrowBearing: g.arrowBearing,
    way: g.way,
    spokenWay: g.spokenWay,
    wayToward: g.wayToward,
    label: g.label,
    tone: g.tone,
    opacity: g.opacity,
    rank: glanceRank(g),
    estimatedHeading: g.estimatedHeading,
  };
}

function apiHour(hour: HourForecast, bearings: GlanceBearings): ApiHour {
  return {
    time: hour.time,
    direction: hour.direction,
    strength: hour.strength,
    confidence: hour.confidence,
    levelM: hour.levelM,
    glance: apiGlance(hour, bearings),
  };
}

function apiSiteNowcast(nowcast: SiteNowcast): ApiSiteNowcast {
  return {
    siteId: nowcast.siteId,
    atollId: nowcast.atollId,
    inwardBearingDeg: nowcast.inwardBearingDeg,
    outgoingBearingDeg: nowcast.outgoingBearingDeg,
    bearingSource: nowcast.bearingSource ?? null,
    forecastRoute: nowcast.forecastRoute,
    alongHeadingDeg: nowcast.alongHeadingDeg ?? null,
    hour: nowcast.hour ? apiHour(nowcast.hour, nowcast) : null,
    unavailable: nowcast.unavailable,
    stale: nowcast.stale ?? false,
    fetchedAt: nowcast.fetchedAt ?? null,
  };
}

export function apiNowcast(nowcasts: SiteNowcast[], maldivesWall: string): ApiNowcast {
  return {
    apiVersion: API_VERSION,
    modelVersion: FORECAST_MODEL_VERSION,
    maldivesWall,
    nowcasts: nowcasts.map(apiSiteNowcast),
  };
}

function apiSiteWeek(week: WeekSite): ApiSiteWeek {
  const looks: ApiWeekLook[] = [];
  const placeOf = new Map<string, number>();
  const hours = Array.from(week.codes, (code) => {
    const known = placeOf.get(code);
    if (known != null) return known;
    const hour = weekHour({ from: week.from, codes: code }, week.from ?? "");
    const glance = hour && apiGlance(hour, week);
    const place = hour && glance ? looks.push({ ...hour, glance }) - 1 : -1;
    placeOf.set(code, place);
    return place;
  });
  return { siteId: week.siteId, stale: week.stale ?? false, fetchedAt: week.fetchedAt ?? null, from: week.from, looks, hours };
}

export function apiNowcastWeek(weeks: readonly WeekSite[]): ApiNowcastWeek {
  return { apiVersion: API_VERSION, modelVersion: FORECAST_MODEL_VERSION, sites: weeks.map(apiSiteWeek) };
}

export function apiForecast(site: Site, forecast: SiteForecast): ApiForecast {
  const bearings: GlanceBearings = {
    inwardBearingDeg: forecast.inwardBearingDeg,
    // The curved outgoing heading of the channel the forecast is for: the followed site's at a pin that follows one.
    outgoingBearingDeg: forecast.outgoingBearingDeg ?? null,
    bearingSource: forecast.bearingSource,
    forecastRoute: forecast.forecastRoute,
    alongHeadingDeg: forecast.alongHeadingDeg,
  };
  return {
    apiVersion: API_VERSION,
    modelVersion: FORECAST_MODEL_VERSION,
    siteId: site.id,
    hours: forecast.hours.map((hour) => apiHour(hour, bearings)),
    unavailable: forecast.unavailable,
    stale: forecast.stale,
    notice: forecast.notice,
    inwardBearingDeg: forecast.inwardBearingDeg,
    outgoingBearingDeg: bearings.outgoingBearingDeg,
    bearingSource: forecast.bearingSource,
    siteType: forecast.siteType,
    forecastRoute: forecast.forecastRoute,
    alongHeadingDeg: forecast.alongHeadingDeg,
    siteNote: forecast.siteNote,
    fetchedAt: forecast.fetchedAt,
    seaState: forecast.seaState,
    seaStale: forecast.seaStale,
    reportWays: apiReportWays(forecast.forecastRoute, forecast.alongHeadingDeg),
  };
}

/**
 * How long the phone and any cache in between may keep a response. The marine series refresh every few hours and a
 * report can move the next hours, so five minutes fresh, then up to a day served while a new copy is fetched.
 */
export const API_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=86400";

export function apiJson(body: unknown, init?: { status?: number; cacheControl?: string }): Response {
  return Response.json(body, {
    status: init?.status ?? 200,
    headers: { "Cache-Control": init?.cacheControl ?? API_CACHE_CONTROL },
  });
}

export function apiError(status: number, code: ApiErrorCode, message: string): Response {
  return apiJson({ error: { code, message } }, { status, cacheControl: "no-store" });
}

/** Runs a handler and turns a throw into a JSON 500, logged, never the error's own text. */
export async function apiHandler(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    console.error("API v1 request failed", error);
    return apiError(500, "server_error", "Something went wrong. Try again.");
  }
}

/** For anything about one diver: never kept by the phone's HTTP cache or any cache in between. */
export const API_NO_STORE = "private, no-store";

/** A list of sites' cache line: the usual one, or never kept when it holds sites only the store-review account sees. */
export function siteListCache(sites: readonly Site[], usual: string = API_CACHE_CONTROL): string {
  return holdsReviewerSites(sites) ? API_NO_STORE : usual;
}

/** The request body's media type, lower case and without parameters: "application/json", "image/jpeg", or "". */
export function requestType(request: Request): string {
  return (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
}

/**
 * A write's JSON body as an object, or the error response to send. Only `application/json` is read: a browser cannot
 * send that to another site's address without asking first (CORS), and this API answers no such question.
 */
export async function apiJsonBody(request: Request): Promise<Record<string, unknown> | Response> {
  if (requestType(request) !== "application/json") return apiError(415, "bad_request", "Send the body as application/json.");
  try {
    const body: unknown = await request.json();
    if (body !== null && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // Falls through to the error below.
  }
  return apiError(400, "bad_request", "The body is not a JSON object.");
}

/**
 * A photo upload's body: the JPEG itself (`Content-Type: image/jpeg`), at most `max` bytes, or the error to send (415
 * for another type, 413 past the limit). Read no further than the limit, so a body sent without a length is cut off
 * there, not buffered whole. Like JSON, image/jpeg is not a type a browser sends across sites without a CORS check.
 */
export async function apiJpegBody(request: Request, max: number): Promise<Uint8Array<ArrayBuffer> | Response> {
  if (requestType(request) !== "image/jpeg") return apiError(415, "bad_request", "Send the photo as image/jpeg.");
  const tooLarge = () => apiError(413, "bad_request", "That photo is too large.");
  if (Number(request.headers.get("content-length") ?? Number.NaN) > max) return tooLarge();
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return tooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/** The 429 for a visitor who asked for too many boat routes in a minute (BOAT_ROUTES in wrangler.jsonc). */
export function apiRoutesBusy(): Response {
  const busy = apiError(429, "too_many", "Many routes were asked for at once. Try again in a minute.");
  busy.headers.set("Retry-After", String(ROUTE_LIMITED_RETRY_S));
  return busy;
}

/** A photo upload's own key, a random UUID the app keeps for a picked photo: sent again, it is the same photo (newPhotoId). */
export const PHOTO_KEY_HEADER = "X-Photo-Key";

/** A photo as the server actions take it: form field "photo", and "key" when the app sent one. */
export function photoForm(bytes: Uint8Array<ArrayBuffer>, key: string | null = null): FormData {
  const form = new FormData();
  if (key) form.set("key", key);
  form.set("photo", new Blob([bytes], { type: "image/jpeg" }), "photo.jpg");
  return form;
}

/**
 * The 401 to send when a request that needs a diver has no `Authorization: Bearer` header, else null. Writes take the
 * app's token only, never the web's cookie, so a page on another site cannot file a report as a signed-in visitor.
 */
export function apiNeedsToken(request: Request): Response | null {
  return bearerToken(request.headers.get("authorization")) ? null : apiError(401, "unauthorized", "Sign in first.");
}

/** A diver's report as the site page lists it: words made on the server, and the nickname only. */
export type ApiRecentReport = {
  time: string;
  /** "Tue 30 Sep 09:00". */
  when: string;
  /** "2 days ago". */
  ago: string;
  /** "Incoming", "Outgoing", or "Running NE". */
  way: string;
  strength: string;
  /** What the forecast said at that hour, and how the report compares: "match", "close", "strength" or "miss". */
  forecast: { way: string; strength: string; match: string } | null;
  /** Filed before the site was read along its axis, so its in/out cannot be turned into a compass way. */
  beforeAxis: boolean;
  /** Nickname; null for reports from before sign-in. */
  by: string | null;
};

export type ApiRecentReports = { apiVersion: number; siteId: string; reports: ApiRecentReport[] };

export function apiRecentReports(siteId: string, rows: readonly RecentReportRow[]): ApiRecentReports {
  return {
    apiVersion: API_VERSION,
    siteId,
    reports: rows.map((row) => ({
      time: row.time,
      when: row.when,
      ago: row.ago,
      way: row.way,
      strength: row.strength,
      forecast: row.forecast
        ? { way: row.forecast.way, strength: row.forecast.strength, match: row.forecast.match }
        : null,
      beforeAxis: row.beforeAxis,
      by: row.by,
    })),
  };
}

/** A saved report: what was filed and what it earned. No diver id, and not the saved prediction. */
export type ApiReportSaved = {
  apiVersion: number;
  report: { id: string; siteId: string; time: string; direction: Direction; strength: Strength };
  /** `line` is what it earned in words, as the web form says it. */
  award: { points: number; reasons: string[]; uncounted: string | null; line: string } | null;
};

export function apiReportSaved(report: Report, award: ReportAward | null): ApiReportSaved {
  return {
    apiVersion: API_VERSION,
    report: {
      id: report.id,
      siteId: report.siteId,
      time: report.time,
      direction: report.direction,
      strength: report.strength,
    },
    award: award
      ? { points: award.points, reasons: [...award.reasons], uncounted: award.uncounted ?? null, line: awardLine(award) }
      : null,
  };
}

/** A dive plan as the app shows it (GET /api/v1/plans/{id}): every word made here, from the plan page's own rules. */
export type ApiPlan = {
  apiVersion: number;
  id: string;
  title: string;
  notes: string | null;
  boatSpeedKn: number;
  /** "17–23 Nov 2026". */
  span: string;
  ownerNickname: string | null;
  /** The signed-in diver made it: only they change it (on the web for now). */
  isOwner: boolean;
  /** The public page, to share. */
  webPath: string;
  updatedAt: string;
  /** Maldives wall time the plan was read. */
  nowWall: string;
  days: ApiPlanDay[];
};

export type ApiPlanDay = {
  date: string;
  /** "Tue 17 Nov". */
  label: string;
  today: boolean;
  past: boolean;
  /** Dives still ahead with a warning. */
  toCheck: number;
  stops: ApiPlanStop[];
};

export type ApiPlanStop = {
  siteId: string;
  name: string;
  lat: number;
  lon: number;
  /** "Pass · South Male · 5–30 m". */
  facts: string;
  howToDive: string | null;
  /** "HH:MM". */
  time: string;
  note: string | null;
  /** "Wanted: incoming" at a channel, or null. */
  want: string | null;
  /** forecast | unavailable | beyond | past. */
  status: string;
  /** Without a forecast hour: what to say instead. */
  message: string | null;
  /** "Incoming, toward NE"; null without a forecast hour. */
  way: string | null;
  arrowBearing: number | null;
  /** "Very strong", and whether it is (the page's warning colour). */
  strength: string | null;
  veryStrong: boolean;
  /** The stop colour for the marker: incoming | outgoing | stop | none. */
  tone: StopTone;
  /** "Sea rough · 1.2 m" and whether that is rough. */
  sea: string | null;
  seaRough: boolean;
  /** "fairly sure", and the line the page shows: "Forecast: fairly sure". */
  confidence: string | null;
  confidenceLabel: string | null;
  warnings: string[];
  /** With warnings, until the dive starts: the better window still ahead that day, or that there is none. */
  better: string | null;
  /** Once the dive is over and still reportable: its wall time, for the report form. */
  reportTime: string | null;
};

export function apiPlan(view: PlanView): ApiPlan {
  const today = view.nowWall.slice(0, 10);
  return {
    apiVersion: API_VERSION,
    id: view.id,
    title: view.title,
    notes: view.notes,
    boatSpeedKn: view.boatSpeedKn,
    span: view.span,
    ownerNickname: view.ownerNickname,
    isOwner: view.isOwner,
    webPath: `/plans/${view.id}`,
    updatedAt: view.updatedAt,
    nowWall: view.nowWall,
    days: view.days.map((day) => ({
      date: day.date,
      label: day.label,
      today: day.date === today,
      past: day.date < today,
      toCheck: warnedCount(day.stops),
      stops: day.stops.map((stop) => apiPlanStop(day.date, stop)),
    })),
  };
}

function apiPlanStop(date: string, stop: PlanStopView): ApiPlanStop {
  const outlook = stop.outlook;
  const forecast = outlook.status === "forecast" ? outlook : null;
  return {
    siteId: stop.siteId,
    name: stop.name,
    lat: stop.lat,
    lon: stop.lon,
    facts: stop.facts,
    howToDive: stop.howToDive,
    time: stop.time,
    note: stop.note,
    want: wantWords(stop.want),
    status: outlook.status,
    message: outlook.status === "forecast" ? null : outlookMessage(outlook),
    way: stop.way,
    arrowBearing: forecast && forecast.hour.strength !== "slack" ? stop.arrowDeg : null,
    strength: forecast ? strengthWords(forecast.hour.strength) : null,
    veryStrong: forecast?.hour.strength === "too_strong",
    tone: stopTone(outlook, stop.route),
    sea: forecast?.sea ? seaWords(forecast.sea.band, forecast.sea.feltM) : null,
    seaRough: forecast?.sea?.band === "rough",
    confidence: forecast ? CONFIDENCE_WORDS[forecast.hour.confidence] : null,
    confidenceLabel: forecast ? confidenceLabel(forecast.hour.confidence) : null,
    warnings: forecast ? forecast.warnings.map((warning) => warningText(warning, forecast.hour.time)) : [],
    better: forecast && forecast.warnings.length > 0 ? betterText(forecast, stop.betterWay) : null,
    reportTime: stop.reportHref ? `${date}T${stop.time}` : null,
  };
}

/** One day's boat legs (GET /api/v1/plans/{id}/days/{index}/legs), in words, with the track to draw. */
export type ApiPlanLeg = LegWords & {
  /** Index of the dive the leg leaves from, among the day's dives. */
  from: number;
  lengthKm: number;
  minutes: number;
  routed: boolean;
  /** [lat, lon] pairs. */
  points: [number, number][];
};

export type ApiPlanLegs = {
  apiVersion: number;
  planId: string;
  dayIndex: number;
  /** "4.2 nm by boat · about 35 min at 8 kn", the plan page's day line; null with no legs. */
  total: string | null;
  legs: ApiPlanLeg[];
};

export function apiPlanLegs(
  planId: string,
  dayIndex: number,
  legs: readonly PlanLeg[],
  speedKn: number,
): ApiPlanLegs {
  return {
    apiVersion: API_VERSION,
    planId,
    dayIndex,
    total: dayTotalLine(legs, speedKn),
    legs: legs.map((leg) => ({
      ...legWords(leg, speedKn, leg.fromTime, leg.toTime),
      from: leg.from,
      lengthKm: Math.round(leg.lengthKm * 1000) / 1000,
      minutes: Number.isFinite(leg.minutes) ? Math.round(leg.minutes) : 0,
      routed: leg.routed,
      points: leg.points.map(([lat, lon]) => [Math.round(lat * 1e5) / 1e5, Math.round(lon * 1e5) / 1e5]),
    })),
  };
}

/** The signed-in diver's plans (GET /api/v1/plans). */
export type ApiPlanSummaries = {
  apiVersion: number;
  /** What the editor allows (lib/dive-plan.ts), so the app checks the same limits before it sends. */
  limits: ApiPlanLimits;
  plans: { id: string; title: string; span: string; size: string; first: string; last: string; updatedAt: string }[];
};

export function apiPlanSummaries(plans: readonly PlanSummary[]): ApiPlanSummaries {
  return {
    apiVersion: API_VERSION,
    limits: PLAN_LIMITS,
    plans: plans.map((plan) => ({
      id: plan.id,
      title: plan.title,
      span: plan.span,
      size: planSize(plan.days, plan.dives),
      first: plan.first,
      last: plan.last,
      updatedAt: plan.updatedAt,
    })),
  };
}

export type ApiPlanLimits = {
  titleMax: number;
  notesMax: number;
  diveNoteMax: number;
  daysMax: number;
  divesPerDayMax: number;
  plansMax: number;
  boatSpeedMinKn: number;
  boatSpeedMaxKn: number;
  boatSpeedDefaultKn: number;
  /** The years a day may fall in. */
  yearMin: number;
  yearMax: number;
};

export const PLAN_LIMITS: ApiPlanLimits = {
  titleMax: PLAN_TITLE_MAX,
  notesMax: PLAN_NOTES_MAX,
  diveNoteMax: STOP_NOTE_MAX,
  daysMax: PLAN_DAYS_MAX,
  divesPerDayMax: PLAN_STOPS_PER_DAY_MAX,
  plansMax: PLANS_PER_DIVER_MAX,
  boatSpeedMinKn: BOAT_SPEED_MIN_KN,
  boatSpeedMaxKn: BOAT_SPEED_MAX_KN,
  boatSpeedDefaultKn: DEFAULT_BOAT_SPEED_KN,
  yearMin: PLAN_YEAR_MIN,
  yearMax: PLAN_YEAR_MAX,
};

/**
 * A plan as its owner edits it (GET /api/v1/plans/{id}/edit): exactly what PUT takes back, so the app sends the same
 * shape it read. No owner id: only the owner gets this body.
 */
export type ApiEditablePlan = {
  apiVersion: number;
  id: string;
  title: string;
  notes: string | null;
  boatSpeedKn: number;
  days: { date: string; stops: { siteId: string; time: string; note: string | null; want: string | null }[] }[];
  updatedAt: string;
  limits: ApiPlanLimits;
};

export function apiEditablePlan(plan: DivePlan): ApiEditablePlan {
  return {
    apiVersion: API_VERSION,
    id: plan.id,
    title: plan.title,
    notes: plan.notes ?? null,
    boatSpeedKn: plan.boatSpeedKn,
    days: plan.days.map((day) => ({
      date: day.date,
      stops: day.stops.map((stop) => ({ siteId: stop.siteId, time: stop.time, note: stop.note ?? null, want: stop.want ?? null })),
    })),
    updatedAt: plan.updatedAt,
    limits: PLAN_LIMITS,
  };
}

/**
 * A plan body from the app as the editor's checks take it: nulls read as left out, and a day sent with no list of dives
 * as a day with none (the Android app left an empty list out).
 */
export function planInputFromApi(body: Record<string, unknown>): unknown {
  const days = Array.isArray(body.days)
    ? body.days.map((day) => {
        if (day === null || typeof day !== "object") return day;
        const { stops, ...rest } = day as Record<string, unknown>;
        return {
          ...rest,
          stops: Array.isArray(stops)
            ? stops.map((stop) => (stop !== null && typeof stop === "object" ? withoutNulls(stop as Record<string, unknown>) : stop))
            : (stops ?? []),
        };
      })
    : body.days;
  return { ...withoutNulls(body), days };
}

function withoutNulls(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null));
}

/** savePlan's answer as the API's: the saved plan's id, or the editor's own words with a status. */
export function apiPlanSaved(result: SavePlanResult, created: boolean): Response {
  if (result.ok) {
    return apiJson({ apiVersion: API_VERSION, id: result.id }, { status: created ? 201 : 200, cacheControl: API_NO_STORE });
  }
  return apiPlanRefused(result.error);
}

/** A refused plan write: who may not, what is gone, or what to fix, in the web editor's words. */
export function apiPlanRefused(message: string): Response {
  if (message === SIGN_IN_FIRST) return apiError(401, "unauthorized", "Sign in again.");
  if (message === PLAN_GONE || message === PLAN_NOT_YOURS_OR_GONE || message === PLAN_UNKNOWN) {
    return apiError(404, "not_found", message);
  }
  if (message === PLAN_NOT_YOURS) return apiError(403, "forbidden", message);
  return apiError(400, "bad_request", message);
}

/** The plan editor's site picker (GET /api/v1/plan-sites). */
export type ApiPlanSites = { apiVersion: number; today: string; sites: PickerSite[] };

export function apiPlanSites(sites: readonly PickerSite[], today: string): ApiPlanSites {
  return {
    apiVersion: API_VERSION,
    today,
    sites: sites.map((site) => ({ id: site.id, name: site.name, atoll: site.atoll, channel: site.channel })),
  };
}

/** Five decimals, about a metre: enough for a route line. */
function roundCoord(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}

function roundTo(value: number, places: number): number {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
}

/** A boat route with the current along it (GET /api/v1/boat-route). */
export type ApiBoatRoute = {
  apiVersion: number;
  points: [number, number][];
  lengthKm: number;
  directKm: number;
  routed: boolean;
  /** The map shows no clear way: over reef or shallows, or over land, which apps that do not know `crossesLand` warn of by this. */
  crossesReef: boolean;
  crossesLand: boolean;
  /** Mapped reef or shallows on the way, whether or not the line crosses land too. */
  crossesMappedReef: boolean;
  gaps: { lat: number; lon: number; widthM: number; shallow: boolean }[];
  current: {
    stepKm: number;
    samples: number[];
    sources: {
      siteId: string | null;
      name: string;
      hours: { timeMs: number; eastKn: number; northKn: number; strength: Strength | null }[];
    }[];
  } | null;
};

/** getBoatRoute's trip as the API's: the same fields the web panel reads, rounded. */
export function apiBoatRoute(trip: BoatTrip): ApiBoatRoute {
  return {
    apiVersion: API_VERSION,
    points: trip.points.map(([lat, lon]) => [roundCoord(lat), roundCoord(lon)]),
    lengthKm: roundTo(trip.lengthKm, 3),
    directKm: roundTo(trip.directKm, 3),
    routed: trip.routed,
    crossesReef: trip.crossesReef || trip.crossesLand,
    crossesLand: trip.crossesLand,
    crossesMappedReef: trip.crossesReef,
    gaps: trip.gaps.map((gap) => ({
      lat: roundCoord(gap.lat),
      lon: roundCoord(gap.lon),
      widthM: Math.round(gap.widthM),
      shallow: gap.shallow,
    })),
    current: trip.current
      ? {
          stepKm: roundTo(trip.current.stepKm, 4),
          samples: [...trip.current.samples],
          sources: trip.current.sources.map((source) => ({
            siteId: source.siteId,
            name: source.name,
            hours: source.hours.map((hour) => ({
              timeMs: hour.timeMs,
              eastKn: roundTo(hour.eastKn, 2),
              northKn: roundTo(hour.northKn, 2),
              strength: hour.strength,
            })),
          })),
        }
      : null,
  };
}

/** One atoll's field on one of its grids: the bytes as lib/shelter-field.ts sets them out, in base64. */
export type ApiShelterAtoll = ShelterAtoll;

export type ApiShelterScale = {
  /** The top of the colour scale, metres of felt height; anything higher takes the last colour. */
  maxM: number;
  /** Colours at these heights, blended in between. */
  stops: { m: number; color: string }[];
  /** The legend's named points. */
  ticks: { label: string; m: number }[];
  /** How opaque the shading is drawn over the map. */
  opacity: number;
};

export type ApiShelter = {
  apiVersion: number;
  time: string;
  hours: string[];
  stale: boolean;
  atolls: ApiShelterAtoll[];
  scale: ApiShelterScale;
};

function hex(rgb: readonly number[]): string {
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

/** The sheltered-water layer for a view, as getShelter gives the web map, with the colour scale its legend draws. */
export function apiShelter(view: ShelterView): ApiShelter {
  return {
    apiVersion: API_VERSION,
    time: view.time,
    hours: [...view.hours],
    stale: view.stale,
    atolls: view.atolls.map((atoll) => ({ ...atoll })),
    scale: {
      maxM: SCALE_MAX_M,
      stops: SCALE_STOPS.map(({ m, rgb }) => ({ m, color: hex(rgb) })),
      ticks: SCALE_TICKS.map((tick) => ({ ...tick })),
      opacity: SHELTER_OPACITY,
    },
  };
}

export type ApiShelterShapes = {
  apiVersion: number;
  wayId: string;
  /** The atoll outline, [lat, lon]. */
  outline: number[][];
  /** The islands in and round it, each a ring of [lat, lon]. */
  islands: number[][][];
};

export function apiShelterShapes(wayId: string, shapes: { outline: RimRing; islands: RimRing[] }): ApiShelterShapes {
  const ring = (points: RimRing) => points.map(([lat, lon]) => [roundCoord(lat), roundCoord(lon)]);
  return { apiVersion: API_VERSION, wayId, outline: ring(shapes.outline), islands: shapes.islands.map(ring) };
}

/** GET /api/v1/flow: one hour of the map's current-flow animation (lib/flow-wire.ts FlowFieldView, allow-listed). */
export type ApiFlowField = {
  apiVersion: number;
  time: string;
  /** Outlines left out this hour (series not cached yet, or a failure): ask again in a while. */
  missing: number;
  /** Islands outside every outline, and those of an outline left out this hour (`missing`), as boxes: the open sea stops there. */
  land: FlowBox[];
  /** The ocean model's current over the whole chain; absent while there is none: the ring points then stand in. */
  sea?: FlowSea;
  atolls: ApiFlowAtoll[];
};

type FlowBox = { south: number; north: number; west: number; east: number };

export type ApiFlowAtoll = {
  wayId: string;
  atollId: string;
  box: FlowBox | null;
  lagoon: FlowAtoll["lagoon"];
  ocean: FlowAtoll["ocean"];
  channels: FlowAtoll["channels"];
  /** Catalog wall sites (outer and strait walls): near each pin the map turns the water along the reef to its forecast. */
  walls: string[];
  gaps: FlowGap[];
  reef: FlowReef[];
  /** The outline's open stretches, where its lagoon was solved as one body of water; absent where it was not. */
  rim?: FlowRim[];
};

const seaOut = ({ south, west, stepLat, stepLon, rows, columns, scale, vectors }: FlowSea): FlowSea => ({ south, west, stepLat, stepLon, rows, columns, scale, vectors });

export function apiFlowField(view: FlowFieldView): ApiFlowField {
  const box = (item: FlowBox): FlowBox => ({ south: item.south, north: item.north, west: item.west, east: item.east });
  return {
    apiVersion: API_VERSION,
    time: view.time,
    missing: view.missing ?? 0,
    land: (view.land ?? []).map(box),
    ...(view.sea ? { sea: seaOut(view.sea) } : {}),
    atolls: view.atolls.map((atoll) => ({
      wayId: atoll.wayId,
      atollId: atoll.atollId,
      box: atoll.box ? box(atoll.box) : null,
      lagoon: atoll.lagoon
        ? {
            south: atoll.lagoon.south,
            west: atoll.lagoon.west,
            stepLat: atoll.lagoon.stepLat,
            stepLon: atoll.lagoon.stepLon,
            rows: atoll.lagoon.rows,
            columns: atoll.lagoon.columns,
            vectors: atoll.lagoon.vectors,
          }
        : null,
      ocean: atoll.ocean.map(({ lat, lon, east, north }) => ({ lat, lon, east, north })),
      channels: atoll.channels.map(({ id, widthM }) => ({ id, widthM })),
      walls: [...(atoll.walls ?? [])],
      gaps: (atoll.gaps ?? []).map(({ lat, lon, widthM, headingDeg, knots, siteIds, bandKnots, areaM2, meanKnots, inward }) => ({
        lat,
        lon,
        widthM,
        headingDeg,
        knots,
        siteIds: [...siteIds],
        ...(bandKnots != null ? { bandKnots } : {}),
        ...(areaM2 != null && meanKnots != null ? { areaM2, meanKnots, inward: inward === true } : {}),
      })),
      reef: (atoll.reef ?? []).map(({ lat, lon, knots, across }) => ({ lat, lon, knots, ...(across != null ? { across } : {}) })),
      ...(atoll.rim ? { rim: atoll.rim.map(({ lat, lon, lengthM, depthM, knots }) => ({ lat, lon, lengthM, depthM, knots })) } : {}),
    })),
  };
}

/** GET /api/v1/flow/shapes/{wayId}: the current-flow animation's walls round one outline. */
export type ApiFlowShapes = {
  apiVersion: number;
  wayId: string;
  /** The atoll outline, [lat, lon]. */
  outline: number[][];
  /** The islands over the outline's flow raster, each a ring of [lat, lon]. */
  islands: number[][][];
  /** The reef tops along the rim: each shape its outer ring then its pools, rings in the Atlas tiles' delta encoding. */
  reefs: number[][][];
  /** The outlines of the other atolls that reach into the outline's flow raster; absent when there are none. */
  neighbours?: { wayId: string; outline: number[][] }[];
};

export function apiFlowShapes(wayId: string, shapes: { outline: RimRing; islands: RimRing[]; reefs?: number[][][]; neighbours?: { wayId: string; outline: RimRing }[] }): ApiFlowShapes {
  const ring = (points: RimRing) => points.map(([lat, lon]) => [roundCoord(lat), roundCoord(lon)]);
  return {
    apiVersion: API_VERSION,
    wayId,
    outline: ring(shapes.outline),
    islands: shapes.islands.map(ring),
    reefs: (shapes.reefs ?? []).map((shape) => shape.map((flat) => [...flat])),
    ...(shapes.neighbours ? { neighbours: shapes.neighbours.map(({ wayId: id, outline }) => ({ wayId: id, outline: ring(outline) })) } : {}),
  };
}

export type ApiShelterPoint = {
  apiVersion: number;
  time: string;
  /** False where the layer has no water to read (an island, or far from any atoll); the rest is then null. */
  inLayer: boolean;
  /** The traced sea state, or null where the layer reaches but has no wave or wind data that hour. */
  seaState: SeaStateHour | null;
  /** The readout as the web map's popup words it: "Moderate · 0.7 m felt", then the detail and the hour. */
  head: string | null;
  detail: string | null;
};

export function apiShelterPoint(time: string, hour: SeaStateHour | "unknown" | null): ApiShelterPoint {
  if (hour == null) return { apiVersion: API_VERSION, time, inLayer: false, seaState: null, head: null, detail: null };
  const words = shelterReadout(hour, time);
  return {
    apiVersion: API_VERSION,
    time,
    inLayer: true,
    seaState: hour === "unknown" ? null : hour,
    head: words.head,
    detail: words.body,
  };
}

/** One diver's review: their nickname only, never their id. */
export type ApiReview = {
  nickname: string;
  score: number;
  review: string | null;
  /** Paths under the site, `/site-photos/<site>/<photo>.jpg`; `id` names one for deleting your own. */
  photos: { id: string; url: string }[];
  /** ISO UTC, when the score, text or photos last changed. */
  updatedAt: string;
  /** "9 Nov 2026", Maldives date. */
  date: string;
};

export type ApiReviews = {
  apiVersion: number;
  siteId: string;
  /** The mean of every diver's score (one decimal), how many there are, and the signed-in diver's own. */
  summary: { average: number | null; count: number; mine: number | null };
  /** "4.2 from 5 divers", or "No ratings yet". */
  summaryLine: string;
  /** Other divers' reviews with text or photos, newest first. */
  reviews: ApiReview[];
  /** The signed-in diver's own (null when signed out or not rated). */
  mine: ApiReview | null;
  /** What a first rating of a site earns, for "rate it for 3 points". */
  ratingPoints: number;
  /** What a photo or a review of `reviewMinChars` characters adds to it. */
  reviewPoints: number;
  reviewMinChars: number;
  /** What the signed-in diver's own rating is worth now, lost when they remove it. Null when not rated. */
  myPoints: number | null;
  /** The limits the web form shows: characters in a review, photos on one. */
  reviewMaxChars: number;
  maxPhotos: number;
};

function apiReview(review: SiteReview): ApiReview {
  return {
    nickname: review.nickname,
    score: review.score,
    review: review.review,
    photos: review.photos.map((photo) => ({ id: photo.id, url: photo.url })),
    updatedAt: review.updatedAt,
    date: reviewDate(review.updatedAt),
  };
}

/** The site page's ratings and reviews card, as getSiteReviews gives the web, without any diver's id. */
export function apiReviews(siteId: string, reviews: SiteReviews): ApiReviews {
  return {
    apiVersion: API_VERSION,
    siteId,
    summary: { ...reviews.summary },
    summaryLine: reviewSummaryLine(reviews.summary),
    reviews: reviews.reviews.map(apiReview),
    mine: reviews.mine ? apiReview(reviews.mine) : null,
    ratingPoints: POINTS.rating,
    reviewPoints: POINTS.review,
    reviewMinChars: REVIEW_MIN_CHARS,
    myPoints: reviews.mine ? ratingWorth(reviews.mine) : null,
    reviewMaxChars: REVIEW_MAX,
    maxPhotos: MAX_PHOTOS_PER_SITE,
  };
}

/**
 * A review action's result as the API's answer: the whole card again (`status` on success), or its refusal. The
 * actions give their reasons in words for the diver; signed out is 401 and an unknown site 404.
 */
export function apiReviewResult(siteId: string, result: ReviewActionResult | PhotoActionResult, reviews: SiteReviews | null, status = 200): Response {
  if (!result.ok) {
    if (result.error === SIGN_IN_FIRST) return apiError(401, "unauthorized", "Sign in again.");
    if (result.error === "Unknown site.") return apiError(404, "not_found", "Unknown site.");
    return apiError(400, "bad_request", result.error);
  }
  const card = "reviews" in result ? result.reviews : reviews;
  if (!card) return apiError(500, "server_error", "Something went wrong. Try again.");
  return apiJson(apiReviews(siteId, card), { status, cacheControl: API_NO_STORE });
}

/** POST /api/v1/sites and its photos: the site as GET /api/v1/sites/{id} gives it. */
export type ApiSiteSaved = { apiVersion: number; site: ApiSite };

export function apiSiteSaved(site: Site, atollName: string | null, status: number, adderNickname: string | null = null, wiki?: ApiSiteWiki): Response {
  return apiJson({ apiVersion: API_VERSION, site: apiSite(site, atollName, adderNickname, wiki) } satisfies ApiSiteSaved, { status, cacheControl: API_NO_STORE });
}

/** One row of a scoreboard: the nickname (which opens their page), the words under it and the number at the end. */
export type ApiScoreRow = {
  rank: number;
  nickname: string;
  /** "12 reports · 5 sites · 3 ratings · 2 ★", or "3 reported by other divers". */
  detail: string;
  /** `detail` without the count of badges, for an app that shows `badges` as icons. */
  contributions: string;
  /** Earned badges, in the order the badge list has them. */
  badges: { id: string; label: string }[];
  score: number;
  /** "site" or "sites" on the new-sites board; null where the score is points. */
  unit: string | null;
  /** The signed-in diver's own row (always false without a token). */
  isMe: boolean;
};

export type ApiScoreboard = {
  apiVersion: number;
  board: "month" | "all" | "sites";
  /** "Top contributors" or "Site scouts". */
  title: string;
  /** The line under the title, as the web board says it. */
  note: string;
  /** What to say when there are no rows yet. */
  empty: string;
  rows: ApiScoreRow[];
  /** On the new-sites board: the newest sites and who added them, newest first. Empty on the others. */
  newest: { siteId: string; name: string; nickname: string }[];
};

/** A diver's public page (app/divers/[id]): never their email or id. */
export type ApiDiver = {
  apiVersion: number;
  nickname: string;
  about: string;
  /** "Diving with us since Oct 2026 · #3 all time". */
  sinceLine: string;
  points: number;
  reports: number;
  /** Different sites reported at. */
  reportSites: number;
  ratings: number;
  /** Site edits a moderator approved that earned points. */
  siteEdits: number;
  sitesAdded: number;
  allRank: number | null;
  /** Earned badges only. */
  badges: { id: string; label: string; detail: string }[];
  /** Their reports, newest first, as a site's page words them; empty for a diver the viewer blocked, as the three lists below. */
  recentReports: (Omit<ApiRecentReport, "by" | "beforeAxis"> & { siteId: string; siteName: string })[];
  /** "The forecast matched 3 of 4 reports."; null when no report has a forecast saved. */
  forecastLine: string | null;
  /** Sites with a text of theirs a moderator approved, newest first. */
  descriptions: { siteId: string; name: string }[];
  /** Their ratings with words or photos, newest first; `detail` "Rated 4 of 5 · 2 photos · Dec 2026". */
  reviews: { siteId: string; name: string; detail: string; review: string | null }[];
  /** The sites they added, newest first. */
  addedSites: { siteId: string; name: string; detail: string }[];
  /** The signed-in diver's own page (always false without a token). */
  isMe: boolean;
  /** The signed-in diver blocked this one (always false without a token): the app hides the About me. */
  blockedByMe: boolean;
};

/**
 * Who is asking a public read that marks the asker's own row: the token's diver, null without a token (the web's
 * cookie is ignored, so the answer is the same for everyone and the phone may keep it a minute), or the 401 to send
 * for a token the server turns down, so the app drops it.
 */
export async function apiViewer(request: Request): Promise<Session | null | Response> {
  if (bearerToken(request.headers.get("authorization")) === undefined) return null;
  // The store first: before it is loaded a token signed out everywhere, banned or deleted still reads as good.
  await ready();
  return (await currentSession()) ?? apiError(401, "unauthorized", "Sign in again.");
}

/** A public read's cache line: a minute without a token; never kept when it holds the asker's own row. */
export function viewerCache(viewer: Session | null): string {
  return viewer ? API_NO_STORE : "private, max-age=60";
}

/**
 * GET/POST /api/v1/sites/{id}/texts and DELETE …/texts/{editId}: the app's edit form for a site's description and how
 * to dive it (lib/wiki-actions.ts). Nicknames and diver ids stay out: the credits are on the site itself.
 */
export type ApiSiteTexts = {
  apiVersion: number;
  siteId: string;
  /** The live texts, as the site shows them; how to dive it is "" while `adderTextHidden`. */
  texts: { description: string; howToDive: string };
  canEdit: boolean;
  needsTerms: boolean;
  /** A moderator's edit goes live at once. */
  moderator: boolean;
  adderTextHidden: boolean;
  /** The diver's edit waiting for review, or the last one looked at in 30 days. */
  mine: {
    id: string;
    status: "pending" | "approved" | "rejected";
    changes: { description?: string; howToDive?: string };
    note: string | null;
    rejectReason: string | null;
    /** Approved and not taken back since: the diver is in the site's credits for it. */
    standing: boolean;
    at: string;
  } | null;
  /** True after a send that went live at once (a moderator's). */
  live: boolean;
  limits: { description: number; howToDive: number; note: number };
};

export function apiSiteTexts(wiki: SiteWiki, live = false): ApiSiteTexts {
  const mine = wiki.mine;
  return {
    apiVersion: API_VERSION,
    siteId: wiki.siteId,
    texts: { description: wiki.texts.description, howToDive: wiki.texts.howToDive },
    canEdit: wiki.canEdit,
    needsTerms: wiki.needsTerms,
    moderator: wiki.moderator,
    adderTextHidden: wiki.adderTextHidden,
    mine: mine
      ? {
          id: mine.id,
          status: mine.status,
          changes: {
            ...(mine.changes.description != null ? { description: mine.changes.description } : {}),
            ...(mine.changes.howToDive != null ? { howToDive: mine.changes.howToDive } : {}),
          },
          note: mine.note,
          rejectReason: mine.rejectReason,
          standing: mine.standing,
          at: mine.at,
        }
      : null,
    live,
    limits: { description: WIKI_MAX.description, howToDive: WIKI_MAX.howToDive, note: EDIT_NOTE_MAX },
  };
}

/** One approved edit of a site's texts, as the history page shows it. */
export type ApiSiteRevision = {
  id: string;
  /** The diver's nickname; null for a former diver (or one whose credit is hidden). */
  nickname: string | null;
  /** ISO UTC, when it went live. */
  at: string;
  /** Taken back by a moderator: only a moderator's answer holds these. */
  reverted: boolean;
  /** Each field it changed, word by word against the text it followed. */
  changes: { field: WikiField; label: string; cleared: boolean; diff: { kind: "same" | "added" | "removed"; text: string }[] }[];
};

export type ApiSiteHistory = {
  apiVersion: number;
  siteId: string;
  siteName: string;
  /** Newest first. */
  revisions: ApiSiteRevision[];
  /** The fields that had text before any edit ("About the site"), from the site's first entry. */
  startedWith: string[];
};

/** A site's text history (/sites/<id>/history) for the app: no diver ids, and no moderator actions. */
export function apiSiteHistory(history: SiteHistory): ApiSiteHistory {
  return {
    apiVersion: API_VERSION,
    siteId: history.siteId,
    siteName: history.siteName,
    revisions: history.revisions.map((revision) => ({
      id: revision.id,
      nickname: revision.diver?.nickname ?? null,
      at: revision.at,
      reverted: revision.reverted,
      changes: revision.changes.map((change) => ({
        field: change.field,
        label: change.label,
        cleared: change.cleared,
        diff: change.diff.map((part) => ({ kind: part.kind, text: part.text })),
      })),
    })),
    startedWith: (Object.keys(history.original) as WikiField[]).filter((field) => history.original[field]).map((field) => WIKI_LABELS[field]),
  };
}

/** A wiki write's answer: the form again, 401 for a token that stopped working, 400 with the form's words otherwise. */
export function apiSiteTextsResult(result: WikiResult, status = 200): Response {
  if (!result.ok || !result.wiki) {
    if (result.error === SIGN_IN_FIRST) return apiError(401, "unauthorized", "Sign in again.");
    if (result.error === "That site is gone.") return apiError(404, "not_found", "Unknown site.");
    if (result.error === "Unknown edit.") return apiError(404, "not_found", "Unknown edit.");
    // The route saw the edit waiting, but a moderator approved or rejected it before the withdraw landed.
    if (result.error === EDIT_ALREADY_LOOKED_AT) return apiError(404, "not_found", "That edit is not waiting for review.");
    return apiError(400, "bad_request", result.error ?? "Could not save your edit.");
  }
  return apiJson(apiSiteTexts(result.wiki, result.live), { status, cacheControl: API_NO_STORE });
}

/** "Wrong pin?" for the app: where the pin is, whether the diver may ask to move it, and their own request. API.md § Pin moves. */
export type ApiPinMove = {
  apiVersion: number;
  siteId: string;
  pin: { lat: number; lon: number };
  catalog: boolean;
  canAsk: boolean;
  needsTerms: boolean;
  moderator: boolean;
  /** The diver added this pin: their move needs no review and moves it at once. */
  own: boolean;
  mine: {
    id: string;
    status: "pending" | "approved" | "rejected";
    to: { lat: number; lon: number };
    note: string | null;
    rejectReason: string | null;
    waitingForCatalog: boolean;
    at: string;
  } | null;
  /** The pin moved on this answer (a moderator's own move of a pin added in the app): read the site again. */
  moved: boolean;
  limits: { note: number; minMetres: number; maxKm: number };
};

export function apiPinMove(view: PinMoveView, moved = false): ApiPinMove {
  const mine = view.mine;
  return {
    apiVersion: API_VERSION,
    siteId: view.siteId,
    pin: { lat: view.pin.lat, lon: view.pin.lon },
    catalog: view.catalog,
    canAsk: view.canAsk,
    needsTerms: view.needsTerms,
    moderator: view.moderator,
    own: view.own,
    mine: mine
      ? {
          id: mine.id,
          status: mine.status,
          to: { lat: mine.to.lat, lon: mine.to.lon },
          note: mine.note,
          rejectReason: mine.rejectReason,
          waitingForCatalog: mine.waitingForCatalog,
          at: mine.at,
        }
      : null,
    moved,
    limits: { note: PIN_NOTE_MAX, minMetres: PIN_MOVE_MIN_M, maxKm: PIN_MOVE_MAX_KM },
  };
}

export function apiPinMoveResult(result: PinMoveResult): Response {
  if (!result.ok || !result.view) {
    if (result.error === SIGN_IN_FIRST) return apiError(401, "unauthorized", "Sign in again.");
    if (result.error === "That site is gone.") return apiError(404, "not_found", "Unknown site.");
    if (result.error === "Unknown request.") return apiError(404, "not_found", "Unknown request.");
    if (result.error === MOVE_ALREADY_LOOKED_AT) return apiError(404, "not_found", "That request is not waiting for review.");
    return apiError(400, "bad_request", result.error ?? "Could not send your request.");
  }
  return apiJson(apiPinMove(result.view, result.moved), { cacheControl: API_NO_STORE });
}
