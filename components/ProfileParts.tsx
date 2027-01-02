import Link from "next/link";
import { BadgeIcon } from "@/components/BadgeIcon";
import type { BadgeId } from "@/lib/points-rules";

/** A number tile on the account page and on a diver's public page. */
export function Stat({ label, value, note = null }: { label: string; value: number; note?: string | null }) {
  return (
    <div className="flex min-w-0 flex-col surface px-4 py-3">
      <span className="text-xs text-foam/75">{label}</span>
      <span className="text-2xl font-semibold tabular-nums text-foam">
        {value}
        {note ? <span className="ml-2 text-sm font-normal text-foam/75">{note}</span> : null}
      </span>
    </div>
  );
}

/** A diver's earned badges as a row of small medals on the scoreboard; it opens the badges on their page. */
export function BadgeStrip({ badges, nickname, href }: { badges: readonly { id: BadgeId; label: string }[]; nickname: string; href: string }) {
  return (
    <Link
      href={href}
      aria-label={`${nickname}'s badges: ${badges.map((badge) => badge.label).join(", ")}`}
      className="-ml-1 flex w-fit max-w-full flex-wrap gap-1 rounded-lg p-1 hover:bg-foam/10"
    >
      {badges.map((badge) => (
        <span key={badge.id} title={badge.label} className="inline-flex">
          <BadgeIcon id={badge.id} earned className="h-7 w-7" />
        </span>
      ))}
    </Link>
  );
}

export type BadgeCard = { id: BadgeId; label: string; detail: string; earned: boolean };

/**
 * Badges: the earned ones as lit cards, then the rest folded under "N more to earn", so a new diver's page is not a long
 * list of locked badges before the settings. `own`: the diver's own page, which speaks to them ("to earn"); another
 * diver's page says "not earned yet".
 */
export function BadgeGrid({ badges, own = false }: { badges: readonly BadgeCard[]; own?: boolean }) {
  const earned = badges.filter((badge) => badge.earned);
  const locked = badges.filter((badge) => !badge.earned);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {earned.length > 0 ? (
        <BadgeList badges={earned} />
      ) : (
        <p className="copy">No badges earned yet.</p>
      )}
      {locked.length > 0 ? (
        <details className="group">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium text-foam focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming [&::-webkit-details-marker]:hidden">
            <span
              aria-hidden="true"
              className="inline-block h-2 w-2 rotate-45 border-t-2 border-r-2 border-current transition-transform group-open:rotate-135"
            />
            {own ? `${locked.length} more to earn` : `${locked.length} not earned yet`}
          </summary>
          <div className="mt-2">
            <BadgeList badges={locked} />
          </div>
        </details>
      ) : null}
    </div>
  );
}

function BadgeList({ badges }: { badges: readonly BadgeCard[] }) {
  return (
    <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {badges.map((badge) => (
        <li
          key={badge.id}
          className={`flex min-w-0 items-center gap-3 rounded-xl border px-3 py-2 ${
            badge.earned ? "border-incoming/60 bg-incoming/10" : "border-foam/15"
          }`}
        >
          <BadgeIcon id={badge.id} earned={badge.earned} />
          <span className="min-w-0">
            <span className={`block text-sm font-medium ${badge.earned ? "text-foam" : "text-foam/85"}`}>
              {badge.label}
              <span className="sr-only">{badge.earned ? " (earned)" : " (not yet)"}</span>
            </span>
            <span className="block text-xs leading-5 text-foam/75">{badge.detail}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
