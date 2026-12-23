import { apiError, apiHandler, apiPinMoveResult } from "@/lib/api-v1";
import { reviewWriteSite } from "@/lib/api-review-route";
import { currentSession } from "@/lib/auth";
import { withdrawPinMove } from "@/lib/pin-move-actions";
import { readStore } from "@/lib/store";

/** Withdraws the diver's own request while it waits for review. Answers as GET …/pin-move does. */
export async function DELETE(request: Request, context: { params: Promise<{ id: string; moveId: string }> }) {
  return apiHandler(async () => {
    const { id, moveId } = await context.params;
    const siteId = await reviewWriteSite(request, id);
    if (siteId instanceof Response) return siteId;
    const session = await currentSession();
    if (!session) return apiError(401, "unauthorized", "Sign in again.");
    const move = readStore().pinMoves.find((item) => item.id === moveId);
    if (!move || move.siteId !== siteId || move.userId !== session.userId || move.status !== "pending") {
      return apiError(404, "not_found", "That request is not waiting for review.");
    }
    return apiPinMoveResult(await withdrawPinMove(moveId));
  });
}
