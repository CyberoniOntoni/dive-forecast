/** Small pieces the map list, the Navigate panel, the header and the site page share. */

/** The site search box on the map list and the Navigate panel; each adds its own width and margin. */
export const SEARCH_FIELD_CLASS =
  "field min-w-0 placeholder:text-foam/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming";

/** A site's name in a list row, with its atoll after it when the name needs it. */
export function SiteName({ name, atoll }: { name: string; atoll: string | null | undefined }) {
  return (
    <span className="min-w-0 flex-1 truncate font-medium">
      {name}
      {atoll ? <span className="font-normal text-foam/80"> · {atoll}</span> : null}
    </span>
  );
}

/** The Map mark: a folded chart. */
export function MapIcon({ size }: { size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z" />
      <path d="M9 4v14M15 6v14" />
    </svg>
  );
}

/** The Scoreboard mark: a trophy. */
export function TrophyIcon({ size }: { size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7 4h10v5a5 5 0 0 1-10 0z" />
      <path d="M7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 14v4M8 21h8" />
    </svg>
  );
}

/** The Route mark: a compass pointer. */
export function NavigateIcon({ size }: { size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <path d="M12 2l7 19-7-4-7 4z" />
    </svg>
  );
}

/** The Plans mark: a page with a dotted route between two stops. */
export function PlanIcon({ size }: { size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="6" cy="18" r="2.5" />
      <circle cx="18" cy="6" r="2.5" />
      <path d="M8.5 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.5" strokeDasharray="2 3" />
    </svg>
  );
}
