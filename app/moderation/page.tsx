import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EditReviewActions } from "@/components/EditReviewActions";
import { ModerationActions } from "@/components/ModerationActions";
import { ModerationActivity } from "@/components/ModerationActivity";
import { ModerationPhotos } from "@/components/ModerationPhotos";
import { StoreReviewerChip } from "@/components/StoreReviewerChip";
import { TextDiff } from "@/components/TextDiff";
import { readActivityFilter } from "@/lib/activity";
import { listOpenFlags, listRecentActivity } from "@/lib/moderation-actions";
import { listPendingEdits } from "@/lib/wiki-actions";
import { listMovesToApply, listPendingMoves } from "@/lib/pin-move-actions";
import { PinMoveReview } from "@/components/PinMoveReview";
import { spotLabel } from "@/lib/pin-move-limits";
import { InPageLink } from "@/components/SkipLink";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Moderation · 50Bar", robots: { index: false, follow: false } };

/**
 * For moderators (MODERATOR_EMAILS): open content reports, one card per reported thing, then divers' site edits waiting
 * for review (lib/site-wiki.ts), then pin moves waiting for review and approved catalog moves still to apply
 * (lib/pin-moves.ts), then everything divers did in the last 30 days (lib/activity.ts). Anyone else gets a 404.
 */
export default async function ModerationPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const filter = readActivityFilter(params.show);
  const page = typeof params.page === "string" ? Number.parseInt(params.page, 10) || 1 : 1;
  const [flags, activity, edits, moves, toApply] = await Promise.all([
    listOpenFlags(),
    listRecentActivity(filter, page),
    listPendingEdits(),
    listPendingMoves(),
    listMovesToApply(),
  ]);
  if (!flags || !activity || !edits || !moves || !toApply) notFound();

  return (
    <main className="mx-auto flex min-h-0 w-full max-w-3xl min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-5 sm:px-8 sm:py-8">
      <header className="rise-in flex min-w-0 flex-col gap-1">
        <p className="eyebrow">Moderators</p>
        <h1 className="text-2xl font-semibold tracking-tight text-foam">Moderation</h1>
        <p className="text-sm text-foam/75">
          {flags.length ? `${flags.length} open report${flags.length === 1 ? "" : "s"}, oldest first.` : "No open reports."}{" "}
          {edits.length ? (
            <InPageLink target="site-edits" shareable className="underline decoration-incoming underline-offset-4">
              {edits.length} site edit{edits.length === 1 ? "" : "s"} to review.
            </InPageLink>
          ) : (
            "No site edits to review."
          )}{" "}
          {moves.length ? (
            <InPageLink target="pin-moves" shareable className="underline decoration-incoming underline-offset-4">
              {moves.length} pin move{moves.length === 1 ? "" : "s"} to review.
            </InPageLink>
          ) : (
            "No pin moves to review."
          )}{" "}
          Rules:{" "}
          <Link href="/terms" className="underline decoration-incoming underline-offset-4">
            /terms
          </Link>
          .
        </p>
      </header>
      {flags.map((flag) => (
        <article key={flag.id} className="flex min-w-0 flex-col gap-2 surface p-4 sm:p-5">
          <p className="text-sm text-foam">
            <strong>{flag.reasonLabel}</strong> · {flag.kind === "review" ? "Review" : flag.kind === "site" ? "Added site" : flag.kind === "text" ? "Site text" : flag.kind === "plan" ? "Dive plan" : "Diver profile"}
            {flag.alsoReported ? ` · ${flag.alsoReported + 1} reports` : ""} · {flag.createdAt.slice(0, 16).replace("T", " ")} UTC
            {flag.reporter ? ` · by ${flag.reporter}` : ""}
          </p>
          {flag.note ? <p className="text-sm italic text-foam/80">“{flag.note}”</p> : null}
          {flag.diver ? (
            <p className="text-sm text-foam/85">
              Diver:{" "}
              {flag.diver.storeReview ? (
                <>
                  {flag.diver.nickname} <StoreReviewerChip />
                </>
              ) : (
                <Link href={`/divers/${flag.diver.userId}`} className="underline decoration-incoming underline-offset-4">
                  {flag.diver.nickname}
                </Link>
              )}
              {flag.diver.banned ? " (banned)" : ""}
              {flag.kind === "diver" && flag.diver.about ? <span className="block whitespace-pre-line wrap-anywhere">About: {flag.diver.about}</span> : null}
            </p>
          ) : null}
          {flag.site ? (
            <p className="text-sm text-foam/85">
              Site:{" "}
              <Link href={`/sites/${flag.site.id}`} className="underline decoration-incoming underline-offset-4">
                {flag.site.name}
              </Link>
              {flag.site.hidden ? " (hidden)" : ""}
              {flag.kind === "site" && flag.site.howToDive ? <span className="block whitespace-pre-line wrap-anywhere">Notes: {flag.site.howToDive}</span> : null}
            </p>
          ) : null}
          {flag.review ? (
            <p className="text-sm whitespace-pre-line wrap-anywhere text-foam/85">
              {flag.review.score}/5{flag.review.text ? `: ${flag.review.text}` : ""}
            </p>
          ) : null}
          {flag.texts.map((item) => (
            <p key={item.label} className="text-sm whitespace-pre-line wrap-anywhere text-foam/85">
              <span className="font-medium">{item.label}:</span> {item.text}
            </p>
          ))}
          {flag.kind === "text" && flag.texts.length === 0 ? (
            <p className="text-sm text-foam/70">None of this diver&apos;s text is live on the site any more.</p>
          ) : null}
          {flag.plan ? (
            <p className="text-sm text-foam/85">
              Plan:{" "}
              <Link href={`/plans/${flag.plan.id}`} className="wrap-anywhere underline decoration-incoming underline-offset-4">
                {flag.plan.title}
              </Link>
              {flag.plan.notes ? <span className="block whitespace-pre-line wrap-anywhere">Notes: {flag.plan.notes}</span> : null}
            </p>
          ) : flag.kind === "plan" ? (
            <p className="text-sm text-foam/70">The plan is deleted.</p>
          ) : null}
          {flag.laterEdits > 0 && flag.site ? (
            <p className="text-sm text-foam/80">
              {flag.laterEdits === 1 ? "One later edit" : `${flag.laterEdits} later edits`} by other divers wrote over this
              diver&apos;s text and stay after Remove; they may still carry their words. Check the{" "}
              <Link href={`/sites/${flag.site.id}/history`} className="underline decoration-incoming underline-offset-4">
                history
              </Link>
              .
            </p>
          ) : null}
          <ModerationPhotos urls={flag.photos} alt="Reported photo" />
          <ModerationActions flagId={flag.id} canBan={flag.canBan} />
        </article>
      ))}
      {edits.length ? (
        <section id="site-edits" className="flex min-w-0 scroll-mt-4 flex-col gap-3" aria-labelledby="site-edits-heading">
          <h2 id="site-edits-heading" className="text-lg font-semibold text-foam">
            Site edits to review
          </h2>
          {edits.map((edit) => (
            <article key={edit.id} className="flex min-w-0 flex-col gap-3 surface p-4 sm:p-5">
              <p className="text-sm text-foam">
                <Link href={`/sites/${edit.site.id}#about`} className="font-medium underline decoration-incoming underline-offset-4">
                  {edit.site.name}
                </Link>{" "}
                · {edit.createdAt.slice(0, 16).replace("T", " ")} UTC · by{" "}
                {edit.diver ? (
                  edit.diver.storeReview ? (
                    <>
                      {edit.diver.nickname} <StoreReviewerChip />
                    </>
                  ) : (
                    <Link href={`/divers/${edit.diver.userId}`} className="underline decoration-incoming underline-offset-4">
                      {edit.diver.nickname}
                    </Link>
                  )
                ) : (
                  "a deleted account"
                )}
              </p>
              {edit.note ? <p className="text-sm italic text-foam/80">“{edit.note}”</p> : null}
              {edit.stale.length ? (
                <p className="text-sm text-outgoing">
                  {edit.stale.join(" and ")} changed after this diver started. The diff is against the text live now; approving
                  writes over it.
                </p>
              ) : null}
              {edit.changes.map((change) => (
                <TextDiff key={change.field} change={change} />
              ))}
              <EditReviewActions editId={edit.id} shownAt={edit.createdAt} cannotApprove={edit.cannotApprove} stale={edit.stale.length > 0} />
            </article>
          ))}
        </section>
      ) : null}
      {moves.length ? (
        <section id="pin-moves" className="flex min-w-0 scroll-mt-4 flex-col gap-3" aria-labelledby="pin-moves-heading">
          <h2 id="pin-moves-heading" className="text-lg font-semibold text-foam">
            Pin moves to review
          </h2>
          {moves.map((move) => (
            <article key={move.id} className="flex min-w-0 flex-col gap-3 surface p-4 sm:p-5">
              <p className="text-sm text-foam">
                <Link href={`/sites/${move.site.id}`} className="font-medium underline decoration-incoming underline-offset-4">
                  {move.site.name}
                </Link>{" "}
                · move {move.summary} · {move.createdAt.slice(0, 16).replace("T", " ")} UTC · by{" "}
                {move.diver ? (
                  move.diver.storeReview ? (
                    <>
                      {move.diver.nickname} <StoreReviewerChip />
                    </>
                  ) : (
                    <Link href={`/divers/${move.diver.userId}`} className="underline decoration-incoming underline-offset-4">
                      {move.diver.nickname}
                    </Link>
                  )
                ) : (
                  "a deleted account"
                )}
              </p>
              {move.note ? <p className="text-sm italic text-foam/80">“{move.note}”</p> : null}
              <PinMoveReview
                moveId={move.id}
                siteName={move.site.name}
                shownAt={move.createdAt}
                current={move.current}
                from={move.from}
                to={move.to}
                movedSince={move.movedSince}
                catalog={move.site.catalog}
                cannotApprove={move.cannotApprove}
              />
            </article>
          ))}
        </section>
      ) : null}
      {toApply.length ? (
        <section id="pin-moves-to-apply" className="flex min-w-0 scroll-mt-4 flex-col gap-2 surface p-4 sm:p-5" aria-labelledby="to-apply-heading">
          <h2 id="to-apply-heading" className="text-lg font-semibold text-foam">
            Approved catalog pin moves to apply
          </h2>
          <p className="meta">
            These catalog pins move with the next catalog update: export the store (npm run d1:export), then npm run pin-moves
            -- --write, then rerun the depth and gap scripts and bump the model version. Each leaves this list once the catalog
            pin stands at its new spot.
          </p>
          <ul className="flex min-w-0 flex-col gap-1 text-sm text-foam/85">
            {toApply.map((move) => (
              <li key={move.id}>
                <Link href={`/sites/${move.site.id}`} className="underline decoration-incoming underline-offset-4">
                  {move.site.name}
                </Link>
                : {spotLabel(move.from)} → {spotLabel(move.to)} ({move.summary}), approved {move.approvedAt.slice(0, 10)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <ModerationActivity view={activity} filter={filter} />
    </main>
  );
}
