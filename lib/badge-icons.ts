import type { BadgeId } from "./points-rules";

/**
 * The badges' icons: a medal in the color of its kind, shaped by how hard it is to earn, with a small picture on it. Drawn
 * as plain paths on a 48 x 48 square, so the web (components/BadgeIcon.tsx) and the Android app draw the same ones: after a
 * change run `npm run badge-icons`, which writes the app's copy (ui/components/BadgeArt.kt); a test fails while it is old.
 */

export const BADGE_ICON_SIZE = 48;

/** What the badge is for. Each has its colors: the medal's top and bottom, its rim, and the picture's four tones. */
export type BadgeKind = "current" | "explore" | "time" | "words" | "map";
/** light and mid make the picture, dark its details, accent one warm spot. */
export type BadgeTone = "light" | "mid" | "dark" | "accent";
export type BadgeColors = { top: string; bottom: string; rim: string } & Record<BadgeTone, string>;

export const BADGE_COLORS: Record<BadgeKind, BadgeColors> = {
  current: { top: "#17807c", bottom: "#07393f", rim: "#5ef0d6", light: "#eafffa", mid: "#7fe3d2", dark: "#063138", accent: "#ffc46b" },
  explore: { top: "#2168ae", bottom: "#0b2a55", rim: "#7cc4ff", light: "#eef7ff", mid: "#93c9f7", dark: "#09244a", accent: "#ffc46b" },
  time: { top: "#b06a1d", bottom: "#4d2708", rim: "#ffcf7d", light: "#fff6e3", mid: "#ffd591", dark: "#43210a", accent: "#62e6d0" },
  words: { top: "#6a4fc0", bottom: "#2a1b5e", rim: "#c1aeff", light: "#f6f2ff", mid: "#c5b5fa", dark: "#241652", accent: "#ffc46b" },
  map: { top: "#bf4a58", bottom: "#561626", rim: "#ffa89a", light: "#fff1ee", mid: "#ffbcb0", dark: "#4b1220", accent: "#62e6d0" },
};

/** An earlier, a middle and a hard badge. */
export type BadgeFrame = "round" | "hexagon" | "scallop";

const at = (angle: number, radius: number) => `${(24 + radius * Math.cos(angle)).toFixed(2)} ${(24 + radius * Math.sin(angle)).toFixed(2)}`;
const turn = (part: number) => part * 2 * Math.PI - Math.PI / 2;

function hexagon(radius: number): string {
  // Each corner is cut short and rounded through the corner itself.
  const cut = 0.14;
  const corner = (index: number) => turn(index / 6);
  const between = (from: number, to: number, share: number) => {
    const x = (angle: number) => 24 + radius * Math.cos(angle);
    const y = (angle: number) => 24 + radius * Math.sin(angle);
    return `${(x(from) + (x(to) - x(from)) * share).toFixed(2)} ${(y(from) + (y(to) - y(from)) * share).toFixed(2)}`;
  };
  const sides = Array.from({ length: 6 }, (_, index) => {
    const [before, here, after] = [corner(index - 1), corner(index), corner(index + 1)];
    return `${index === 0 ? "M" : "L"}${between(here, before, cut)}Q${at(here, radius)} ${between(here, after, cut)}`;
  });
  return `${sides.join("")}Z`;
}

function scallop(radius: number, lobes = 16): string {
  const inner = radius * 0.94;
  const parts = Array.from({ length: lobes }, (_, index) => {
    const start = index === 0 ? `M${at(turn(0), inner)}` : "";
    return `${start}Q${at(turn((index + 0.5) / lobes), radius * 1.07)} ${at(turn((index + 1) / lobes), inner)}`;
  });
  return `${parts.join("")}Z`;
}

const circle = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;

export const BADGE_FRAMES: Record<BadgeFrame, string> = {
  round: circle(24, 24, 21.5),
  hexagon: hexagon(23),
  scallop: scallop(22.5),
};

/** A filled path, or a round-ended line `line` wide. */
export type BadgeShape = { tone: BadgeTone; d: string; line?: number };
export type BadgeArt = { kind: BadgeKind; frame: BadgeFrame; shapes: readonly BadgeShape[] };

const fill = (tone: BadgeTone, d: string): BadgeShape => ({ tone, d });
const stroke = (tone: BadgeTone, line: number, d: string): BadgeShape => ({ tone, d, line });
/** A wave line from `x`, `n` swells long. */
const wave = (x: number, y: number, n: number) => `M${x} ${y}${"q2.5 -3 5 0t5 0".repeat(n)}`;
const star = (x: number, y: number, r: number) =>
  `M${Array.from({ length: 10 }, (_, index) => {
    const angle = turn(index / 10);
    const reach = index % 2 ? r * 0.45 : r;
    return `${(x + reach * Math.cos(angle)).toFixed(2)} ${(y + reach * Math.sin(angle)).toFixed(2)}`;
  }).join("L")}Z`;
/** A small fish swimming right, its nose at x + 9. */
const fish = (x: number, y: number) => `M${x + 9} ${y}c-2.2 -3.4 -6.6 -3.6 -9 -0.6l-3.4 -2.6c0.7 2.2 0.7 4.2 0 6.4l3.4 -2.6c2.4 3 6.8 2.8 9 -0.6Z`;

export const BADGE_ART: Record<BadgeId, BadgeArt> = {
  // A drop falling on the first ripple.
  "first-report": {
    kind: "current",
    frame: "round",
    shapes: [
      fill("light", "M24 10c4.6 5.8 7 9.4 7 12.6a7 7 0 0 1 -14 0C17 19.4 19.4 15.8 24 10Z"),
      stroke("mid", 1.8, "M20.4 22.6a3.7 3.7 0 0 0 2.8 3.6"),
      stroke("mid", 2.2, wave(14, 34, 2)),
      stroke("mid", 1.8, "M19 38.5q2.5 -2.4 5 0t5 0"),
    ],
  },
  // A diving mask.
  "reports-10": {
    kind: "current",
    frame: "hexagon",
    shapes: [
      stroke("mid", 2.4, "M9.5 20.5h4M34.5 20.5h4"),
      fill("light", "M16 14h16a4 4 0 0 1 4 4v6a6 6 0 0 1 -6 6h-1.6a3 3 0 0 1 -2.6 -1.5l-0.7 -1.2a1.25 1.25 0 0 0 -2.2 0l-0.7 1.2a3 3 0 0 1 -2.6 1.5H18a6 6 0 0 1 -6 -6v-6a4 4 0 0 1 4 -4Z"),
      fill("dark", "M17 17h14a2 2 0 0 1 2 2v4.5a3.5 3.5 0 0 1 -3.5 3.5h-0.7c-0.7 0 -1.2 -0.4 -1.6 -1a3.75 3.75 0 0 0 -6.4 0c-0.4 0.6 -0.9 1 -1.6 1h-0.7a3.5 3.5 0 0 1 -3.5 -3.5V19a2 2 0 0 1 2 -2Z"),
      stroke("mid", 1.8, "M18.5 22.5l3 -3M27.5 22.5l3 -3"),
      stroke("mid", 2.2, wave(14, 35.5, 2)),
    ],
  },
  // A crown riding the current.
  "reports-50": {
    kind: "current",
    frame: "scallop",
    shapes: [
      fill("accent", "M13 15.5l5.6 4.5L24 11.5l5.4 8.5 5.6 -4.5 -2.4 12.5H15.4Z"),
      fill("accent", circle(13, 14.5, 1.7)),
      fill("accent", circle(24, 10.8, 1.9)),
      fill("accent", circle(35, 14.5, 1.7)),
      fill("dark", circle(24, 23.5, 1.7)),
      fill("dark", circle(18.8, 24.3, 1.1)),
      fill("dark", circle(29.2, 24.3, 1.1)),
      stroke("light", 2.4, wave(14, 33, 2)),
      stroke("mid", 2, "M19 37.8q2.5 -2.6 5 0t5 0"),
    ],
  },
  // A compass.
  "sites-5": {
    kind: "explore",
    frame: "hexagon",
    shapes: [
      fill("light", circle(24, 24, 12.5)),
      fill("dark", circle(24, 24, 10)),
      stroke("mid", 1.6, "M24 15.5v1.6M24 30.9v1.6M15.5 24h1.6M30.9 24h1.6"),
      fill("accent", "M29.8 18.2L26.2 26.2 21.8 21.8Z"),
      fill("light", "M18.2 29.8L21.8 21.8 26.2 26.2Z"),
      fill("dark", circle(24, 24, 1.3)),
    ],
  },
  // A manta ray from above.
  "sites-15": {
    kind: "explore",
    frame: "scallop",
    shapes: [
      stroke("light", 1.5, "M24 29.5c0.3 3.4 -0.7 5.4 0.6 8.7"),
      fill("light", "M21.6 15.2c-0.6 -1.5 -0.7 -2.7 -0.3 -4 1 0.8 1.5 1.8 1.7 3.1h2c0.2 -1.3 0.7 -2.3 1.7 -3.1 0.4 1.3 0.3 2.5 -0.3 4 4.8 1.4 9.3 4.6 12.6 10.3 -4.7 -1.4 -8 -0.9 -10.6 1.6 -1.3 1.3 -2.6 3 -4.4 3s-3.1 -1.7 -4.4 -3c-2.6 -2.5 -5.9 -3 -10.6 -1.6 3.3 -5.7 7.8 -8.9 12.6 -10.3Z"),
      stroke("mid", 1.4, "M21.5 21.5l1 3.5M26.5 21.5l-1 3.5"),
      fill("mid", "M15.5 21.5c1.8 -1.9 3.3 -2.9 5 -3.6 -0.7 1.8 -2.3 3.1 -5 3.6ZM32.5 21.5c-1.8 -1.9 -3.3 -2.9 -5 -3.6 0.7 1.8 2.3 3.1 5 3.6Z"),
      fill("accent", circle(33.5, 33.5, 1.4)),
      fill("mid", circle(15, 33, 1.1)),
      fill("mid", circle(17.5, 36.5, 0.8)),
    ],
  },
  // Three atolls, each a broken ring with its island.
  "atolls-3": {
    kind: "explore",
    frame: "hexagon",
    shapes: [
      stroke("light", 2.6, "M20.7 12.8a5.6 5.6 0 1 0 6.6 0"),
      stroke("light", 2.6, "M12.8 32.3a5.4 5.4 0 1 0 4.6 -7.2"),
      stroke("light", 2.6, "M27 29.5a5.4 5.4 0 1 0 5.6 -4.4"),
      fill("accent", circle(24, 17.3, 1.9)),
      fill("accent", circle(17.7, 30.6, 1.8)),
      fill("accent", circle(32.4, 30.6, 1.8)),
    ],
  },
  // A dive flag planted on a reef nobody visited lately.
  pathfinder: {
    kind: "explore",
    frame: "round",
    shapes: [
      fill("mid", "M11 34.5c2 -3.8 4.3 -4.7 6.6 -3.4 1.6 -3.3 5.2 -3.9 7.2 -1.2 2.8 -2 5.6 -0.9 6.7 1.5 2.4 -0.7 4.3 0.4 5.5 3.1 -6.5 6.5 -19.5 6.5 -26 0Z"),
      stroke("light", 2, "M18.5 32V11"),
      fill("accent", "M19.5 11.5h14v10.5h-14Z"),
      fill("light", "M19.5 11.5h3.6l10.4 7.7v2.8h-3.6l-10.4 -7.7Z"),
    ],
  },
  // A stopwatch with a wave for its face.
  "fresh-10": {
    kind: "time",
    frame: "hexagon",
    shapes: [
      fill("mid", "M21.5 9.5h5v4h-5Z"),
      stroke("mid", 2.4, "M33 15.5l1.7 -1.7"),
      fill("light", circle(24, 25.5, 11.5)),
      fill("dark", circle(24, 25.5, 9)),
      fill("accent", "M15.1 27q2.225 -2.4 4.45 0t4.45 0t4.45 0t4.45 0a9 9 0 0 1 -17.8 0Z"),
      stroke("light", 2, "M24 25.5V19.5M24 25.5l3.6 -2.2"),
      fill("light", circle(24, 25.5, 1.5)),
    ],
  },
  // Three fish in a row.
  "streak-3": {
    kind: "time",
    frame: "round",
    shapes: [
      fill("light", fish(16.5, 15)),
      fill("accent", fish(23, 24)),
      fill("light", fish(16.5, 33)),
      fill("dark", circle(22.7, 14.4, 0.8)),
      fill("dark", circle(29.2, 23.4, 0.8)),
      fill("dark", circle(22.7, 32.4, 0.8)),
      fill("mid", circle(32, 14, 1.2)),
      fill("mid", circle(15, 24.5, 1)),
      fill("mid", circle(32, 32.5, 1.2)),
    ],
  },
  // A dhoni under sail, with a full week's sun.
  "streak-7": {
    kind: "time",
    frame: "scallop",
    shapes: [
      fill("accent", circle(32.5, 15.5, 3.6)),
      stroke("mid", 1.6, "M23.5 29V10.5"),
      fill("light", "M22.3 11.5C17.8 15.2 15 20 14.3 25.5h8ZM24.9 13.5c3.6 3 5.7 7 6.1 12h-6.1Z"),
      fill("mid", "M10.5 24.5c0.9 2.6 2.1 3.7 4.3 3.7h22.7c-1.2 3.9 -3.6 5.8 -7.2 5.8H17.5c-4 0 -6.4 -3.4 -7 -9.5Z"),
      stroke("light", 2, "M14 37.3q2.5 -2.6 5 0t5 0t5 0t5 0"),
    ],
  },
  // A spyglass with a glint.
  "site-scout": {
    kind: "map",
    frame: "round",
    shapes: [
      stroke("mid", 2.2, "M21.5 27.5L17.5 37M24 26.5l4.5 10.5"),
      fill("light", "M29.6 11.3l6.1 9.1 -4.6 3.1 -6.1 -9.1Z"),
      fill("mid", "M24 15.5l5.4 8 -6.3 4.2 -4.7 -7Z"),
      fill("light", "M17.5 21.4l4.2 6.3 -5.3 3.5 -3.5 -5.2Z"),
      fill("accent", "M38 9.5l0.8 2.2 2.2 0.8 -2.2 0.8 -0.8 2.2 -0.8 -2.2 -2.2 -0.8 2.2 -0.8Z"),
    ],
  },
  // Branching coral under a star.
  "ratings-10": {
    kind: "words",
    frame: "hexagon",
    shapes: [
      fill("accent", star(24, 14, 5)),
      stroke("light", 3, "M24 37c0 -4 -0.6 -6 -2.5 -8.5s-2 -4.5 -1.5 -7M24 36c0.5 -4 3.5 -5 5 -8s1.5 -4.5 1 -6.5"),
      stroke("light", 2.3, "M21 28c-3.5 -0.5 -5.5 -2 -6.5 -5M16.8 26.5c-2 0.8 -3.8 0.6 -5 -0.5M29 28.3c3 0.5 5 -0.8 6 -3.3M24.3 30.5c1 -2.5 0.9 -4.5 0.2 -6.5"),
      fill("accent", circle(38, 21.5, 1)),
      fill("accent", circle(10.5, 21, 1)),
      stroke("mid", 2.4, "M16 37.5h16"),
    ],
  },
  // A pencil writing its first line.
  "first-edit": {
    kind: "words",
    frame: "round",
    shapes: [
      fill("mid", "M31.2 10.3l5.5 5.5 -3 3 -5.5 -5.5Z"),
      fill("light", "M27.2 14.3l5.5 5.5L20.5 32l-5.5 -5.5Z"),
      fill("accent", "M14.1 27.4l5.5 5.5 -7.1 1.6Z"),
      fill("dark", "M13.1 31.7l2.3 2.1 -2.9 0.7Z"),
      stroke("mid", 1.4, "M29.9 17.1L17.7 29.3"),
      stroke("mid", 2.2, "M22 36.5q2.3 -2.4 4.6 0t4.6 0"),
    ],
  },
  // A scroll with a wax seal.
  "edits-5": {
    kind: "words",
    frame: "hexagon",
    shapes: [
      fill("light", "M15.5 12h17a3 3 0 0 1 3 3v1.5h-5V33a3.5 3.5 0 0 1 -3.5 3.5H15.5Z"),
      fill("mid", "M15.5 12a3 3 0 0 0 -3 3v1.5h6V15a3 3 0 0 0 -3 -3ZM12.5 33h15.5a3.5 3.5 0 0 1 -3.5 3.5h-8.5a3.5 3.5 0 0 1 -3.5 -3.5Z"),
      stroke("dark", 1.7, "M21 18h6.5M21 22h6.5M21 26h4"),
      fill("accent", circle(31.5, 30, 4)),
      fill("dark", star(31.5, 30, 2.2)),
    ],
  },
  // An open book with a wave across its pages.
  "edits-25": {
    kind: "words",
    frame: "scallop",
    shapes: [
      fill("mid", "M10.5 15.5h27V35h-27Z"),
      fill("light", "M24 16.5c-3 -2.4 -7 -3.2 -11.5 -2.7v18c4.5 -0.5 8.5 0.3 11.5 2.7ZM24 16.5c3 -2.4 7 -3.2 11.5 -2.7v18c-4.5 -0.5 -8.5 0.3 -11.5 2.7Z"),
      stroke("dark", 1.4, "M24 16.5V34"),
      stroke("dark", 1.6, "M15 19q3 -0.2 6 1.2M15 23q3 -0.2 6 1.2M27 28.4q3 -1.4 6 -1.2"),
      fill("accent", "M28.5 13.8l4 -0.2v12l-2 -1.8 -2 2Z"),
    ],
  },
  // A map pin that is right now.
  "pins-3": {
    kind: "map",
    frame: "hexagon",
    shapes: [
      fill("dark", "M16.5 36a7.5 2.3 0 1 0 15 0a7.5 2.3 0 1 0 -15 0Z"),
      fill("light", "M24 9.5a10 10 0 0 1 10 10c0 6.3 -5.4 11 -10 16.5 -4.6 -5.5 -10 -10.2 -10 -16.5a10 10 0 0 1 10 -10Z"),
      fill("accent", circle(24, 19.5, 6.5)),
      stroke("dark", 2.3, "M20.9 19.7l2.2 2.3 4.2 -4.6"),
    ],
  },
  // A folded chart with a route to the cross.
  "sites-added-3": {
    kind: "map",
    frame: "hexagon",
    shapes: [
      fill("light", "M11.5 15.5l8.3 -3v20.5l-8.3 3ZM28.2 15.5l8.3 -3v20.5l-8.3 3Z"),
      fill("mid", "M19.8 12.5l8.4 3v20.5l-8.4 -3Z"),
      stroke("dark", 1.6, "M14.5 30.5l1.5 -1.9M18 26.5l2.2 -1.5M23 23.9l2.4 -0.3"),
      stroke("dark", 2.3, "M30.3 18.7l4 4M34.3 18.7l-4 4"),
      fill("accent", circle(14.8, 20.3, 1.8)),
    ],
  },
  // An underwater camera.
  "photos-5": {
    kind: "map",
    frame: "hexagon",
    shapes: [
      fill("mid", "M18.5 13.5h8l1.8 3.5H16.7Z"),
      fill("light", "M13.5 16.5h21a2.5 2.5 0 0 1 2.5 2.5v12.5a2.5 2.5 0 0 1 -2.5 2.5h-21a2.5 2.5 0 0 1 -2.5 -2.5V19a2.5 2.5 0 0 1 2.5 -2.5Z"),
      fill("dark", circle(23, 25.3, 6.6)),
      fill("accent", circle(23, 25.3, 4.4)),
      stroke("light", 1.5, "M20.7 25a2.4 2.4 0 0 1 2.1 -2.2"),
      fill("dark", circle(33, 20.3, 1.3)),
      fill("mid", circle(32.5, 12, 1.3)),
      fill("mid", circle(30.8, 8.6, 0.8)),
    ],
  },
  // A letter in a bottle.
  "reviews-10": {
    kind: "words",
    frame: "scallop",
    shapes: [
      fill("accent", "M31.2 10.5l3.8 3.8 -2.6 2.6 -3.8 -3.8Z"),
      fill("light", "M28.2 13.5l3.8 3.8 -2.2 2.2c1.1 2.7 0.5 5.3 -1.7 7.5l-5.8 5.8a4 4 0 0 1 -5.7 0l-3.9 -3.9a4 4 0 0 1 0 -5.7l5.8 -5.8c2.2 -2.2 4.8 -2.8 7.5 -1.7Z"),
      fill("dark", "M25.3 18.3c-1.8 -0.5 -3.3 -0.1 -4.7 1.3l-5.8 5.8a2 2 0 0 0 0 2.7l3.1 3.1a2 2 0 0 0 2.7 0l5.8 -5.8c1.4 -1.4 1.8 -2.9 1.3 -4.7Z"),
      fill("light", "M21.8 20.8l3.9 3.9 -5.6 5.6 -3.9 -3.9Z"),
      stroke("dark", 1.2, "M21 23.5l2 2M18.8 25.7l2 2"),
      stroke("mid", 2.2, "M13 37q2.5 -2.6 5 0t5 0t5 0t5 0"),
    ],
  },
};
