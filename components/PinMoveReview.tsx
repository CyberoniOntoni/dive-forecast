"use client";

import { useState } from "react";
import { PinPickerMap } from "./PinPickerMap";
import { ModerationError, useModerationAction } from "@/components/useModerationAction";
import { PIN_NOTE_MAX, spotLabel } from "@/lib/pin-move-limits";
import { reviewPinMove } from "@/lib/pin-move-actions";
import type { LatLon } from "@/lib/types";

/**
 * One pin move on /moderation: the pin now (red ring), the spot the diver picked (green dot), and where the pin was
 * when they asked if it moved since (grey ring), with the coordinates and a link to the spot on a bigger map. Then
 * Approve (an app-added pin moves now, a catalog one with the next catalog update) or Reject with a reason the diver
 * sees. Approve is left out when the server would refuse it.
 */
export function PinMoveReview({
  moveId,
  siteName,
  shownAt,
  current,
  from,
  to,
  movedSince,
  catalog,
  cannotApprove,
}: {
  moveId: string;
  siteName: string;
  /** The request's createdAt as this page shows it: Approve is refused if the diver changed it since. */
  shownAt: string;
  current: LatLon;
  from: LatLon;
  to: LatLon;
  movedSince: boolean;
  catalog: boolean;
  cannotApprove: string | null;
}) {
  const { confirm, pending, run, error } = useModerationAction<"approve" | "reject">();
  const [reason, setReason] = useState("");
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <PinPickerMap current={current} picked={to} earlier={movedSince ? from : null} label={`Pin move for ${siteName}`} />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm text-foam/85">
        <dt className="text-[#ff6b5e]">Pin now</dt>
        <dd>
          <SpotLink spot={current} />
        </dd>
        <dt className="text-[#5ee0a0]">Asked for</dt>
        <dd>
          <SpotLink spot={to} />
        </dd>
        {movedSince ? (
          <>
            <dt className="text-foam/60">When asked</dt>
            <dd>
              <SpotLink spot={from} /> (the pin moved since)
            </dd>
          </>
        ) : null}
      </dl>
      <p className="meta">
        {catalog
          ? "A catalog site: approving queues it below, and the pin moves when the catalog is next updated (npm run pin-moves)."
          : "Added in the app: approving moves the pin now, and its forecast follows the new spot."}
      </p>
      <label className="flex min-w-0 flex-col gap-1 text-xs text-foam/75">
        Reason, if you reject it (the diver sees it)
        <input
          value={reason}
          maxLength={PIN_NOTE_MAX}
          onChange={(event) => setReason(event.target.value)}
          className="field w-full min-w-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        {cannotApprove ? null : (
          <button
            type="button"
            disabled={pending}
            // The pin moved since the diver asked: approving puts it at their spot anyway, so a second tap.
            onClick={() => run("approve", movedSince, () => reviewPinMove(moveId, "approve", undefined, shownAt))}
            className="button-primary"
          >
            {confirm === "approve" ? "Tap again to move it anyway" : "Approve"}
          </button>
        )}
        <button
          type="button"
          disabled={pending}
          onClick={() => run("reject", false, () => reviewPinMove(moveId, "reject", reason))}
          className="button-quiet px-4 disabled:opacity-50"
        >
          Reject
        </button>
      </div>
      {cannotApprove ? <p className="meta">{cannotApprove}</p> : null}
      <ModerationError error={error} />
    </div>
  );
}

/** Coordinates that open the spot on Google Maps in a new tab, for a second look at other imagery. */
function SpotLink({ spot }: { spot: LatLon }) {
  return (
    <a
      href={`https://www.google.com/maps/search/?api=1&query=${spot.lat.toFixed(6)},${spot.lon.toFixed(6)}`}
      target="_blank"
      rel="noopener noreferrer"
      className="underline decoration-incoming underline-offset-4"
    >
      {spotLabel(spot)}
    </a>
  );
}
