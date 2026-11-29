import { DIVER_SITE_TYPE_LABEL } from "./site-details";
import { SITE_TYPE_LABEL } from "./site-type";
import type { DepthKind, Site } from "./types";

/**
 * The kind of site and its dive depths, as the site page and the dive plan page word them. Server only: the site type
 * labels sit next to the rim code.
 */

/**
 * The site type the forecast runs on. App-added pins use the diver's words; with `source`, the label also says whether
 * the diver picked it or the pin's position did.
 */
export function siteKindLabel(site: Site, { source = false }: { source?: boolean } = {}): string | null {
  if (!site.siteType) return null;
  if (site.sourceUrl !== "user" && site.siteTypeSource !== "diver") return SITE_TYPE_LABEL[site.siteType];
  const label = DIVER_SITE_TYPE_LABEL[site.siteType];
  if (!source) return label;
  return site.siteTypeSource === "diver" ? `${label} (diver's pick)` : `${label} (from the pin's position)`;
}

/** A dive can start at the surface, so 0 m counts; anything else not a finite number ≥ 0 is no depth. */
export function nonNegativeMetres(value: number | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value;
}

export function formatMetres(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 10) / 10);
}

/** "5–30 m", or "18 m" when only one depth is known (or both are equal); null with none. */
export function diveDepthPhrase(top: number | null, max: number | null): string | null {
  if (top != null && max != null && top !== max) {
    return `${formatMetres(Math.min(top, max))}–${formatMetres(Math.max(top, max))} m`;
  }
  const only = top ?? max;
  return only == null ? null : `${formatMetres(only)} m`;
}

/** A link to where a published figure came from. */
export type SourceLink = { href: string; label: string };

/**
 * The published dive depths and channel size in one line, "5–30 m, channel 80 m wide, 25 m deep", with the links to
 * their sources (one "Source" when both come from one page). Null with none. The site page and the app's site screen
 * (API `factsLine`) say it the same way.
 */
export function siteFactsLine(site: Site): { text: string; sources: SourceLink[]; hasChannel: boolean } | null {
  // A dive can start at the surface, so 0 m is a depth here; a channel cannot be 0 m wide or deep.
  const top = nonNegativeMetres(site.diveTopM);
  const max = nonNegativeMetres(site.diveMaxM);
  const width = positiveMetres(site.channelWidthM);
  const channelDepth = positiveMetres(site.channelDepthM);
  const phrases = [diveDepthPhrase(top, max), channelPhrase(width, channelDepth, site.channelDepthKind)].filter(
    (phrase): phrase is string => phrase != null,
  );
  if (phrases.length === 0) return null;
  const text = phrases.join(", ");
  const hasDiveDepth = top != null || max != null;
  const hasChannel = width != null || channelDepth != null;
  return {
    text: text.charAt(0).toUpperCase() + text.slice(1),
    sources: publishedSources(hasDiveDepth, hasChannel, site),
    hasChannel,
  };
}

function channelPhrase(width: number | null, depth: number | null, kind: DepthKind | undefined): string | null {
  const parts: string[] = [];
  if (width != null) parts.push(`${formatMetres(width)} m wide`);
  if (depth != null) parts.push(channelDepthWords(formatMetres(depth), kind));
  if (parts.length === 0) return null;
  return `channel ${parts.join(", ")}`;
}

/** The source's own kind of depth, so a maximum never reads as the channel's depth. */
function channelDepthWords(metres: string, kind: DepthKind | undefined): string {
  if (kind === "max" || kind === "range") return `up to ${metres} m deep`;
  if (kind === "least") return `at least ${metres} m deep`;
  return `${metres} m deep`;
}

function publishedSources(hasDiveDepth: boolean, hasChannel: boolean, site: Site): SourceLink[] {
  const depthHref = hasDiveDepth ? httpUrl(site.depthSourceUrl) : null;
  const channelHref = hasChannel ? httpUrl(site.channelSourceUrl) : null;
  if (depthHref == null || channelHref == null || depthHref === channelHref) {
    const href = depthHref ?? channelHref;
    if (!href) return [];
    return [{ href, label: "Source" }];
  }
  return [
    { href: depthHref, label: "Depth" },
    { href: channelHref, label: "Channel" },
  ];
}

function positiveMetres(value: number | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

function httpUrl(value: string | undefined): string | null {
  return typeof value === "string" && /^https?:\/\//.test(value) ? value : null;
}
