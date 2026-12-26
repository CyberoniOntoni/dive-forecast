import fs from "fs";
import path from "path";
import { countedReports } from "../lib/accounts";
import { summarizeReports, type Score } from "../lib/verify";
import type { Report, User } from "../lib/types";

/**
 * Scores the predictions saved with each diver report against what the diver saw.
 *   npm run verify                 reads data/store.json
 *   npm run verify -- some.json    reads another store file
 */
const MIN_RELIABLE = 30;

function main(): void {
  const file = path.resolve(process.argv[2] ?? path.join("data", "store.json"));
  if (!fs.existsSync(file)) {
    console.error(`No ${file}. Write the live store there with npm run d1:export, or name another store file.`);
    process.exit(1);
  }
  const store = JSON.parse(fs.readFileSync(file, "utf8")) as { reports?: Report[]; users?: User[] };
  // The store-review account's reports are app reviewers trying the form, not dives (lib/review-account.ts).
  const reports = countedReports({ reports: Array.isArray(store.reports) ? store.reports : [], users: Array.isArray(store.users) ? store.users : [] });
  const withPrediction = reports.filter((report) => report.predicted).length;
  console.log(`${file}\n${reports.length} reports, ${withPrediction} with a saved prediction.`);
  if (withPrediction === 0) {
    console.log("Nothing to score yet. Predictions are saved with each new report.");
    return;
  }
  for (const summary of summarizeReports(reports)) {
    const kind = summary.hindcast ? "  hindcast (reports filed after the week's series had passed the dive)" : "";
    console.log(`\nmodel ${summary.modelVersion}  nudge ${summary.nudge}${kind}  (${summary.reports} reports)`);
    if (summary.reports < MIN_RELIABLE) {
      console.log(`  Only ${summary.reports} reports: treat every number below as anecdote (a reliable read needs about ${MIN_RELIABLE}+, from many days and sites).`);
    }
    console.log(`  guessing the most common reported strength every time would score ${pct(summary.baselineExact)} exact`);
    print("as shown on the page", summary.shown);
    print("model alone         ", summary.modelOnly);
  }
}

function pct(share: number): string {
  return `${Math.round(share * 100)}%`;
}

function print(label: string, score: Score): void {
  if (score.n === 0) return console.log(`  ${label}  no data`);
  const direction = score.directionN === 0 ? "n/a" : `${pct(score.directionRight / score.directionN)} of ${score.directionN}`;
  console.log(
    `  ${label}  direction ${direction}; strength exact ${pct(score.strengthExact / score.n)}, within one band ${pct(score.strengthWithinOne / score.n)}, ` +
      `too strong ${pct(score.tooStrong / score.n)}, too weak ${pct(score.tooWeak / score.n)}  (n=${score.n})`,
  );
}

main();
