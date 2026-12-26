import { apiError, apiHandler, apiJson, apiPlanLegs, apiRoutesBusy } from "@/lib/api-v1";
import { ROUTE_LIMITED } from "@/lib/boat-route-limits";
import { getPlanDayLegs, type PlanLeg } from "@/lib/plan-actions";
import { findPlan } from "@/lib/store";

/**
 * The boat legs between one plan day's dives (no current), with leave-by times, as the plan page shows them. Anyone with
 * the plan's id reads them. API.md § GET /api/v1/plans/{id}/days/{day}/legs.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string; day: string }> }) {
  return apiHandler(async () => {
    const { id, day } = await context.params;
    const dayIndex = /^\d{1,2}$/.test(day) ? Number(day) : -1;
    let legs: PlanLeg[] | null;
    try {
      legs = await getPlanDayLegs(id, dayIndex);
    } catch (error) {
      if (error instanceof Error && error.message === ROUTE_LIMITED) return apiRoutesBusy();
      throw error;
    }
    const plan = legs ? findPlan(id) : null;
    if (!legs || !plan) return apiError(404, "not_found", "No such plan day.");
    return apiJson(apiPlanLegs(id, dayIndex, legs, plan.boatSpeedKn), { cacheControl: "public, max-age=60" });
  });
}
