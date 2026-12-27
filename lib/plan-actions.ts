"use server";

import { unstable_rethrow as rethrowIfNextError } from "next/navigation";
import { currentSession, requestIpGroup, requireSession } from "./auth";
import { keptPlanLeg, planLeg } from "./boat-route-data";
import { ROUTE_LIMITED } from "./boat-route-limits";
import { workerEnv } from "./cloudflare";
import {
  diveCount,
  isPlanId,
  isPlanSentKey,
  newPlanId,
  planDateSpan,
  PLAN_GONE,
  PLAN_NOT_YOURS,
  PLAN_NOT_YOURS_OR_GONE,
  PLAN_UNKNOWN,
  PLANS_PER_DIVER_MAX,
  plansFullMessage,
  requirePlanInput,
} from "./dive-plan";
import { legMinutes } from "./plan-legs";
import { ready, readyWith } from "./ready";
import { requireTermsAccepted } from "./moderation";
import { addPlanRecord, deletePlanRecord, findPlan, listMergedSites, plannableSites, plansForOwner, readStore, updatePlanRecord } from "./store";
import type { DivePlan } from "./types";
import { underLimit } from "./visitor-limit";

/**
 * Dive plans from the UI: the owner saves, changes and deletes; anyone with a plan's link reads it and its boat routes.
 * The plan page itself is put together by lib/plan-view.ts.
 */

export type PlanSummary = {
  id: string;
  title: string;
  span: string;
  /** First and last dates, "YYYY-MM-DD". */
  first: string;
  last: string;
  days: number;
  dives: number;
  updatedAt: string;
};

/** The signed-in diver's plans, newest change first; null when signed out. */
export async function getMyPlans(): Promise<PlanSummary[] | null> {
  await ready();
  const session = await currentSession();
  if (!session) return null;
  return plansForOwner(session.userId).map((plan) => ({
    id: plan.id,
    title: plan.title,
    span: planDateSpan(plan.days),
    first: plan.days[0]?.date ?? "",
    last: plan.days.at(-1)?.date ?? "",
    days: plan.days.length,
    dives: diveCount(plan),
    updatedAt: plan.updatedAt,
  }));
}

/** The plan for its editor: only its owner gets it. */
export async function getPlanForEdit(id: string): Promise<DivePlan | null> {
  await ready();
  const session = await currentSession();
  if (!session || !isPlanId(id)) return null;
  const plan = findPlan(id);
  return plan && plan.ownerId === session.userId ? plan : null;
}

export type SavePlanResult = { ok: true; id: string } | { ok: false; error: string };

/**
 * Saves the editor's plan: a new one when `id` is null, else the diver's own plan with that id. The reason comes back
 * as a value, because a production build hides a thrown action's message. A new plan's `sentKey` is one per editor: sent
 * again, after an answer lost on the way or a second tap, it is the same plan.
 */
export async function savePlan(id: string | null, input: unknown, sentKey?: unknown): Promise<SavePlanResult> {
  try {
    await ready();
    const session = await requireSession();
    // A plan's title and notes are shown to anyone with its link: posting them falls under the content rules.
    requireTermsAccepted(readStore(), session.userId);
    if (id !== null && !isPlanId(id)) return { ok: false, error: PLAN_UNKNOWN };
    const stored = id === null ? undefined : findPlan(id);
    const known = new Set(plannableSites(session.userId, stored?.ownerId === session.userId ? stored : null).map((site) => site.id));
    const body = requirePlanInput(input, (siteId) => known.has(siteId));
    const now = new Date().toISOString();
    if (id === null) {
      // A new plan always gets its id here, never from the caller, so a link cannot be picked in advance.
      const plan: DivePlan = { id: newPlanId(), ownerId: session.userId, ...body, createdAt: now, updatedAt: now, ...(isPlanSentKey(sentKey) ? { sentKey } : {}) };
      const added = await addPlanRecord(plan, PLANS_PER_DIVER_MAX);
      if (added === "full") {
        return { ok: false, error: plansFullMessage(PLANS_PER_DIVER_MAX) };
      }
      if (added === "taken") return { ok: false, error: "Could not save the plan. Try again." };
      return { ok: true, id: added.id };
    }
    const plan: DivePlan = { id, ownerId: session.userId, ...body, createdAt: now, updatedAt: now };
    const updated = await updatePlanRecord(plan);
    if (updated === "missing") return { ok: false, error: PLAN_GONE };
    if (updated === "not-yours") return { ok: false, error: PLAN_NOT_YOURS };
    return { ok: true, id: plan.id };
  } catch (error) {
    rethrowIfNextError(error);
    return { ok: false, error: error instanceof Error && error.message ? error.message : "Could not save the plan." };
  }
}

export async function deletePlan(id: string): Promise<{ ok: boolean; error: string | null }> {
  try {
    await ready();
    const session = await requireSession();
    if (!isPlanId(id)) return { ok: false, error: PLAN_UNKNOWN };
    const removed = await deletePlanRecord(id, session.userId);
    return removed ? { ok: true, error: null } : { ok: false, error: PLAN_NOT_YOURS_OR_GONE };
  } catch (error) {
    rethrowIfNextError(error);
    return { ok: false, error: error instanceof Error && error.message ? error.message : "Could not delete the plan." };
  }
}

/** One boat leg between two dives of a day: from stop `from` to stop `from + 1`. */
export type PlanLeg = {
  from: number;
  /** The "HH:MM" dive times of the stops it joins, so a caller never recounts which stops are shown. */
  fromTime: string;
  toTime: string;
  points: [number, number][];
  lengthKm: number;
  /** False when no way round the known reef was found; the points are then the straight line. */
  routed: boolean;
  /** The map shows no clear way, so the route crosses lagoon reef or shallows. */
  crossesReef: boolean;
  /** The line crosses land: a harbour or lagoon whose mouth the map does not show. */
  crossesLand: boolean;
  /** At the plan's boat speed, with no current. */
  minutes: number;
};

/**
 * The boat routes between one day's dives, in order. Anyone with the plan's link reads them. A leg
 * takes about a tenth of a second inside an atoll and seconds between two, so the page asks for each day on its own.
 */
export async function getPlanDayLegs(id: string, dayIndex: number): Promise<PlanLeg[] | null> {
  await readyWith("rim-reefs.json");
  if (!isPlanId(id) || !Number.isInteger(dayIndex) || dayIndex < 0) return null;
  const plan = findPlan(id);
  const day = plan?.days[dayIndex];
  if (!plan || !day) return null;
  const sites = listMergedSites();
  const byId = new Map(sites.map((site) => [site.id, site]));
  // The dives the page shows: a site removed since the plan was saved drops out there too, so `from` counts the same
  // stops and the boat goes straight from the dive before it to the dive after.
  const shown = day.stops.flatMap((stop) => {
    const site = byId.get(stop.siteId);
    return site ? [{ site, time: stop.time }] : [];
  });
  const pairs = shown.slice(1).map((to, at) => ({ from: shown[at], to }));
  // One count for a day whose legs are not all worked out yet, apart from the Navigate panel's own routes: a plan of
  // many days asks for all of them as its page opens.
  if (
    pairs.some(({ from, to }) => !keptPlanLeg(from.site, to.site, sites)) &&
    !(await underLimit(workerEnv()?.BOAT_ROUTES, await requestIpGroup(), "plan"))
  ) {
    throw new Error(ROUTE_LIMITED);
  }
  return pairs.map(({ from, to }, index) => {
    const route = planLeg(from.site, to.site, sites);
    return {
      from: index,
      fromTime: from.time,
      toTime: to.time,
      points: route.points,
      lengthKm: route.lengthKm,
      routed: route.routed,
      crossesReef: route.crossesReef,
      crossesLand: route.crossesLand,
      minutes: legMinutes(route.lengthKm, plan.boatSpeedKn),
    };
  });
}
