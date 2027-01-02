import fs from "fs";
import { describe, expect, it } from "vitest";
import { BADGE_ART, BADGE_COLORS, BADGE_FRAMES } from "./badge-icons";
import { BADGE_KOTLIN_FILE, badgeArtKotlin } from "./badge-icons-kotlin";
import { BADGES } from "./points-rules";

describe("badge icons", () => {
  it("draws every badge its own picture", () => {
    expect(Object.keys(BADGE_ART).sort()).toEqual(BADGES.map((badge) => badge.id).sort());
    const pictures = Object.values(BADGE_ART).map((art) => art.shapes.map((shape) => shape.d).join("|"));
    expect(new Set(pictures).size).toBe(BADGES.length);
  });

  it("uses only path commands that the web and the app both read, and plain colors", () => {
    const paths = [...Object.values(BADGE_FRAMES), ...Object.values(BADGE_ART).flatMap((art) => art.shapes.map((shape) => shape.d))];
    for (const path of paths) expect(path).toMatch(/^M[-\d.\s,MmLlHhVvCcSsQqTtAaZz]+$/);
    for (const colors of Object.values(BADGE_COLORS)) for (const color of Object.values(colors)) expect(color).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("matches the app's copy (npm run badge-icons)", () => {
    expect(fs.readFileSync(BADGE_KOTLIN_FILE, "utf8")).toBe(badgeArtKotlin());
  });
});
