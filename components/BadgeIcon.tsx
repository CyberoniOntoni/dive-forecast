import { useId } from "react";
import { BADGE_ART, BADGE_COLORS, BADGE_FRAMES, BADGE_ICON_SIZE } from "@/lib/badge-icons";
import type { BadgeId } from "@/lib/points-rules";

/** A badge's medal (lib/badge-icons.ts): in color once earned, a gray outline of itself until then. Its label says it. */
export function BadgeIcon({ id, earned, className = "h-12 w-12" }: { id: BadgeId; earned: boolean; className?: string }) {
  const fill = `medal-${useId()}`;
  const art = BADGE_ART[id];
  const colors = BADGE_COLORS[art.kind];
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${BADGE_ICON_SIZE} ${BADGE_ICON_SIZE}`}
      className={`shrink-0 ${className} ${earned ? "" : "opacity-45 grayscale"}`}
    >
      <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor={colors.top} />
        <stop offset="1" stopColor={colors.bottom} />
      </linearGradient>
      <path d={BADGE_FRAMES[art.frame]} fill={`url(#${fill})`} stroke={colors.rim} strokeWidth={1.6} strokeLinejoin="round" />
      {art.shapes.map((shape, index) =>
        shape.line ? (
          <path key={index} d={shape.d} fill="none" stroke={colors[shape.tone]} strokeWidth={shape.line} strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <path key={index} d={shape.d} fill={colors[shape.tone]} />
        ),
      )}
    </svg>
  );
}
