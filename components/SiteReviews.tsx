"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { ContentActions } from "./ContentActions";
import {
  addReviewPhoto,
  getSiteReviews,
  removeMyRating,
  removeReviewPhoto,
  saveReview,
  submitRating,
  type ReviewActionResult,
  type SiteReview,
  type SiteReviews as Reviews,
} from "@/lib/actions";
import { callError } from "@/lib/action-call";
import { POINTS, ratingWorth, REVIEW_MIN_CHARS } from "@/lib/points-rules";
import { REVIEW_MAX } from "@/lib/site-details";
import { MAX_PHOTOS_PER_SITE } from "@/lib/site-photos-limits";
import { reviewDate, reviewSummaryLine } from "@/lib/review-words";
import { signInHref } from "@/lib/sign-in";
import { PhotoPicker, settleUpload, uploadPhotos, type PickedPhoto } from "./PhotoPicker";
import { ScoreButtons } from "./ScoreButtons";

const textareaClass =
  "field min-h-28 w-full resize-y py-2 placeholder:text-foam/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming";
const primaryButton =
  "button-primary";
const quietButton =
  "button-quiet justify-center px-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming disabled:opacity-50";

/**
 * The site page's ratings and reviews: the average, the signed-in diver's own score, written review and photos (each
 * can be changed or removed), and other divers' reviews. Reviews and photos are the divers' own; the forecast never
 * reads them.
 */
export function SiteReviews({
  siteId,
  siteName,
  initial,
  signedIn,
}: {
  siteId: string;
  siteName: string;
  initial: Reviews;
  signedIn: boolean;
}) {
  const [shown, setShown] = useState(initial);
  // The page was read again (a diver was blocked here, a report was filed): what it holds now replaces the card's.
  const [read, setRead] = useState(initial);
  if (read !== initial) {
    setRead(initial);
    setShown(initial);
  }
  const [draft, setDraft] = useState(initial.mine?.review ?? "");
  const [photos, setPhotos] = useState<PickedPhoto[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const mine = shown.mine;
  const room = MAX_PHOTOS_PER_SITE - (mine?.photos.length ?? 0);
  const textChanged = draft.trim() !== (mine?.review ?? "");

  function run(action: () => Promise<ReviewActionResult>, done?: string, after?: (reviews: Reviews) => void) {
    setError(null);
    setNote(null);
    startTransition(async () => {
      try {
        const result = await action();
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setShown(result.reviews);
        after?.(result.reviews);
        if (done) setNote(done);
      } catch (caught) {
        setError(callError(caught));
      }
    });
  }

  function choose(score: number) {
    run(() => submitRating(siteId, score), mine ? "Rating changed." : "Rating saved.");
  }

  function sendReview() {
    run(() => saveReview(siteId, draft), draft.trim() ? "Review saved." : "Review cleared.", (reviews) =>
      setDraft(reviews.mine?.review ?? ""),
    );
  }

  function sendPhotos() {
    setError(null);
    setNote(null);
    startTransition(async () => {
      const sent = await uploadPhotos(
        siteId,
        photos,
        (done) => setProgress(`Sending photo ${done + 1} of ${photos.length}…`),
        addReviewPhoto,
      );
      setProgress(null);
      const problem = settleUpload(photos, sent);
      setPhotos(sent.unsent);
      if (problem) setError(problem);
      else setNote(sent.saved === 1 ? "Photo added." : `${sent.saved} photos added.`);
      try {
        setShown(await getSiteReviews(siteId));
      } catch {
        // The photos were sent; the page shows them on its next load.
      }
    });
  }

  function dropPhoto(photoId: string) {
    run(() => removeReviewPhoto(siteId, photoId), "Photo removed.");
  }

  function removeAll() {
    setConfirmRemove(false);
    run(() => removeMyRating(siteId), "Your rating was removed.", () => {
      setDraft("");
      photos.forEach((photo) => URL.revokeObjectURL(photo.preview));
      setPhotos([]);
    });
  }

  return (
    <section
      data-unsaved={textChanged || photos.length > 0}
      className="flex min-w-0 flex-col gap-4 surface p-5 sm:p-6"
      aria-labelledby="reviews-heading"
    >
      <div className="flex flex-col gap-3">
        <h2 id="reviews-heading" className="card-title">
          Ratings and reviews
        </h2>
        <div>
          <p className="copy">{reviewSummaryLine(shown.summary)}.</p>
          <p className="meta">Ratings and reviews do not change the current forecast.</p>
        </div>
      </div>

      {signedIn ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm font-medium text-foam" id="my-rating-label">
            {mine ? `Your rating ${mine.score}` : "Your rating"}
            {mine == null ? <span className="font-normal text-foam/70"> · rate it for {POINTS.rating} points</span> : null}
          </p>
          <ScoreButtons
            selected={mine?.score ?? null}
            onPick={choose}
            disabled={pending}
            label="Rate this dive site from 1 to 5"
          />
          {mine ? (
            <>
              <label className="flex flex-col gap-2 text-sm font-medium text-foam">
                <span>
                  Your review <span className="font-normal text-foam/70">· optional, up to {REVIEW_MAX} characters</span>
                </span>
                <textarea
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  maxLength={REVIEW_MAX}
                  disabled={pending}
                  placeholder="What was the dive like? Marine life, visibility, best time, things to know."
                  className={textareaClass}
                />
              </label>
              {textChanged ? (
                <button type="button" onClick={sendReview} disabled={pending} className={`${primaryButton} sm:self-start`}>
                  {draft.trim() ? (mine.review ? "Save changes" : "Save review") : "Clear review"}
                </button>
              ) : null}

              {ratingWorth(mine) === POINTS.rating ? (
                <p className="meta">
                  A photo or a review of {REVIEW_MIN_CHARS} characters or more earns {POINTS.review} more points.
                </p>
              ) : null}

              {mine.photos.length > 0 ? (
                <div className="flex flex-col gap-2">
                  <span className="text-sm font-medium text-foam">Your photos</span>
                  <ul className="grid grid-cols-3 gap-2">
                    {mine.photos.map((photo, index) => (
                      <li key={photo.id} className="relative aspect-square overflow-hidden rounded-lg bg-foam/10">
                        {/* eslint-disable-next-line @next/next/no-img-element -- already sized in the browser before upload */}
                        <img src={photo.url} alt={`Your photo ${index + 1}`} loading="lazy" className="h-full w-full object-cover" />
                        <button
                          type="button"
                          onClick={() => dropPhoto(photo.id)}
                          disabled={pending}
                          aria-label={`Delete your photo ${index + 1}`}
                          className="absolute top-1 right-1 flex h-8 w-8 items-center justify-center rounded-full bg-ink/85 text-base leading-none text-foam focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming"
                        >
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {room > 0 || photos.length > 0 ? (
                <PhotoPicker
                  photos={photos}
                  onChange={setPhotos}
                  max={Math.max(room, photos.length)}
                  disabled={pending}
                  label={mine.photos.length ? "Add more photos" : "Add your photos"}
                  onBusy={setPreparing}
                />
              ) : null}
              {photos.length > 0 ? (
                <button type="button" onClick={sendPhotos} disabled={pending || preparing} className={`${primaryButton} sm:self-start`}>
                  {pending && progress ? progress : photos.length === 1 ? "Save photo" : `Save ${photos.length} photos`}
                </button>
              ) : null}

              {confirmRemove ? (
                <div className="flex flex-col gap-2 rounded-xl border border-outgoing/50 p-3" role="group" aria-label="Remove your rating">
                  <p className="text-sm text-foam">
                    Remove your rating{mine.review ? ", review" : ""}
                    {mine.photos.length ? " and photos" : ""}? You lose its {ratingWorth(mine)} points; rating the site again
                    gives back {POINTS.rating}.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={removeAll}
                      disabled={pending}
                      className="min-h-11 rounded-full bg-outgoing px-5 text-sm font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foam disabled:opacity-50"
                    >
                      Remove
                    </button>
                    <button type="button" onClick={() => setConfirmRemove(false)} disabled={pending} className={quietButton}>
                      Keep it
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmRemove(true)}
                  disabled={pending}
                  className="inline-flex min-h-11 items-center self-start text-sm font-medium text-foam/75 underline decoration-outgoing/60 underline-offset-4 hover:text-foam focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming disabled:opacity-50"
                >
                  Remove my rating
                </button>
              )}
            </>
          ) : (
            <p className="copy">Rate it, then you can write a review and add photos.</p>
          )}
        </div>
      ) : (
        <Link href={signInHref(`/sites/${siteId}`)} className={`${quietButton} sm:self-start`}>
          Sign in to rate and review
        </Link>
      )}

      {error ? (
        <p role="alert" className="text-sm text-outgoing">
          {error}
        </p>
      ) : null}
      {note && !error ? (
        <p role="status" className="copy">
          {note}
        </p>
      ) : null}

      {shown.reviews.length > 0 ? (
        <ul className="flex flex-col gap-4 border-t border-foam/10 pt-4" aria-label="Reviews from other divers">
          {shown.reviews.map((review) => (
            <ReviewItem key={review.userId} review={review} siteId={siteId} siteName={siteName} signedIn={signedIn} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function ReviewItem({ review, siteId, siteName, signedIn }: { review: SiteReview; siteId: string; siteName: string; signedIn: boolean }) {
  return (
    <li className="flex min-w-0 flex-col gap-2">
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-foam">
        <Link
          href={`/divers/${review.userId}`}
          className="inline-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming"
        >
          {review.nickname}
        </Link>
        <span aria-label={`rated ${review.score} of 5`}>{review.score}/5</span>
        <span className="meta">{reviewDate(review.updatedAt)}</span>
      </p>
      {review.review ? (
        <p className="text-sm leading-6 break-words whitespace-pre-line text-foam/90">{review.review}</p>
      ) : null}
      {review.photos.length > 0 ? (
        <ul className="grid grid-cols-3 gap-2" aria-label={`Photos by ${review.nickname}`}>
          {review.photos.map((photo, index) => (
            <li key={photo.id} className="aspect-square overflow-hidden rounded-lg bg-foam/10">
              <a
                href={photo.url}
                target="_blank"
                rel="noopener"
                className="block h-full w-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming"
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- already sized in the browser before upload */}
                <img
                  src={photo.url}
                  alt={`${siteName}, photo ${index + 1} by ${review.nickname}`}
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-cover"
                />
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      <ContentActions
        kind="review"
        siteId={siteId}
        userId={review.userId}
        nickname={review.nickname}
        signedIn={signedIn}
        returnTo={`/sites/${siteId}`}
      />
    </li>
  );
}
