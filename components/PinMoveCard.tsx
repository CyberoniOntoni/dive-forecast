"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PinPickerMap } from "./PinPickerMap";
import { callError } from "@/lib/action-call";
import { POINTS } from "@/lib/points-rules";
import { signInHref } from "@/lib/sign-in";
import { moveDistanceRefusal, moveSummary, PIN_NOTE_MAX, spotLabel } from "@/lib/pin-move-limits";
import { askPinMove, withdrawPinMove, type PinMoveResult, type PinMoveView } from "@/lib/pin-move-actions";
import type { LatLon } from "@/lib/types";

const quietButton =
  "button-quiet justify-center px-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming disabled:opacity-50";
const link = "font-medium text-foam underline decoration-incoming underline-offset-4";

/**
 * "Wrong pin?" on the site page: a diver puts the pin where the site really is on a satellite map, with a note on how
 * they know, and a moderator sees both spots before the pin moves (lib/pin-moves.ts). The diver who added the pin
 * moves it at once, and a moderator's own move is approved at once. Folded to one line until opened, since most
 * visitors never need it.
 */
export function PinMoveCard({ initial, siteName }: { initial: PinMoveView; siteName: string }) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  const [open, setOpen] = useState(false);
  const pendingMove = view.mine?.status === "pending" ? view.mine : null;
  const [picked, setPicked] = useState<LatLon | null>(pendingMove?.to ?? null);
  const [note, setNote] = useState(pendingMove?.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const here = `/sites/${view.siteId}#pin`;
  const changed =
    picked?.lat !== pendingMove?.to.lat || picked?.lon !== pendingMove?.to.lon || note !== (pendingMove?.note ?? "");
  /** Points are for a diver's first approved fix of a site (countedMoves). */
  const earns = view.mine?.status !== "approved";
  const tooFar = picked ? moveDistanceRefusal(view.pin, picked) : null;

  function start() {
    setPicked(pendingMove?.to ?? null);
    setNote(pendingMove?.note ?? "");
    setError(null);
    setDone(null);
    setOpen(true);
  }

  function run(action: () => Promise<PinMoveResult>, after: (result: PinMoveResult) => string) {
    setError(null);
    setDone(null);
    startTransition(async () => {
      try {
        const result = await action();
        if (!result.ok || !result.view) {
          setError(result.error ?? "Could not send that.");
          return;
        }
        setView(result.view);
        setOpen(false);
        setDone(after(result));
        // The pin moved (the adder's own pin, or a moderator's move of a pin added in the app): the forecast and map read the new spot.
        if (result.moved) router.refresh();
      } catch (caught) {
        setError(callError(caught, "Could not send that. Check your connection and try again."));
      }
    });
  }

  function send() {
    if (!picked) {
      setError("Tap the map where the site is.");
      return;
    }
    if (tooFar) {
      setError(tooFar);
      return;
    }
    run(
      () => askPinMove({ siteId: view.siteId, lat: picked.lat, lon: picked.lon, note }),
      (result) =>
        result.view?.mine?.status === "approved"
          ? result.moved
            ? "Saved. The pin is in its new place."
            : "Saved. The pin moves with the next catalog update."
          : `Thanks. A moderator will look at it; if it checks out, the pin moves${earns ? ` and you earn ${POINTS.pinFix} points` : ""}.`,
    );
  }

  return (
    <section id="pin" className="flex min-w-0 scroll-mt-4 flex-col gap-3 surface p-5 sm:p-6" aria-labelledby="pin-heading">
      <h2 id="pin-heading" className="card-title">
        Pin position
      </h2>

      {open ? (
        <form
          data-unsaved={changed}
          className="flex min-w-0 flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <p className="copy">
            Tap the map where {siteName} really is; drag the green dot to fine-tune it. The red ring is where the pin is now.
          </p>
          <PinPickerMap current={view.pin} picked={picked} onPick={setPicked} label={`Map to move the pin of ${siteName}`} />
          <p className="meta" aria-live="polite">
            {picked
              ? `New spot ${spotLabel(picked)}, ${moveSummary(view.pin, picked)} of the pin now.`
              : `Pin now ${spotLabel(view.pin)}. No new spot picked yet.`}
          </p>
          {tooFar ? (
            <p className="text-sm text-outgoing" role="status">
              {tooFar}
            </p>
          ) : null}
          <label className="flex min-w-0 flex-col gap-1.5 text-sm text-foam">
            <span className="font-medium">How do you know? (optional)</span>
            <span className="meta">Dived it last week, GPS from the boat, guide there for years.</span>
            <input
              value={note}
              maxLength={PIN_NOTE_MAX}
              onChange={(event) => setNote(event.target.value)}
              className="field w-full min-w-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming"
            />
          </label>
          <p className="meta">
            {view.own
              ? "You added this pin, so it moves at once."
              : view.moderator
              ? view.catalog
                ? "You are a moderator, so this is approved at once. A catalog pin moves with the next catalog update."
                : "You are a moderator, so the pin moves at once."
              : `A moderator checks every move against the satellite image before the pin moves.${earns ? ` An approved fix earns ${POINTS.pinFix} points.` : ""}`}{" "}
            The <Link href="/terms" className={link}>content rules</Link> apply.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={pending || !picked || tooFar != null} className="button-primary">
              {pending ? "Sending…" : view.moderator || view.own ? "Move the pin" : pendingMove ? "Update my request" : "Send to moderators"}
            </button>
            <button type="button" disabled={pending} onClick={() => setOpen(false)} className={quietButton}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <p className="copy">Is the pin in the wrong place? Show us where {siteName} really is.</p>
      )}

      {!open && pendingMove ? (
        <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-incoming/40 p-3 text-sm text-foam/85" role="status">
          <p>
            Your request to move the pin {moveSummary(view.pin, pendingMove.to)} is waiting for a moderator. You can change it or
            withdraw it until then.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() => run(() => withdrawPinMove(pendingMove.id), () => "Your request was withdrawn.")}
              className={quietButton}
            >
              Withdraw my request
            </button>
          </div>
        </div>
      ) : null}
      {!open && view.mine?.status === "approved" && view.mine.waitingForCatalog ? (
        <p className="copy" role="status">
          A moderator approved your pin move. The pin moves with the next catalog update.
        </p>
      ) : null}
      {!open && view.mine?.status === "rejected" ? (
        <p className="copy" role="status">
          A moderator did not accept your last pin move{view.mine.rejectReason ? `: ${view.mine.rejectReason}` : "."}
        </p>
      ) : null}

      {done ? (
        <p className="text-sm text-incoming" role="status">
          {done}
        </p>
      ) : null}
      {error ? (
        <p className="text-sm text-outgoing" role="alert">
          {error}
        </p>
      ) : null}

      {open ? null : view.canAsk ? (
        <div>
          <button type="button" onClick={start} className={quietButton}>
            {pendingMove ? "Change my request" : "Wrong pin?"}
          </button>
        </div>
      ) : !view.signedIn ? (
        <p className="copy">
          <Link href={signInHref(here)} className={link}>
            Sign in
          </Link>{" "}
          to suggest where the pin should be.
        </p>
      ) : view.needsTerms ? (
        <p className="copy">
          Agree to the content rules on your{" "}
          <Link href="/account" className={link}>
            account page
          </Link>{" "}
          to move pins.
        </p>
      ) : null}
    </section>
  );
}
