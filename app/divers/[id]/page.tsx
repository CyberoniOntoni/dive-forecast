import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ContentActions } from "@/components/ContentActions";
import { DiverReports, DiverReviews, DiverSites, DiverTexts } from "@/components/DiverContributions";
import { BadgeGrid, Stat } from "@/components/ProfileParts";
import { UnblockButton } from "@/components/UnblockButton";
import { currentSession } from "@/lib/auth";
import { getDiverProfile } from "@/lib/account-actions";
import { sinceLine } from "@/lib/profile-words";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const diver = await getDiverProfile(id);
  return { title: diver ? `${diver.nickname} · 50Bar` : "Diver · 50Bar" };
}

/** A diver's public page, opened from their nickname on the scoreboard. Nickname, About me, numbers, badges, reports, site texts, reviews, added sites. */
export default async function DiverPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const diver = await getDiverProfile(id);
  if (!diver) notFound();
  const signedIn = (await currentSession()) != null;

  return (
    <main className="mx-auto flex min-h-0 w-full max-w-3xl min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-5 sm:px-8 sm:py-8">
      <Link href="/scoreboard" className="self-start text-sm text-foam/80 underline decoration-incoming underline-offset-4">
        Scoreboard
      </Link>
      <header className="rise-in flex min-w-0 flex-col gap-1">
        <p className="eyebrow">Diver</p>
        <h1 className="break-words text-2xl font-semibold tracking-tight text-foam">{diver.nickname}</h1>
        <p className="text-sm text-foam/75">
          {sinceLine(diver.since, diver.allRank)}
        </p>
      </header>

      {diver.blockedByMe ? (
        <section className="flex min-w-0 flex-wrap items-center justify-between gap-3 surface p-4 sm:p-5" aria-label="Blocked">
          <p className="text-sm text-foam/80">You blocked this diver. Their reviews and photos are hidden from you.</p>
          <UnblockButton userId={id} nickname={diver.nickname} />
        </section>
      ) : diver.about ? (
        <section className="surface p-4 sm:p-5" aria-label="About me">
          <p className="whitespace-pre-line break-words text-sm leading-6 text-foam">{diver.about}</p>
        </section>
      ) : diver.isMe ? (
        <p className="text-sm text-foam/75">
          Nothing about you yet.{" "}
          <Link href="/account#about" className="underline decoration-incoming underline-offset-4">
            Add an About me
          </Link>
        </p>
      ) : null}
      {diver.about && diver.isMe ? (
        <Link href="/account#about" className="self-start text-sm text-foam/80 underline decoration-incoming underline-offset-4">
          Edit your About me
        </Link>
      ) : null}

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Numbers">
        <Stat label="Points" value={diver.stats.points} />
        <Stat label="Reports" value={diver.stats.reports} note={diver.stats.sites ? `at ${diver.stats.sites} site${diver.stats.sites === 1 ? "" : "s"}` : null} />
        <Stat label="Ratings" value={diver.stats.ratings} note={diver.stats.edits ? `${diver.stats.edits} site edit${diver.stats.edits === 1 ? "" : "s"}` : null} />
        <Stat label="Sites added" value={diver.sitesAdded} />
      </section>

      {!diver.isMe && !diver.blockedByMe ? (
        <ContentActions kind="diver" userId={id} nickname={diver.nickname} signedIn={signedIn} returnTo={`/divers/${id}`} />
      ) : null}

      {diver.badges.length ? (
        <section className="flex min-w-0 flex-col gap-3 surface p-4 sm:p-5" aria-labelledby="badges-heading">
          <h2 id="badges-heading" className="text-base font-semibold text-foam">
            Badges
          </h2>
          <BadgeGrid badges={diver.badges} own={diver.isMe} />
        </section>
      ) : null}
      <DiverReports rows={diver.contributions.reports} forecastLine={diver.contributions.forecastLine} />
      <DiverTexts rows={diver.contributions.descriptions} />
      <DiverReviews rows={diver.contributions.reviews} />
      <DiverSites rows={diver.contributions.addedSites} />
    </main>
  );
}
