import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AboutForm } from "@/components/AboutForm";
import { AccountControls } from "@/components/AccountControls";
import { DeleteAccount } from "@/components/DeleteAccount";
import { BadgeGrid, Stat } from "@/components/ProfileParts";
import { TermsPrompt } from "@/components/TermsPrompt";
import { UnblockButton } from "@/components/UnblockButton";
import { getAccount } from "@/lib/account-actions";
import { getBlockedDivers } from "@/lib/moderation-actions";
import { pointsRuleLines } from "@/lib/profile-words";
import { signInHref } from "@/lib/sign-in";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Your account · 50Bar" };

export default async function AccountPage() {
  const account = await getAccount();
  if (!account) redirect(signInHref("/account"));
  const { stats } = account;
  const blocked = await getBlockedDivers();

  return (
    <main className="mx-auto flex min-h-0 w-full max-w-3xl min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-5 sm:px-8 sm:py-8">
      <header className="rise-in flex min-w-0 flex-col gap-1">
        <p className="eyebrow">Your account</p>
        <h1 className="text-2xl font-semibold tracking-tight text-foam">{account.nickname}</h1>
        <p className="text-sm text-foam/75">Signed in as {account.email}. Only you see your email.</p>
      </header>

      {account.acceptedTerms ? null : <TermsPrompt />}

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Your numbers">
        <Stat label="Points" value={stats.points} note={stats.edits ? `${stats.edits} site edit${stats.edits === 1 ? "" : "s"}` : null} />
        <Stat label="This month" value={stats.monthPoints} note={account.monthRank ? `#${account.monthRank}` : null} />
        <Stat label="Reports" value={stats.reports} note={stats.ratings ? `${stats.ratings} rating${stats.ratings === 1 ? "" : "s"}` : null} />
        <Stat label="Sites" value={stats.sites} note={stats.atolls ? `${stats.atolls} atoll${stats.atolls === 1 ? "" : "s"}` : null} />
      </section>
      <div className="flex flex-wrap gap-2">
        <Link
          href="/scoreboard"
          className="button-quiet justify-center px-4 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming max-sm:flex-1"
        >
          Scoreboard
        </Link>
        <Link
          href="/plans"
          className="button-quiet justify-center px-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming max-sm:flex-1"
        >
          Your dive plans
        </Link>
      </div>

      <section className="flex min-w-0 flex-col gap-3 surface p-4 sm:p-5" aria-labelledby="badges-heading">
        <h2 id="badges-heading" className="text-base font-semibold text-foam">
          Badges
        </h2>
        <BadgeGrid badges={account.badges} own />
      </section>

      {/* The rules are folded: they are for reference, and the settings below matter more once read. */}
      <section className="flex min-w-0 flex-col gap-1 surface p-4 sm:p-5" aria-labelledby="points-heading">
        <h2 id="points-heading" className="text-base font-semibold text-foam">
          How points work
        </h2>
        <details className="group">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium text-foam/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming [&::-webkit-details-marker]:hidden">
            <span
              aria-hidden="true"
              className="inline-block h-2 w-2 rotate-45 border-t-2 border-r-2 border-current transition-transform group-open:rotate-135"
            />
            Show the rules
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6 text-foam/85">
            {pointsRuleLines().map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </details>
      </section>

      <AboutForm about={account.about} userId={account.userId} />
      <AccountControls nickname={account.nickname} />
      {blocked.length ? (
        <section id="blocked" className="flex min-w-0 scroll-mt-4 flex-col gap-3 surface p-4 sm:p-5" aria-labelledby="blocked-heading">
          <h2 id="blocked-heading" className="text-base font-semibold text-foam">
            Divers you blocked
          </h2>
          <ul className="flex flex-col gap-2">
            {blocked.map((diver) => (
              <li key={diver.userId} className="flex min-w-0 items-center justify-between gap-3">
                <span className="min-w-0 break-words text-sm text-foam">{diver.nickname}</span>
                <UnblockButton userId={diver.userId} nickname={diver.nickname} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <DeleteAccount nickname={account.nickname} />
      <p className="text-sm text-foam/75">
        <Link href="/privacy" className="underline decoration-foam/40 underline-offset-4 hover:text-foam">
          Privacy policy
        </Link>
        {" · "}
        <Link href="/terms" className="underline decoration-foam/40 underline-offset-4 hover:text-foam">
          Content rules
        </Link>
        {" · "}
        <a href="mailto:support@50bar.app" className="underline decoration-foam/40 underline-offset-4 hover:text-foam">
          Support
        </a>
        {" · "}
        <Link href="/android" className="underline decoration-foam/40 underline-offset-4 hover:text-foam">
          Android app beta
        </Link>
        {account.moderator ? (
          <>
            {" · "}
            <Link href="/moderation" className="underline decoration-foam/40 underline-offset-4 hover:text-foam">
              Moderation
            </Link>
          </>
        ) : null}
      </p>
    </main>
  );
}
