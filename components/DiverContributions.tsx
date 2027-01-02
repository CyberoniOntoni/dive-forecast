import Link from "next/link";
import type { ReactNode } from "react";
import { capital, MATCH } from "@/components/RecentReports";
import type { DiverReportRow, DiverReviewRow, DiverSiteRow } from "@/lib/diver-contributions";

/** How many show before the rest folds away, so a busy diver's page still shows both lists. */
const SHOWN = 5;

/** A diver's reports on their public page, each with what the forecast said for that hour. Nothing when there are none. */
export function DiverReports({ rows, forecastLine }: { rows: readonly DiverReportRow[]; forecastLine: string | null }) {
  if (rows.length === 0) return null;
  return (
    <Card id="reports-heading" title="Current reports" note={forecastLine}>
      <Folded rows={rows.map((row, index) => <ReportItem key={`${index} ${row.time}`} row={row} />)} />
    </Card>
  );
}

/** The sites a diver wrote about: each opens the text, and its history shows who changed what. Nothing when there are none. */
export function DiverTexts({ rows }: { rows: readonly { siteId: string; name: string }[] }) {
  if (rows.length === 0) return null;
  return (
    <Card id="descriptions-heading" title="Site descriptions">
      <Folded
        rows={rows.map((row) => (
          <li key={row.siteId} className="flex min-w-0 items-baseline justify-between gap-3 py-2.5 last:pb-0">
            <SiteLink id={row.siteId} name={row.name} anchor="#about" />
            <Link
              href={`/sites/${row.siteId}/history`}
              aria-label={`See changes to ${row.name}`}
              className="shrink-0 text-xs text-foam/70 underline decoration-foam/40 underline-offset-4 hover:text-foam"
            >
              See changes
            </Link>
          </li>
        ))}
      />
    </Card>
  );
}

/** A diver's reviews and photos of dive sites. Nothing when there are none. */
export function DiverReviews({ rows }: { rows: readonly DiverReviewRow[] }) {
  if (rows.length === 0) return null;
  return (
    <Card id="diver-reviews-heading" title="Reviews and photos">
      <Folded
        rows={rows.map((row) => (
          <li key={row.siteId} className="flex min-w-0 flex-col gap-1 py-2.5 last:pb-0">
            <SiteLink id={row.siteId} name={row.name} />
            <span className="meta">{row.detail}</span>
            {row.review ? <p className="line-clamp-4 whitespace-pre-line break-words text-sm leading-6 text-foam/90">{row.review}</p> : null}
            {row.photos.length ? (
              <span className="flex flex-wrap gap-2 pt-1">
                {row.photos.map((photo, index) => (
                  <a key={photo.id} href={photo.url} target="_blank" rel="noreferrer">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={photo.url} alt={`${row.name}, photo ${index + 1}`} loading="lazy" className="h-16 w-16 rounded-lg object-cover" />
                  </a>
                ))}
              </span>
            ) : null}
          </li>
        ))}
      />
    </Card>
  );
}

/** The dive sites a diver added. Nothing when there are none. */
export function DiverSites({ rows }: { rows: readonly DiverSiteRow[] }) {
  if (rows.length === 0) return null;
  return (
    <Card id="added-sites-heading" title="Sites added">
      <Folded
        rows={rows.map((row) => (
          <li key={row.siteId} className="flex min-w-0 flex-col gap-0.5 py-2.5 last:pb-0">
            <SiteLink id={row.siteId} name={row.name} />
            {row.detail ? <span className="meta">{row.detail}</span> : null}
          </li>
        ))}
      />
    </Card>
  );
}

function ReportItem({ row }: { row: DiverReportRow }) {
  const match = row.forecast ? MATCH[row.forecast.match] : null;
  return (
    <li className="flex min-w-0 flex-col gap-0.5 py-2.5 last:pb-0">
      <SiteLink id={row.siteId} name={row.siteName} />
      <span className="text-sm text-foam">
        {row.way}, {row.strength}
        <span className="meta tabular-nums">
          {" · "}
          <time dateTime={row.time}>{row.when}</time> · {row.ago}
        </span>
      </span>
      {row.forecast && match ? (
        <span className="meta">
          <span className={match.tone}>
            <span aria-hidden="true">{match.mark}</span> {capital(match.label)}
          </span>
          : {row.forecast.way}, {row.forecast.strength}
        </span>
      ) : (
        <span className="meta">No forecast saved</span>
      )}
    </li>
  );
}

function SiteLink({ id, name, anchor = "" }: { id: string; name: string; anchor?: string }) {
  return (
    <Link
      href={`/sites/${id}${anchor}`}
      className="min-w-0 max-w-full self-start truncate text-sm font-medium text-foam underline decoration-incoming underline-offset-4"
    >
      {name}
    </Link>
  );
}

function Card({ id, title, note = null, children }: { id: string; title: string; note?: string | null; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2 surface p-4 sm:p-5" aria-labelledby={id}>
      <h2 id={id} className="text-base font-semibold text-foam">
        {title}
      </h2>
      {note ? <p className="text-sm text-foam/80">{note}</p> : null}
      {children}
    </section>
  );
}

function Folded({ rows }: { rows: ReactNode[] }) {
  const list = "flex min-w-0 flex-col divide-y divide-foam/10";
  const more = rows.slice(SHOWN);
  return (
    <>
      <ul className={list}>{rows.slice(0, SHOWN)}</ul>
      {more.length > 0 ? (
        <details className="group">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium text-foam focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming [&::-webkit-details-marker]:hidden">
            <span
              aria-hidden="true"
              className="inline-block h-2 w-2 rotate-45 border-t-2 border-r-2 border-current transition-transform group-open:rotate-135"
            />
            {more.length} more
          </summary>
          <ul className={list}>{more}</ul>
        </details>
      ) : null}
    </>
  );
}
