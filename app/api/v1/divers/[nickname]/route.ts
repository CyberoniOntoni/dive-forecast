import { getDiverProfile } from "@/lib/account-actions";
import { userByNickname } from "@/lib/accounts";
import { API_VERSION, apiError, apiHandler, apiJson, apiViewer, viewerCache, type ApiDiver } from "@/lib/api-v1";
import { sinceLine } from "@/lib/profile-words";
import { ready } from "@/lib/ready";
import { readStore } from "@/lib/store";

/**
 * A diver's public page, found by nickname (unique, any case), so no diver id ever reaches the app. Nickname, About
 * me, numbers, earned badges, reports and added sites; never the email. API.md § GET /api/v1/divers/{nickname}.
 */
export async function GET(request: Request, context: { params: Promise<{ nickname: string }> }) {
  return apiHandler(async () => {
    const viewer = await apiViewer(request);
    if (viewer instanceof Response) return viewer;
    await ready();
    // Nicknames hold no "%", so decoding a segment the router left encoded ("Big%20Manta") is safe.
    const raw = (await context.params).nickname;
    let name = raw;
    try {
      name = decodeURIComponent(raw);
    } catch {
      // Not encoded: keep it as it came.
    }
    const user = userByNickname(readStore(), name);
    const diver = user ? await getDiverProfile(user.id) : null;
    if (!user || !diver) return apiError(404, "not_found", "No diver by that nickname.");
    const body: ApiDiver = {
      apiVersion: API_VERSION,
      nickname: diver.nickname,
      about: diver.blockedByMe ? "" : diver.about,
      sinceLine: sinceLine(diver.since, diver.allRank),
      points: diver.stats.points,
      reports: diver.stats.reports,
      reportSites: diver.stats.sites,
      ratings: diver.stats.ratings,
      siteEdits: diver.stats.edits,
      sitesAdded: diver.sitesAdded,
      allRank: diver.allRank,
      badges: diver.badges.map((badge) => ({ id: badge.id, label: badge.label, detail: badge.detail })),
      recentReports: diver.contributions.reports,
      forecastLine: diver.contributions.forecastLine,
      descriptions: diver.contributions.descriptions,
      reviews: diver.contributions.reviews.map(({ siteId, name, detail, review }) => ({ siteId, name, detail, review })),
      addedSites: diver.contributions.addedSites,
      isMe: viewer?.userId === user.id,
      blockedByMe: diver.blockedByMe,
    };
    return apiJson(body, { cacheControl: viewerCache(viewer) });
  });
}
