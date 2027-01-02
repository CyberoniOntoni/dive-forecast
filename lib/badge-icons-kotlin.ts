import { BADGE_ART, BADGE_COLORS, BADGE_FRAMES } from "./badge-icons";
import { BADGES } from "./points-rules";

export const BADGE_KOTLIN_FILE = "android/app/src/main/kotlin/app/fiftybar/divecurrent/ui/components/BadgeArt.kt";

const argb = (hex: string) => `0xFF${hex.slice(1).toUpperCase()}`;

/** The app's copy of the badges' pictures, in the order of BADGES. */
export function badgeArtKotlin(): string {
  const badges = BADGES.map(({ id, label }) => {
    const { kind, frame, shapes } = BADGE_ART[id];
    const colors = BADGE_COLORS[kind];
    const lines = shapes.map(
      (shape) => `          BadgeShape(${argb(colors[shape.tone])}, "${shape.d}"${shape.line ? `, ${shape.line}f` : ""}),`,
    );
    return [
      `    // ${label}`,
      `    "${id}" to`,
      `      BadgeArt(`,
      `        ${frame.toUpperCase()},`,
      `        ${argb(colors.top)},`,
      `        ${argb(colors.bottom)},`,
      `        ${argb(colors.rim)},`,
      `        listOf(`,
      ...lines,
      `        ),`,
      `      ),`,
    ].join("\n");
  });
  const frames = Object.entries(BADGE_FRAMES).map(([name, path]) => `private const val ${name.toUpperCase()} =\n  "${path}"`);
  return `package app.fiftybar.divecurrent.ui.components

// Written by \`npm run badge-icons\` from lib/badge-icons.ts. Do not edit: change that file and run it again.

${frames.join("\n")}

internal val BADGE_ART: Map<String, BadgeArt> =
  mapOf(
${badges.join("\n")}
  )
`;
}
