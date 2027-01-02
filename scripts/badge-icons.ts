import fs from "fs";
import { BADGE_KOTLIN_FILE, badgeArtKotlin } from "../lib/badge-icons-kotlin";

/** Writes the Android app's copy of the badges' pictures (lib/badge-icons.ts). */
fs.writeFileSync(BADGE_KOTLIN_FILE, badgeArtKotlin());
console.log(`Written: ${BADGE_KOTLIN_FILE}`);
